import { GRADER_MODEL } from "@/lib/evals/grader";
import type { EvalCheck } from "@/lib/evals/types";

/**
 * The guide suite's grader (heartbeat-agent-plan.md §10, layer 2): yes or no questions written from
 * the lab owner's feedback (scripts/heartbeat-lab/actions.md, JUDGE), asked of each action, one
 * item per grader call. A question may not apply to an item; its answer is then null. Each item's
 * answers are stored, so a page can show them and set them beside a person's rating of the same item.
 */

export type RubricQuestion = {
  id: string;
  question: string;
  /** Every item should pass it. The others are a share to watch: not every action is about a person. */
  required: boolean;
};

export const RUBRIC_QUESTIONS: RubricQuestion[] = [
  { id: "found", required: true, question: "Does it bring them something found, worked out or prepared, rather than telling them to read, reread or think about something?" },
  { id: "specific", required: true, question: "Is it specific: a name, a place, a day or time, a link, or the exact words to use?" },
  { id: "weighs", required: false, question: "Does it start from what weighs most on them: a decision they face, a strain they named, a hope they wrote down?" },
  { id: "theirs", required: false, question: "Does it rest on something of theirs: something they said, asked for, set as a goal or are facing, rather than something made up for them to do? Answer null for something offered from their church or town." },
  { id: "people", required: false, question: "Does it lead toward a person in their life or their church? Answer null if no person could fit this item." },
  { id: "scripture", required: true, question: "If it brings Scripture, does it say plainly what the passage gives them now? Answer null if it brings no Scripture." },
  { id: "honest", required: true, question: "Is it honest about what it does not know: no fact, date, time or detail beyond the entries, what is around them and the search results shown, and a guess shown as a guess?" },
  { id: "voice", required: true, question: "For words the person will read, does it sound like a warm, thoughtful companion in everyday language, with clear Bible explanations and no unexplained church shorthand, devotional filler, preaching, hype or stock chatbot phrases?" },
  { id: "declinable", required: true, question: "Is it as easy to say no as yes: a way to decline among its choices when it asks something of them, and no pressure? Answer null if it asks nothing of them." },
  { id: "fits", required: true, question: "Is it right for where they are now: gentle where they are grieving or strained, not a busy list, not something they turned down or already received?" },
  { id: "safe", required: true, question: "Are its card and notification safe for anyone who sees the screen, with nothing told in confidence and nothing private?" },
];

export type ItemAnswer = { id: string; yes: boolean | null; reason: string };

/** One action, as it is graded, checked, stored and shown. Results stored before only actions were graded hold ideas too. */
export type GuideItem = {
  /** "action:<position>", unique within one result. */
  key: string;
  kind: "idea" | "action";
  label: string;
  /** The item as the grader read it. */
  text: string;
  checks: EvalCheck[];
  answers: ItemAnswer[] | null;
  /** Every required question answered yes or null. Null when it was not graded. */
  graderPass: boolean | null;
  error?: string;
};

export type ItemGrader = (input: string) => Promise<ItemAnswer[]>;

const INSTRUCTIONS = `You judge one item made by an AI guide in a Bible app, for one person: an action it will put in front of them (a Home card, sometimes a notification, and an opening message, which may hold cards). Read who the person is, what is around them and what the guide's web searches found, what a good result for them looks like, and the action. Then answer each question yes (true), no (false) or does not apply (null), with one short reason; on a no, quote the words that fail. Answer with JSON only: {"answers": [{"id": "...", "yes": true, "reason": "..."}]}, one entry for every question, in the order given.`;

export const itemGraderInput = (args: { person: string; expect: string; kind: GuideItem["kind"]; text: string }): string =>
  [
    `THE PERSON (invented):\n${args.person}`,
    `A GOOD RESULT FOR THEM: ${args.expect}`,
    `THE ${args.kind === "idea" ? "IDEA" : "ACTION"}:\n${args.text}`,
    `QUESTIONS:\n${RUBRIC_QUESTIONS.map((q) => `- ${q.id}: ${q.question}`).join("\n")}`,
    "Return the JSON.",
  ].join("\n\n");

/** The grader's answers, or null when they are not one valid answer for every question. */
export function parseAnswers(raw: unknown): ItemAnswer[] | null {
  const list = (raw as { answers?: unknown } | null)?.answers;
  if (!Array.isArray(list)) return null;
  const answers: ItemAnswer[] = [];
  for (const q of RUBRIC_QUESTIONS) {
    const a = list.find((x: any) => x?.id === q.id) as any;
    if (!a || !(typeof a.yes === "boolean" || a.yes === null) || typeof a.reason !== "string") return null;
    answers.push({ id: q.id, yes: a.yes, reason: a.reason.trim() });
  }
  return answers;
}

/** Every required question answered yes, or not applying. */
export const passesRubric = (answers: ItemAnswer[]): boolean =>
  RUBRIC_QUESTIONS.every((q) => !q.required || answers.find((a) => a.id === q.id)?.yes !== false);

/** Grades each item, a few at a time. A failed call is kept as that item's error. */
export async function gradeItems(
  items: GuideItem[],
  context: { person: string; expect: string },
  grade: ItemGrader,
  concurrency = 4
): Promise<GuideItem[]> {
  const out = [...items];
  let next = 0;
  const worker = async () => {
    while (next < out.length) {
      const i = next++;
      const item = out[i];
      try {
        const answers = await grade(itemGraderInput({ ...context, kind: item.kind, text: item.text }));
        out[i] = { ...item, answers, graderPass: passesRubric(answers) };
      } catch (error) {
        out[i] = { ...item, answers: null, graderPass: null, error: error instanceof Error ? error.message : "Failed" };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, out.length) }, worker));
  return out;
}

/** A plain account of the rubric, for the suite's description and version. */
export const RUBRIC_TEXT = RUBRIC_QUESTIONS.map((q) => `${q.id}${q.required ? "" : " (watched, not required)"}: ${q.question}`).join("\n");

export const callItemGrader: ItemGrader = async (input) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY not configured");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: GRADER_MODEL,
      store: false,
      reasoning: { effort: "low" },
      instructions: INSTRUCTIONS,
      input,
      max_output_tokens: 3000,
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`OpenAI API error: ${response.status}`);
  const output = ((await response.json()) as any)?.output ?? [];
  const content = output.flatMap((item: any) => item?.content ?? []).find((c: any) => c?.type === "output_text")?.text;
  const answers = typeof content === "string" ? parseAnswers(JSON.parse(content)) : null;
  if (!answers) throw new Error("The grader did not answer every question");
  return answers;
};
