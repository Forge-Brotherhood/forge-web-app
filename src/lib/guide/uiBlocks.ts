import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { bibleService, getBookDisplayNameFromCode } from "@/lib/bible";
import type { BibleContentElement, BibleInline } from "@/core/models/bibleModels";
import type { ResponsesTool } from "@/lib/openai/responsesClient";
import { buildMapBlockFromModel, buildRouteMapBlock, describePassagePlaces, describeRoutes, type MapCardBlock, type PassagePlaces } from "@/lib/guide/places";
import { getEnabledTranslations, getDefaultBibleTranslation, isTranslationSupported } from "@/lib/bible/providers";
import {
  GOAL_CATEGORIES,
  GOAL_SHAPES,
  READING_PLAN_JSON_PROPERTIES,
  checkGoalReading,
  goalReadingSchema,
  type GoalCategory,
  type GoalReading,
  type GoalShape,
} from "@/lib/goals/goalTypes";
import { STUDY_NOTE_SOURCE, checkFamilyTree, checkTimeline, tableProblem } from "@/lib/guide/studyCards";
import { parseReadingRef } from "@/lib/bible/refKey";
import { READING_NOTES_GUIDANCE, readingNotes, type ReadingNote } from "@/lib/guide/readingNotes";
import type { FoundPlace } from "@/lib/chat/tools/churchTools";
import { KIND_LABEL, churchIcon, hostOf, occasionLine, passagesInWords, readsPassage, sourceHost, type HandedOut } from "@/lib/church/chatChurch";

export { parseReadingRef };

/**
 * Inline UI blocks for the Bible guide ("adaptive UI").
 *
 * The model asks for a block by calling the show_block tool mid-answer. The server
 * validates the arguments, fills in anything that must not come from the model
 * (Scripture text, display references), and streams a `block` SSE event at that
 * point in the answer. Clients opt in by sending the kinds they can render.
 */

export const GUIDE_BLOCK_KINDS = [
  "passage_card",
  "prayer_card",
  "cross_refs",
  "map_card",
  "quick_replies",
  "context_callout",
  "word_study",
  "compare_translations",
  "goal_proposal",
  "goal_path",
  "goal_progress",
  "reading_card",
  "prompt_card",
  "journal_card",
  "recap_card",
  "milestone_card",
  "note_recall",
  "timeline",
  "family_tree",
  "table",
  "church_card",
  "church_item",
  "church_entry",
  "church_list",
] as const;
export type GuideBlockKind = (typeof GUIDE_BLOCK_KINDS)[number];

/**
 * Cards only the heartbeat posts, because what they need (a completion the device has verified, an
 * excerpt of the user's own note, a week to look back on) is in the brief and not in a chat turn.
 * The chat never offers them to the model.
 */
export const HEARTBEAT_ONLY_BLOCK_KINDS: readonly GuideBlockKind[] = ["recap_card", "milestone_card", "note_recall"];

export const SHOW_BLOCK_TOOL_NAME = "show_block";

const MAX_PASSAGE_VERSES = 6;
const MAX_COMPARE_VERSES = 3;
const MAX_MODEL_MAP_PLACES = 8;
const MAX_COMPARE_TRANSLATIONS = 3;

const CONTEXT_CATEGORIES = ["historical", "cultural", "literary", "geographic"] as const;
type ContextCategory = (typeof CONTEXT_CATEGORIES)[number];
const CONTEXT_CATEGORY_LABEL: Record<ContextCategory, string> = {
  historical: "Historical",
  cultural: "Cultural",
  literary: "Literary",
  geographic: "Geographic",
};

const WORD_LANGUAGES = ["hebrew", "aramaic", "greek"] as const;
type WordLanguage = (typeof WORD_LANGUAGES)[number];
const WORD_LANGUAGE_LABEL: Record<WordLanguage, string> = { hebrew: "Hebrew", aramaic: "Aramaic", greek: "Greek" };

/**
 * How each translation renders the text, so a comparison can explain why wording differs.
 * `dynamic` marks thought-for-thought translations, used to pick contrasting ones.
 */
const TRANSLATION_INFO: Record<string, { name: string; approach: string; dynamic: boolean }> = {
  BSB: { name: "Berean Standard Bible", approach: "Word-for-word · modern", dynamic: false },
  KJV: { name: "King James Version", approach: "Word-for-word · 1611", dynamic: false },
  ASV: { name: "American Standard Version", approach: "Word-for-word · 1901", dynamic: false },
  WEB: { name: "World English Bible", approach: "Word-for-word · modern", dynamic: false },
  NLT: { name: "New Living Translation", approach: "Thought-for-thought · modern", dynamic: true },
};
// Preferred extra translations, most useful contrast first.
const COMPARE_PREFERENCE = ["NLT", "KJV", "BSB", "WEB", "ASV"];

/** A tappable reference inside a card. */
export type RefLink = {
  ref_key: string;
  book_id: string;
  chapter: number;
  verse_start?: number;
  verse_end?: number;
  reference: string;
};

export type GuideBlock =
  | {
      id: string;
      kind: "passage_card";
      v: 1;
      fallback_text: string;
      ref_key: string;
      book_id: string;
      chapter: number;
      verse_start: number;
      verse_end: number;
      reference: string;
      translation: string;
      verses: Array<{ n: number; text: string }>;
      note?: string;
    }
  | {
      id: string;
      kind: "prayer_card";
      v: 1;
      fallback_text: string;
      title?: string;
      body: string;
      occasion?: Occasion;
    }
  | {
      id: string;
      kind: "quick_replies";
      v: 1;
      fallback_text: string;
      /** Short answers to the guide's closing question, in the user's voice. Always sent last. */
      options: string[];
    }
  | {
      id: string;
      kind: "cross_refs";
      v: 1;
      fallback_text: string;
      title?: string;
      items: Array<{
        ref_key: string;
        book_id: string;
        chapter: number;
        verse_start?: number;
        verse_end?: number;
        reference: string;
        reason: string;
      }>;
    }
  | {
      id: string;
      kind: "context_callout";
      v: 1;
      fallback_text: string;
      category: ContextCategory;
      title: string;
      body: string;
      /** The verse this background explains, if any. */
      anchor?: RefLink;
    }
  | {
      id: string;
      kind: "word_study";
      v: 1;
      fallback_text: string;
      /** The English word or phrase as it appears in the verse. */
      term: string;
      language: WordLanguage;
      /** The original word in its own script (validated to be Hebrew or Greek script). */
      original: string;
      transliteration: string;
      gloss: string;
      explanation: string;
      anchor?: RefLink;
      /** Other places the same original word appears. */
      related: Array<RefLink & { note: string }>;
    }
  | {
      id: string;
      kind: "compare_translations";
      v: 1;
      fallback_text: string;
      ref_key: string;
      book_id: string;
      chapter: number;
      verse_start: number;
      verse_end: number;
      reference: string;
      /** The reader's own translation, always the first rendering when it loads. */
      user_translation: string;
      renderings: Array<{
        translation: string;
        name: string;
        approach: string;
        verses: Array<{ n: number; text: string }>;
      }>;
      /** What to notice across the wordings. */
      note?: string;
    }
  | MapCardBlock
  /**
   * The goal cards carry only what the model chose to say. The app fills in every fact (figures,
   * dates, the stored path) from the user's own records, because the server cannot read them.
   */
  | {
      id: string;
      kind: "goal_proposal";
      v: 1;
      fallback_text: string;
      hydrate: true;
      title: string;
      why?: string;
      shape: GoalShape;
      category: GoalCategory;
      how?: string;
      /** Reading goals: what to read. The app builds the schedule from it. */
      reading?: GoalReading;
      /** A companion study: the church series it reads alongside. The goal it makes keeps `itemId`. */
      occasion?: Occasion;
    }
  | {
      id: string;
      kind: "goal_path";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      /** A path being proposed. Absent: the card shows the stored path. */
      steps?: string[];
    }
  | {
      id: string;
      kind: "goal_progress";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      note?: string;
    }
  /**
   * An activity's cards. `ref_key` and `reference` are only the passage the model chose, checked
   * and spelled out here. Minutes, the day and whether it is done are filled in by the app.
   */
  | {
      id: string;
      kind: "reading_card";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      /** BOOK:CHAPTER, a run of chapters BOOK:FIRST-LAST, or a verse range BOOK:CHAPTER:FIRST-LAST. */
      ref_key: string;
      reference: string;
      /** One line to read for, in the Guide's words, when a beat's lead-in gave one. */
      focus?: string;
      /** Lumen's notes, each pinned to a verse of the reading; the reader shows a dot beside the verse. */
      notes?: ReadingNote[];
      /** The activity this card belongs to, when a heartbeat beat posted it. */
      activityId?: string;
      occasion?: Occasion;
    }
  | {
      id: string;
      kind: "prompt_card";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      /** The one question to write on, in the Guide's words. */
      prompt: string;
      activityId?: string;
      occasion?: Occasion;
    }
  /**
   * An offer to keep writing about what came out of the conversation. The app makes the journal
   * entry from `title` and `seed` the first time the user taps it, and keeps it on the device.
   */
  | {
      id: string;
      kind: "journal_card";
      v: 1;
      fallback_text: string;
      /** The goal whose conversation it came from; absent in any other conversation. */
      goalId?: string;
      title: string;
      /** A few sentences in the user's own voice, ending on an open line, for them to change and go on from. */
      seed: string;
      /** The reading it is about, when there is one. */
      ref_key?: string;
      reference?: string;
    }
  /**
   * The Phase 6 cards. Same rule: the app fills every figure, date and step from the user's own
   * records. A Grow goal's recap is words only; the app never draws a figure for it.
   */
  | {
      id: string;
      kind: "recap_card";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      period: "week" | "month";
      /** One short line of the Guide's own, with no figures in it. */
      note?: string;
      activityId?: string;
    }
  | {
      id: string;
      kind: "milestone_card";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      /** Names a completion the device wrote into the brief. The app fills in what finished and when. */
      completionId: string;
      activityId?: string;
    }
  | {
      id: string;
      kind: "note_recall";
      v: 1;
      fallback_text: string;
      hydrate: true;
      goalId: string;
      /** The user's own words, copied unchanged from the brief. The app finds the note by it. */
      excerpt: string;
      activityId?: string;
    }
  /**
   * Study cards. The model gives the content; the server sorts, labels the dates, checks the tree,
   * picks the layout and writes the source line and reading marks (see studyCards.ts).
   */
  | {
      id: string;
      kind: "timeline";
      v: 1;
      fallback_text: string;
      title: string;
      /** Every event has a year (sorted ascending) or none does (the model's order kept). */
      dated: boolean;
      source: string;
      events: Array<{
        label: string;
        year?: number;
        date_label?: string;
        approximate: boolean;
        /** The event's link is in the chapter open in the reader. */
        reading: boolean;
        link?: RefLink;
      }>;
      eras: Array<{ name: string; from_year: number }>;
      people: Array<{ name: string; from_year: number; to_year: number; approximate: boolean }>;
    }
  | {
      id: string;
      kind: "family_tree";
      v: 1;
      fallback_text: string;
      title: string;
      layout: "line" | "tree";
      focus?: string;
      source: string;
      people: Array<{
        id: string;
        name: string;
        parents: string[];
        /** Always symmetric. */
        spouses: string[];
        /** A concubine or servant-wife. */
        secondary: boolean;
        note?: string;
        reading: boolean;
        link?: RefLink;
      }>;
    }
  | {
      id: string;
      kind: "table";
      v: 1;
      fallback_text: string;
      title: string;
      source: string;
      /** The first header may be empty, over a column of row labels. */
      columns: string[];
      /** Each row has exactly one cell per column; `section` starts a new heading at that row. */
      rows: Array<{ section?: string; cells: string[] }>;
    }
  /**
   * A church to confirm as the person's home church. The model names only a place; every fact on the
   * card is filled here from what the app's find_church search returned in the same request.
   */
  | {
      id: string;
      kind: "church_card";
      v: 1;
      fallback_text: string;
      mode: "confirm";
      placeId: string;
      name: string;
      address?: string;
      city?: string;
      region?: string;
      country?: string;
      website?: string;
    }
  /**
   * One thing the person's church is teaching or doing. The model names only an item it was handed in
   * this request; every fact is filled here from the stored item.
   */
  | {
      id: string;
      kind: "church_item";
      v: 1;
      fallback_text: string;
      itemId: string;
      itemKind: string;
      /** "Series", "Message", "Event" or "Get involved". */
      kindLabel: string;
      title: string;
      /** A feed title that is only a service name ("Sunday Service 11/29"). */
      generic?: true;
      /** "YYYY-MM-DD", a local "YYYY-MM-DDTHH:MM", or an instant with Z. */
      startsAt?: string;
      endsAt?: string;
      allDay: boolean;
      /** The church's page gave no year; the reader chose it. */
      yearAssumed?: true;
      passages?: RefLink[];
      summary?: string;
      url?: string;
      /** The site it was read from, e.g. "northside.example". */
      source?: string;
      /** Our copy of that site's icon, a path on this server; only for the church's own site. */
      icon?: string;
      churchName: string;
    }
  /**
   * One entry of the person's church's knowledge pages (a group, a class, an event, a way to serve). The
   * model names only an entry search_church handed it in this request; every line is copied from the page.
   */
  | {
      id: string;
      kind: "church_entry";
      v: 1;
      fallback_text: string;
      entryId: string;
      title: string;
      /** The entry's sentences as the church's site states them, at most four. */
      lines: string[];
      /** When it meets, where, and what it is: each a phrase copied word for word from `lines`. */
      when?: string;
      where?: string;
      about?: string;
      url?: string;
      /** The site the link is on, e.g. "rockbridge.cc". */
      source?: string;
      /** Our copy of that site's icon, a path on this server; only for the church's own site. */
      icon?: string;
      churchName: string;
    }
  | ChurchListBlock;

/**
 * Churches near the person, for someone looking (church-connector-plan.md §18.4): up to five places from
 * the app's own search in this request, as the search ordered them. The app adds distances itself.
 */
export type ChurchListBlock = { id: string; kind: "church_list"; v: 1; fallback_text: string; places: FoundPlace[] };

/** A church item a card is offered alongside, and its line: "Alongside The Nativity at Northside". */
export type Occasion = { itemId: string; line: string };

/** Keep only kinds this server knows; unknown kinds from newer clients are ignored. */
export const parseClientBlockKinds = (kinds: string[] | undefined): GuideBlockKind[] =>
  GUIDE_BLOCK_KINDS.filter((k) => kinds?.includes(k));

// MARK: - Tool arguments (model-authored)

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : undefined));

/** A year on a timeline: negative for BC. There is no year 0. */
const studyYear = z
  .number()
  .int()
  .refine((y) => y !== 0, "there is no year 0; use -1 for 1 BC or 1 for AD 1");
/** A person's id in a family tree, e.g. jacob. */
const treeId = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{1,24}$/, "ids are 1 to 24 lowercase letters, digits or hyphens");

/** A church item named as a card's occasion; an empty placeholder is no occasion. */
const occasionArg = z
  .object({ itemId: z.string().trim().max(64).nullish() })
  .nullish()
  .transform((o) => (o?.itemId ? { itemId: o.itemId } : undefined));

const showBlockArgsSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("passage_card"),
    ref_key: z.string().trim().min(1),
    note: optionalText(240),
  }),
  z.object({
    kind: z.literal("prayer_card"),
    title: optionalText(80),
    body: z.string().trim().min(20).max(1200),
    occasion: occasionArg,
  }),
  z.object({
    kind: z.literal("cross_refs"),
    title: optionalText(80),
    items: z
      .array(z.object({ ref_key: z.string().trim().min(1), reason: z.string().trim().min(1).max(160) }))
      .min(2)
      .max(6),
  }),
  z.object({
    kind: z.literal("map_card"),
    title: optionalText(80),
    caption: optionalText(200),
    // Counts are fixed up when the card is built, so a fixable count never loses the card.
    places: z.array(z.string().trim().min(1)).optional(),
    route: optionalText(80),
  }),
  z.object({
    kind: z.literal("quick_replies"),
    options: z
      .array(z.string().trim().min(1).max(60))
      .min(2)
      .max(4)
      .refine((o) => new Set(o.map((s) => s.toLowerCase())).size === o.length, "options must be distinct"),
  }),
  z.object({
    kind: z.literal("context_callout"),
    category: z.enum(CONTEXT_CATEGORIES),
    title: z.string().trim().min(1).max(60),
    // Room for the 2 to 3 sentences the prompt asks for; 420 rejected real answers.
    body: z.string().trim().min(40).max(700),
    ref_key: optionalText(20),
  }),
  z.object({
    kind: z.literal("word_study"),
    term: z.string().trim().min(1).max(40),
    language: z.enum(WORD_LANGUAGES),
    original: z.string().trim().min(1).max(40),
    transliteration: z.string().trim().min(1).max(40),
    gloss: z.string().trim().min(1).max(80),
    explanation: z.string().trim().min(40).max(420),
    ref_key: optionalText(20),
    related: z
      .array(z.object({ ref_key: z.string().trim().min(1), note: z.string().trim().min(1).max(80) }))
      .max(3)
      .nullish(),
  }),
  z.object({
    kind: z.literal("compare_translations"),
    ref_key: z.string().trim().min(1),
    translations: z.array(z.string().trim().min(2).max(8)).max(3).nullish(),
    note: optionalText(200),
  }),
  z.object({
    kind: z.literal("goal_proposal"),
    title: z.string().trim().min(1).max(120),
    why: optionalText(300),
    shape: z.enum(GOAL_SHAPES),
    category: z.enum(GOAL_CATEGORIES),
    how: optionalText(200),
    reading: goalReadingSchema,
    occasion: occasionArg,
  }),
  z.object({
    kind: z.literal("goal_path"),
    goalId: z.string().trim().min(1).max(128),
    steps: z
      .array(z.string().trim().min(1).max(200))
      .min(1)
      .max(12)
      .nullish()
      .transform((v) => v ?? undefined),
  }),
  z.object({
    kind: z.literal("goal_progress"),
    goalId: z.string().trim().min(1).max(128),
    note: optionalText(200),
  }),
  z.object({
    kind: z.literal("reading_card"),
    goalId: z.string().trim().min(1).max(128),
    ref_key: z.string().trim().min(1).max(30),
    focus: optionalText(120),
    // Each note is checked on its own in readingNotes; one that fails is left out, not the card.
    notes: z.array(z.unknown()).max(30).optional(),
    occasion: occasionArg,
  }),
  z.object({
    kind: z.literal("prompt_card"),
    goalId: z.string().trim().min(1).max(128),
    prompt: z.string().trim().min(10).max(280),
    occasion: occasionArg,
  }),
  z.object({
    kind: z.literal("journal_card"),
    goalId: optionalText(128),
    title: z.string().trim().min(1).max(80),
    seed: z.string().trim().min(20).max(600),
    ref_key: optionalText(30),
  }),
  z.object({
    kind: z.literal("recap_card"),
    goalId: z.string().trim().min(1).max(128),
    period: z.enum(["week", "month"]).nullish(),
    note: optionalText(200),
  }),
  z.object({
    kind: z.literal("milestone_card"),
    goalId: z.string().trim().min(1).max(128),
    completionId: z.string().trim().min(1).max(64),
  }),
  z.object({
    kind: z.literal("note_recall"),
    goalId: z.string().trim().min(1).max(128),
    excerpt: z.string().trim().min(1).max(240),
  }),
  z.object({
    kind: z.literal("timeline"),
    title: z.string().trim().min(1).max(60),
    events: z
      .array(
        z.object({
          label: z.string().trim().min(1).max(48),
          year: studyYear.nullish(),
          approximate: z.boolean().nullish(),
          ref_key: optionalText(30),
        })
      )
      .min(2)
      .max(12),
    eras: z
      .array(z.object({ name: z.string().trim().min(1).max(24), from_year: studyYear }))
      .max(5)
      .nullish(),
    people: z
      .array(
        z
          .object({ name: z.string().trim().min(1).max(24), from_year: studyYear, to_year: studyYear, approximate: z.boolean().nullish() })
          .refine((p) => p.from_year <= p.to_year, "from_year must not be after to_year")
      )
      .max(8)
      .nullish(),
  }),
  z.object({
    kind: z.literal("family_tree"),
    title: z.string().trim().min(1).max(60),
    people: z
      .array(
        z.object({
          id: treeId,
          name: z.string().trim().min(1).max(24),
          parents: z.array(treeId).max(2).nullish(),
          spouses: z.array(treeId).max(8).nullish(),
          secondary: z.boolean().nullish(),
          note: optionalText(40),
          ref_key: optionalText(30),
        })
      )
      .min(2)
      .max(30),
    focus: optionalText(24).transform((v) => v?.toLowerCase()),
  }),
  z.object({
    kind: z.literal("table"),
    title: z.string().trim().min(1).max(60),
    columns: z
      .array(z.string().trim().max(24))
      .min(2)
      .max(6)
      .refine((c) => c.slice(1).every(Boolean), "only the first column header may be empty"),
    rows: z
      .array(z.object({ cells: z.array(z.string().trim().max(80)), section: optionalText(20) }))
      .min(1)
      .max(14),
  }),
  z.object({
    kind: z.literal("church_card"),
    placeId: z.string().trim().min(1).max(300),
    mode: z.literal("confirm").nullish(),
  }),
  z.object({
    kind: z.literal("church_item"),
    itemId: z.string().trim().min(1).max(64),
  }),
  z.object({
    kind: z.literal("church_entry"),
    entryId: z.string().trim().min(1).max(200),
    when: z.string().trim().max(160).optional(),
    where: z.string().trim().max(160).optional(),
    about: z.string().trim().max(200).optional(),
  }),
  z.object({
    kind: z.literal("church_list"),
    placeIds: z.array(z.string().trim().min(1).max(300)).min(1).max(5),
  }),
]);

/** quick_replies always ends the reply, so the model need not be asked to continue after it. */
export const isQuickRepliesCall = (call: { name: string; argumentsJson: string }): boolean => {
  if (call.name !== SHOW_BLOCK_TOOL_NAME) return false;
  try {
    return (JSON.parse(call.argumentsJson) as { kind?: unknown })?.kind === "quick_replies";
  } catch {
    return false;
  }
};

export const buildShowBlockTool = (kinds: GuideBlockKind[]): ResponsesTool => ({
  type: "function",
  name: SHOW_BLOCK_TOOL_NAME,
  description:
    "Show the user an inline card inside your reply, at the point where you call this. Fields depend on kind.",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...kinds] },
      ref_key: {
        type: "string",
        description:
          "passage_card and compare_translations: BOOK:CHAPTER:VERSE or BOOK:CHAPTER:VERSE-VERSE with a three-letter book code (e.g. ROM:8:28, PSA:23:1-4, 1CO:13:4-7); at most 6 verses for passage_card, 3 for compare_translations. context_callout and word_study, optional: the verse the card is about. reading_card: BOOK:CHAPTER (NUM:14), a run of up to 10 chapters BOOK:FIRST-LAST (NUM:14-16), or a verse range BOOK:CHAPTER:FIRST-LAST (PSA:23:1-6). journal_card, optional: the reading the entry is about, in the same form as reading_card.",
      },
      note: {
        type: "string",
        description:
          "passage_card, optional: one short sentence on why this passage matters here. compare_translations, optional: one sentence on what to notice across the wordings. goal_progress, optional: one short sentence of your own (under 200 characters) with no figures in it.",
      },
      title: {
        type: "string",
        description:
          "context_callout (required, under 60 characters) or prayer_card, cross_refs, map_card (optional): a short title. goal_proposal (required, under 120 characters): the goal in the user's own words. journal_card (required, under 80 characters): the entry's title, in the user's voice. timeline, family_tree and table (required, under 60 characters): what the card shows, e.g. Exile and return, Abraham to Jacob, The four Gospels.",
      },
      goalId: { type: "string", description: "goal_path, goal_progress, reading_card and prompt_card only: the id of the goal, from the goals list. journal_card, optional: the goal it belongs to (see journal_card)." },
      prompt: { type: "string", description: "prompt_card only: the one question for the user to write on, 10 to 280 characters, in your own plain words." },
      seed: {
        type: "string",
        description:
          "journal_card only: how the entry begins, 20 to 600 characters. Two to four sentences in the user's own voice (I, me) that gather what came out of this conversation, ending on an open line or question they can keep writing from. Use their words where you can and never put a feeling or a resolve in their mouth they did not express. Plain sentences, with no contrast such as \"X, not Y\" or \"not X, but Y\".",
      },
      reading: {
        type: "object",
        description:
          "goal_proposal only, optional: for a goal about reading the Bible, what to read. books are three-letter book codes in reading order (all 66 for the whole Bible), or leave them out for a plan of passages only; endDate is yyyy-MM-dd if they named a finish date; chaptersPerDay (1 to 20) if they named a pace such as a chapter a day, with endDate left out so the app works out the finish date. The app builds the schedule from it.",
        properties: {
          books: { type: "array", items: { type: "string" } },
          endDate: { type: "string" },
          chaptersPerDay: { type: "integer", minimum: 1, maximum: 20 },
          ...READING_PLAN_JSON_PROPERTIES,
        },
      },
      steps: {
        type: "array",
        description: "goal_path only, optional: a path you are setting, 1 to 12 short step titles in order. It is saved as the goal's path when the card shows. Leave out to show the stored path.",
        items: { type: "string" },
      },
      shape: { type: "string", enum: [...GOAL_SHAPES], description: "goal_proposal only: finish, practice, learn or grow." },
      why: { type: "string", description: "goal_proposal only, optional: the user's reason in their words, only if they gave one." },
      how: { type: "string", description: "goal_proposal only, optional: one line (under 200 characters) on how you would help." },
      category: {
        type: "string",
        enum: [...CONTEXT_CATEGORIES, ...GOAL_CATEGORIES],
        description:
          "context_callout (required): historical, cultural, literary or geographic. goal_proposal (required): reading, prayer, community, growth or other.",
      },
      term: { type: "string", description: "word_study only: the English word or phrase exactly as it appears in the verse." },
      language: { type: "string", enum: [...WORD_LANGUAGES], description: "word_study only: the original language." },
      original: { type: "string", description: "word_study only: the original word in its own script (Hebrew or Greek letters)." },
      transliteration: { type: "string", description: "word_study only: the original word in Latin letters, e.g. hesed, agapē." },
      gloss: { type: "string", description: "word_study only: a short dictionary-style meaning, under 80 characters." },
      explanation: { type: "string", description: "word_study only: 2 to 3 sentences on what the word means in this verse and why it matters." },
      related: {
        type: "array",
        description: "word_study only, optional: up to 3 other verses where the same original word appears.",
        items: {
          type: "object",
          properties: {
            ref_key: { type: "string", description: "BOOK:CHAPTER:VERSE, e.g. PSA:136:1" },
            note: { type: "string", description: "A short phrase on how the word is used there." },
          },
          required: ["ref_key", "note"],
        },
      },
      translations: {
        type: "array",
        description: "compare_translations only, optional: up to 2 translation codes to include besides the user's own.",
        items: { type: "string" },
      },
      caption: { type: "string", description: "map_card only, optional: one short sentence on what the map shows." },
      places: {
        type: "array",
        description: "map_card only: 1 to 8 place ids from the places list (or exact place names), most important first. Not needed with route.",
        items: { type: "string" },
      },
      route: { type: "string", description: "map_card only, optional: the slug of a journey from the journeys list, to draw that route." },
      body: {
        type: "string",
        description:
          "prayer_card: the prayer, in the first person, that the user can pray. context_callout: 2 to 3 sentences of background.",
      },
      options: {
        type: "array",
        description:
          "quick_replies only: 2 to 4 distinct short answers to your closing question, written as the user would say them (first person, under 8 words each).",
        items: { type: "string" },
      },
      events: {
        type: "array",
        description:
          "timeline only: 2 to 12 events in the order they happened. Give every event a year or none of them.",
        items: {
          type: "object",
          properties: {
            label: { type: "string", description: "What happened, under 48 characters, e.g. Cyrus lets the exiles go home." },
            year: { type: "integer", description: "Optional: the year, negative for BC (-538 is 538 BC). There is no year 0." },
            approximate: { type: "boolean", description: "Optional: true when the date is debated or known only roughly." },
            ref_key: { type: "string", description: "Optional: where the Bible tells it, BOOK:CHAPTER or BOOK:CHAPTER:VERSE-VERSE, e.g. EZR:1:1-4." },
          },
          required: ["label"],
        },
      },
      eras: {
        type: "array",
        description: "timeline only, optional, dated timelines only: up to 5 empires or periods the events cross, each with the year it began.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Under 24 characters, e.g. Babylon, Persia." },
            from_year: { type: "integer", description: "The year it began, negative for BC." },
          },
          required: ["name", "from_year"],
        },
      },
      people: {
        type: "array",
        description:
          "timeline (optional, dated timelines only): up to 8 people with the years they lived or were active, as lanes beside the events; give name, from_year, to_year and approximate. family_tree (required): 2 to 30 people; give id, name, parents, spouses, and secondary, note and ref_key where they apply.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "The person's name, under 24 characters." },
            from_year: { type: "integer", description: "timeline only: the first year, negative for BC." },
            to_year: { type: "integer", description: "timeline only: the last year, negative for BC." },
            approximate: { type: "boolean", description: "timeline only: true when the years are debated or rough." },
            id: { type: "string", description: "family_tree only: a short unique id of lowercase letters, digits and hyphens, e.g. jacob." },
            parents: { type: "array", items: { type: "string" }, description: "family_tree only: the ids of up to 2 parents shown in this tree." },
            spouses: { type: "array", items: { type: "string" }, description: "family_tree only: the ids of their wives or husbands shown in this tree." },
            secondary: { type: "boolean", description: "family_tree only: true for a concubine or servant-wife." },
            note: { type: "string", description: "family_tree only, optional: under 40 characters, e.g. Sarah's servant." },
            ref_key: { type: "string", description: "family_tree only, optional: a verse that names them or tells their key moment, e.g. GEN:25:26." },
          },
          required: ["name"],
        },
      },
      focus: { type: "string", description: "family_tree only, optional: the id of the person the question is about." },
      notes: {
        type: "array",
        description: "reading_card only, optional: your notes on the reading, each pinned to one verse of it (see reading_card).",
        items: {
          type: "object",
          properties: {
            ref_key: { type: "string", description: "The one verse it is about, inside the reading: BOOK:CHAPTER:VERSE, e.g. JHN:10:3." },
            kind: { type: "string", enum: ["look_for", "context", "for_you"] },
            text: { type: "string", description: "The note, 40 words at most." },
            phrase: { type: "string", description: "Optional: a few of the verse's own words the note is about, exactly as the verse has them." },
          },
          required: ["ref_key", "kind", "text"],
        },
      },
      placeId: { type: "string", description: "church_card only: the placeId of one place from this turn's find_church results." },
      placeIds: { type: "array", items: { type: "string" }, description: "church_list only: 1 to 5 placeIds from this turn's find_church results, in the order the results gave them." },
      itemId: { type: "string", description: "church_item only: the itemId of one item of their church you were given in this reply (the church headline or look_up_church)." },
      entryId: { type: "string", description: "church_entry only: the entryId of one section search_church gave you in this reply." },
      when: { type: "string", description: "church_entry only, optional: when it meets or happens, copied word for word from the entry, e.g. \"Saturdays, December 5, 12 and 19, 5:00 PM–8:30 PM\"." },
      where: { type: "string", description: "church_entry only, optional: where, copied word for word from the entry, e.g. \"Lake Forest campus\"." },
      about: { type: "string", description: "church_entry only, optional: a short phrase of what it is, copied word for word from the entry." },
      occasion: {
        type: "object",
        description:
          "reading_card, prompt_card and prayer_card, optional: when the card goes alongside something of their church, the itemId of that item (given in this reply). A reading_card with an occasion must read one of that item's passages, its refKey as given.",
        properties: { itemId: { type: "string" } },
      },
      mode: { type: "string", enum: ["confirm"], description: "church_card only: confirm." },
      columns: {
        type: "array",
        description: "table only: 2 to 6 column headers, each under 24 characters. The first may be empty when the first column holds row labels.",
        items: { type: "string" },
      },
      rows: {
        type: "array",
        description: "table only: 1 to 14 rows.",
        items: {
          type: "object",
          properties: {
            cells: { type: "array", items: { type: "string" }, description: "Exactly one cell per column, each a short phrase under 80 characters." },
            section: { type: "string", description: "Optional: a heading under 20 characters that starts a group at this row, e.g. Spring." },
          },
          required: ["cells"],
        },
      },
      items: {
        type: "array",
        description: "cross_refs only: 2 to 6 related passages.",
        items: {
          type: "object",
          properties: {
            ref_key: { type: "string", description: "BOOK:CHAPTER, BOOK:CHAPTER:VERSE or BOOK:CHAPTER:VERSE-VERSE, e.g. JHN:10:11" },
            reason: { type: "string", description: "One short phrase on how it connects." },
          },
          required: ["ref_key", "reason"],
        },
      },
    },
    required: ["kind"],
  },
});

export const buildUiBlocksSystemPrompt = (kinds: GuideBlockKind[], passage: PassagePlaces | null = null): string => {
  const uses: Record<GuideBlockKind, string> = {
    passage_card:
      "- passage_card: when your answer centers on one specific verse or short passage (up to 6 verses) the user would want to read. Give only ref_key; the app shows the exact text, so do not quote that passage yourself.",
    prayer_card:
      "- prayer_card: whenever you offer a prayer. This replaces writing the prayer in your reply and the \"If you'd like, you can pray something like:\" pattern. Introduce it briefly, then put the whole prayer in body, in the first person, as a prayer the user can pray.",
    cross_refs:
      "- cross_refs: when pointing the user to 2 to 6 other passages on the same theme, each with a short reason. Use this instead of listing those references in your prose.",
    map_card:
      "- map_card: when they ask for a map, show it in this reply. Use the passage’s places for requests like ‘show these places’. If none resolve, say so plainly. Never claim to show a map without a successful card. Also use a map when the user asks where something happened, how far apart places are, or about travel, or when seeing the places genuinely helps. Pass the places that matter to the answer (not every place mentioned), by id from the places list when one is given. When the user asks about a journey, travels or a voyage that matches one in the journeys list, pass its slug as route instead, and use plain places for everything else. The app draws the map from its own place data; do not give coordinates.",
    quick_replies:
      "- quick_replies: the app can show answer buttons under your closing question. Call quick_replies whenever your reply ends with a question that offers the user choices (\"integrity, courage, or patience?\", \"go deeper or move on?\", \"which of these...?\") or that has 2 to 4 obvious short answers (for example which part of life this touches, or whether to go deeper or move on). This is required, not optional: if your question names its choices, the user must get them as buttons. When you offer choices, offer at most 4, and make each option one of the choices you named, written as the user's own answer (first person, under 8 words). Ask the question in your prose, then call quick_replies as the very last thing and write nothing after it; the user can still type their own answer. It does not count toward the card limit. Skip it only for open reflection questions that ask the user to put something personal in their own words (for example \"What is one thing you sense God asking of you?\"); a canned answer would cheapen that. A personal topic is not a reason to skip it when your question itself offers choices.",
    context_callout:
      "- context_callout: when historical, cultural, literary or geographic background genuinely changes how the passage reads (customs, rulers and empires, genre, setting). Give a category, a short title and 2 to 3 sentences of well-established background; where scholars differ, say so plainly instead of picking a side. Use it instead of a long background digression in your prose, not for theology or application.",
    word_study:
      "- word_study: when the user asks what a word means, or when one key word's original Hebrew, Aramaic or Greek meaning genuinely opens up the verse. Give the English term exactly as it appears in the verse, the language, the original word in its own script, a transliteration, a short gloss, and 2 to 3 sentences on what it means here. Add up to 3 related verses where the same original word appears only if you are sure of them. Only include words and meanings you are confident of; never give Strong's numbers. The app labels the card as an AI study note.",
    compare_translations: `- compare_translations: when the way different Bible translations word a verse sheds light on its meaning (for example the user asks why their Bible says something, or a key phrase is rendered very differently). Give ref_key (1 to 3 verses) and a note on what to notice. The app shows the user's own translation first, adds contrasting ones, and fetches the exact text, so do not quote the translations yourself. Available translations: ${availableCompareTranslations().join(", ")}.`,
    goal_proposal:
      "- goal_proposal: only outside a goal's own conversation, when what the user has said points to a goal they have not stated outright (they keep coming back to Paul's letters, or they say they wish they prayed more). Give the goal in their own words as title, a shape (finish: get through something by a date, practice: keep a rhythm, learn: study a subject, grow: change in who they are), a category, and one line on how you would help. For a goal about reading the Bible, also give reading with the book codes in reading order, or the passages for a study of chosen passages (and endDate if they named one, or chaptersPerDay if they named a pace instead), so the app can set up the schedule when they say yes. The user decides with a button; never create the goal yourself in that case. Don't use it for a goal they have plainly stated (use set_goal), or one they have already declined.",
    goal_path:
      "- goal_path: inside a goal's own conversation, to show the approach to the goal. Give this goal's goalId, and steps only for a new path you are setting (it is saved as the goal's path). Leave steps out to show the stored path. The app fills in the rest. Never write the steps out in your prose as well.",
    goal_progress:
      "- goal_progress: inside a goal's own conversation, when the user asks how they are doing or where things stand, or when seeing it would help them. Give this goal's goalId. The app fills in every figure and date from their own records, so never state or estimate those yourself, and say how it is going in a sentence of your own, never as a score. Show at most one goal card per reply.",
    reading_card:
      `- reading_card: inside a goal's own conversation, when you are offering the user a specific reading to do. Give this goal's goalId and ref_key for the passage (a chapter, a run of chapters, or a verse range). It points to the passage and does not show its text; the app fills in the time it takes and the Read button. Say a sentence of your own first, say what the reading is, and never say whether they have already read it. For a run of chapters, name every chapter ('John 10 and 11'; five or more as 'John 10 to 14'), speak to the whole reading, and never point ahead to a scene in a later chapter, so the first chapter doesn't read as all of it. Show at most one goal card per reply. ${READING_NOTES_GUIDANCE}`,
    prompt_card:
      "- prompt_card: inside a goal's own conversation, when you want the user to write on one question. Give this goal's goalId and the question as prompt. Say a sentence of your own first, and do not repeat the question in your prose. Show at most one goal card per reply.",
    journal_card:
      "- journal_card: in any conversation, offer it yourself, without waiting to be asked, once something real has come up that writing could help them take further: at the journal step of a reflection on a reading, or after they have opened up about a struggle, a hurt, an insight or a prayer. The natural moment is a pause: they thank you, say they need to sit with it or think about it, or you have just helped them name something. Ask in a sentence of your own whether they would like to write about it while it is fresh, and show the card in that same reply; do not repeat the seed in your prose. Give a title, the seed (how the entry begins, in their voice) and, when it is about a reading, its ref_key. In a goal's own conversation give that goal's goalId; in another conversation give a goalId only when the conversation is plainly about one of their goals, and otherwise leave it out. Offer it once in a conversation, and not again if they pass. Show at most one goal card per reply.",
    recap_card: "- recap_card: only the heartbeat posts this, from the user's brief. Never use it in a conversation.",
    milestone_card: "- milestone_card: only the heartbeat posts this, from the user's brief. Never use it in a conversation.",
    note_recall: "- note_recall: only the heartbeat posts this, from the user's brief. Never use it in a conversation.",
    timeline:
      "- timeline: when the order of events or their dates matter to the answer (a reign, the exile and return, Paul's journeys, the last week of Jesus' life). Give a title and 2 to 12 events, each a short label with its ref_key where you can. Give every event a year (negative for BC) or, when only the order is known, none of them. Set approximate on every date scholars debate or know only roughly; most dates before the kings are approximate. On a dated timeline you may add up to 5 eras (empires or periods, with the year each began) and up to 8 people with the years they lived. The app sorts the events and writes the dates. Do not list the events or dates in your prose as well.",
    family_tree:
      "- family_tree: when how people are related matters to the answer (how Jacob is related to Abraham, who Ruth's great-grandson was, the Herods), and whenever the user asks about a genealogy or a list of names, even when they ask why it is there (why Ruth ends with names, why Matthew begins with them): show that line as a family_tree and explain its point in your prose. Give a title and 2 to 30 people, each with a short id, their name, their parents (up to 2 ids) and spouses (ids) as the Bible states them; mark a concubine or servant-wife as secondary with a short note such as Sarah's servant. Add a ref_key for a person where a verse names them or tells their key moment, and give focus as the id of the person the question is about. Include only people the Bible names and relationships it states; never invent a person, a name or a link, and leave out people who do not help the answer. Keep a branching family to at most 8 generations. For a genealogy such as Ruth 4 or Matthew 1, give one person per generation with their parent, plus a wife only where the text names her. Do not walk through the family in your prose as well.",
    table:
      "- table: only to compare two or more things across two or more qualities (the four Gospels, the feasts of Leviticus 23, the kings of Judah and Israel). Never for a plain list of items or steps; use prose for that. Give a title, columns (2 to 6 headers; the first may be empty when it holds row labels) and 1 to 14 rows with exactly one short cell per column; add section to a row to start a group. Two columns make a fact sheet of labels and values. Write verse references in cells as plain text (Leviticus 23:5), never quoted Scripture. Do not repeat the table in your prose; say in a sentence what to notice.",
    church_item:
      "- church_item: when you tell them about one thing their church is teaching or doing (a series, a message, an event, a way to get involved) that they asked about or that answers what they asked. Give the itemId of one item you were given in this reply. The app shows the facts (title, when, summary, where it was read) and a link, so do not repeat them in your prose. One church item per reply.",
    church_entry:
      "- church_entry: when you pass on one group, class, event or way to serve at their church that search_church gave you in this reply. Give its entryId, and copy from the entry, word for word, when it meets (when), where (where) and a short phrase of what it is (about); leave out any the entry does not say. This card is the exception to the lead-in rule: write your whole answer first, exactly as you would with no card, then show the card as the last thing in your reply, with nothing after it. One church entry per reply, and never with a church_item.",
    church_list:
      "- church_list: after find_church for churches near them, to show the places found, in the order the results gave them (nearest first). Give their placeIds. The app shows each with its address and website; never rank them, call one the best or say you know what they are like.",
    church_card:
      "- church_card: after find_church, to show the church the user named so they can confirm it is theirs. Give the placeId of the one place in the results that best fits what they said, and mode confirm. The app fills in the name, address and website and asks them to confirm, so do not repeat those in your prose, and never say it is their church until they confirm. Never for a place that was not in the results.",
  };
  const placesList = kinds.includes("map_card") ? describePassagePlaces(passage) : "";
  const routesList = kinds.includes("map_card") ? describeRoutes(passage) : "";
  return [
    "INLINE CARDS (show_block tool):",
    "You can show the user an inline card by calling show_block. The card appears inside your reply exactly where you call it. Always write a short lead-in sentence BEFORE calling show_block; never call it before writing any text. After the card, add at most one closing sentence. Never repeat the card's content in your prose.",
    "Use at most 2 cards per reply, and only when a card genuinely helps more than prose:",
    ...kinds.map((k) => uses[k]),
    "ref_key uses three-letter book codes: GEN, EXO, PSA, PRO, ISA, MAT, MRK, LUK, JHN, ACT, ROM, 1CO, 2CO, GAL, EPH, PHP, COL, HEB, JAS, 1PE, 1JN, REV, and so on.",
    'If show_block returns "Rejected", continue your reply without that card.',
    ...(placesList ? [placesList] : []),
    ...(routesList ? [routesList] : []),
  ].join("\n");
};

/** For an example tapped in Lumen's menu: the reply must show that example's card. */
export const requestedCardRule = (kind: GuideBlockKind): string =>
  `The user's latest message is an example they tapped in Lumen's menu to see a ${kind} card. Your reply to it must show one ${kind} card with show_block, even if one was shown earlier in the conversation: write your lead-in sentence, then show it. If show_block returns "Rejected", correct what it names and call it once more. If you have already shown it after their latest message, do not show it again.`;

// MARK: - Resolution

type ParsedRefKey = { bookId: string; chapter: number; verseStart?: number; verseEnd?: number };

const parseRefKey = (refKey: string): ParsedRefKey | null => {
  const m = refKey.trim().toUpperCase().match(/^([1-3]?[A-Z]{2,3}):(\d{1,3})(?::(\d{1,3})(?:-(\d{1,3}))?)?$/);
  if (!m) return null;
  const bookId = m[1];
  if (!getBookDisplayNameFromCode(bookId)) return null;
  const chapter = Number(m[2]);
  const verseStart = m[3] ? Number(m[3]) : undefined;
  const verseEnd = m[4] ? Number(m[4]) : verseStart;
  if (chapter < 1) return null;
  if (verseStart !== undefined && (verseStart < 1 || verseEnd === undefined || verseEnd < verseStart)) return null;
  return { bookId, chapter, verseStart, verseEnd };
};

// Matches the reference strings extractUiActionsDeterministic builds, so chips can be de-duplicated.
const displayReference = (ref: ParsedRefKey): string => {
  const book = getBookDisplayNameFromCode(ref.bookId) ?? ref.bookId;
  if (ref.verseStart === undefined) return `${book} ${ref.chapter}`;
  const range = ref.verseEnd === ref.verseStart ? `${ref.verseStart}` : `${ref.verseStart}-${ref.verseEnd}`;
  return `${book} ${ref.chapter}:${range}`;
};

/**
 * What a show_block call will show, read from its arguments while the model is still writing
 * them: the kind as soon as it is written, then the reference once ref_key is complete.
 * Null until the kind is known, and for kinds that are not shown as a card (quick_replies).
 */
export const pendingBlockLabel = (
  partialArgs: string,
  allowedKinds: GuideBlockKind[]
): { kind: GuideBlockKind; reference: string | null } | null => {
  const kind = partialArgs.match(/"kind"\s*:\s*"([a-z_]+)"/)?.[1] as GuideBlockKind | undefined;
  if (!kind || kind === "quick_replies" || !allowedKinds.includes(kind)) return null;
  // Timeline events and family-tree people carry their own ref_key; none is the card's.
  const refKey = kind === "timeline" || kind === "family_tree" ? undefined : partialArgs.match(/"ref_key"\s*:\s*"([^"]+)"/)?.[1];
  const ref = refKey ? parseRefKey(refKey) : null;
  return { kind, reference: ref ? displayReference(ref) : null };
};

const canonicalRefKey = (ref: ParsedRefKey): string => {
  if (ref.verseStart === undefined) return `${ref.bookId}:${ref.chapter}`;
  const range = ref.verseEnd === ref.verseStart ? `${ref.verseStart}` : `${ref.verseStart}-${ref.verseEnd}`;
  return `${ref.bookId}:${ref.chapter}:${range}`;
};

const inlineToText = (inline: BibleInline[]): string =>
  inline
    .map((i) => {
      if (i.type === "inline_line_break") return " ";
      if (i.type === "text") return i.text;
      // Each poetry line is its own piece with no separator, so start it with a space.
      if (i.type === "formatted_text") return i.poem ? ` ${i.text}` : i.text;
      return "";
    })
    .join("")
    // Some providers mark paragraphs with a pilcrow (e.g. KJV "¶ For God so loved…").
    .replace(/¶/g, "")
    .replace(/\s+/g, " ")
    .trim();

const truncate = (text: string, maxLen: number): string =>
  text.length > maxLen ? `${text.slice(0, Math.max(0, maxLen - 1))}…` : text;

export const toRefLink = (refKey: string | undefined): RefLink | undefined => {
  const ref = refKey ? parseRefKey(refKey) : null;
  if (!ref) return undefined;
  return {
    ref_key: canonicalRefKey(ref),
    book_id: ref.bookId,
    chapter: ref.chapter,
    verse_start: ref.verseStart,
    verse_end: ref.verseEnd,
    reference: displayReference(ref),
  };
};

/** Translations available across the configured providers. */
const availableCompareTranslations = (): string[] =>
  getEnabledTranslations().filter((t) => TRANSLATION_INFO[t]);

/** Preserve the reader's translation; provider failures must not substitute another text. */
const readerTranslation = async (userId: string): Promise<string> => {
  const settings = await prisma.readerSettings.findUnique({
    where: { userId },
    select: { selectedTranslation: true },
  });
  const chosen = settings?.selectedTranslation?.trim().toUpperCase() ?? "";
  return isTranslationSupported(chosen) ? chosen : getDefaultBibleTranslation();
};

const loadVerses = async (
  range: { bookId: string; chapter: number; verseStart: number; verseEnd: number },
  translation: string
): Promise<Array<{ n: number; text: string }>> => {
  const chapter = await bibleService.getChapterContent(`${range.bookId}.${range.chapter}`, translation);
  return chapter.elements
    .filter(
      (el): el is Extract<BibleContentElement, { type: "verse" }> =>
        el.type === "verse" && el.number >= range.verseStart && el.number <= range.verseEnd
    )
    .map((el) => ({ n: el.number, text: inlineToText(el.inline) }))
    .filter((v) => v.text.length > 0);
};

/** Where a passage card gets its text. A seam so tests can run without a database or the Bible service. */
export const passageSource = { readerTranslation, loadVerses };

/** The reader's translation first, then any the model asked for, then the strongest contrasts. */
const pickCompareTranslations = (own: string, requested: string[]): string[] => {
  const available = availableCompareTranslations();
  const picked = available.includes(own) ? [own] : [];
  for (const raw of requested) {
    const code = raw.trim().toUpperCase();
    if (available.includes(code) && !picked.includes(code)) picked.push(code);
  }
  // Prefer a different approach (word-for-word vs thought-for-thought) to the reader's own.
  const ownDynamic = TRANSLATION_INFO[own]?.dynamic ?? false;
  const rest = COMPARE_PREFERENCE.filter((t) => available.includes(t) && !picked.includes(t)).sort(
    (a, b) => Number(TRANSLATION_INFO[a].dynamic === ownDynamic) - Number(TRANSLATION_INFO[b].dynamic === ownDynamic)
  );
  return [...picked, ...rest].slice(0, MAX_COMPARE_TRANSLATIONS);
};

// Sanity checks so a garbled or invented original word is rejected rather than shown.
const HEBREW_SCRIPT = /[֐-׿]/;
const GREEK_SCRIPT = /[Ͱ-Ͽἀ-῿]/;
const LATIN_LETTER = /[A-Za-z]/;
const TRANSLITERATION = /^[A-Za-zÀ-ɏḀ-ỿ̀-ͯ\s'’ʼʾʿ.-]+$/;

export type ShowBlockResult =
  | { ok: true; block: GuideBlock; unresolvedPlaces?: string[] }
  | { ok: false; reason: string; unresolved?: string[] };

export async function resolveShowBlockCall(args: {
  argumentsJson: string;
  allowedKinds: GuideBlockKind[];
  userId: string;
  blockId: string;
  /** Places in the passage the guide is about; used to resolve map_card places. */
  passage?: PassagePlaces | null;
  /** The goals the app has told us about. When given, a goal card must name one of them. */
  goalIds?: string[];
  /** The shape of each goal, by id. A milestone card is never shown without it, and never for a Grow goal. */
  goalShapes?: Record<string, GoalShape>;
  /** The excerpts of the user's own notes that are in the brief. A note_recall card may quote only one of these. */
  noteExcerpts?: string[];
  /** The places the app's find_church search returned in this request, by place id. A church card may show only one of these. */
  churchPlaces?: Map<string, FoundPlace>;
  /** The church items handed to the model in this request. A church item card or an occasion may name only one of these. */
  handedOut?: HandedOut;
}): Promise<ShowBlockResult> {
  let raw: unknown;
  try {
    raw = JSON.parse(args.argumentsJson);
  } catch {
    return { ok: false, reason: "arguments were not valid JSON" };
  }

  const parsed = showBlockArgsSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.map((i) => `${i.path.join(".") || "kind"}: ${i.message}`).join("; ") };
  }
  const input = parsed.data;
  if (!args.allowedKinds.includes(input.kind)) {
    return { ok: false, reason: `kind ${input.kind} is not available` };
  }

  /** The occasion line for a card, or why it is refused. */
  const occasionFor = (o: { itemId: string } | undefined): { occasion?: Occasion; refused?: string } => {
    if (!o) return {};
    const item = args.handedOut?.items.get(o.itemId);
    if (!item) return { refused: "occasion.itemId is not a church item you were given in this reply" };
    return { occasion: { itemId: item.id, line: occasionLine(item, args.handedOut!.church.name) } };
  };

  if (input.kind === "church_item") {
    const item = args.handedOut?.items.get(input.itemId);
    if (!item) return { ok: false, reason: "itemId is not a church item you were given in this reply" };
    const church = args.handedOut!.church;
    const passages = item.passages.map((p) => toRefLink(p)).filter((l): l is RefLink => Boolean(l));
    const source = sourceHost(item, church);
    const icon = churchIcon(source, church);
    const label = KIND_LABEL[item.kind] ?? "From your church";
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "church_item",
        v: 1,
        itemId: item.id,
        itemKind: item.kind,
        kindLabel: label,
        title: item.title,
        ...(item.generic ? { generic: true as const } : {}),
        ...(item.startsAt ? { startsAt: item.startsAt } : {}),
        ...(item.endsAt ? { endsAt: item.endsAt } : {}),
        allDay: item.allDay,
        ...(item.yearAssumed ? { yearAssumed: true as const } : {}),
        ...(passages.length ? { passages } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
        ...(item.url ? { url: item.url } : {}),
        ...(source ? { source } : {}),
        ...(icon ? { icon } : {}),
        churchName: church.name,
        fallback_text: truncate(
          [`${label} at ${church.name}: ${item.title}.`, item.startsAt ? `When: ${item.startsAt}.` : "", item.passages.length ? `${passagesInWords(item.passages).join("; ")}.` : "", item.summary, source ? `From ${source}.` : ""]
            .filter(Boolean)
            .join(" "),
          2000
        ),
      },
    };
  }

  if (input.kind === "church_entry") {
    const entry = args.handedOut?.entries?.get(input.entryId);
    if (!entry) return { ok: false, reason: "entryId is not an entry search_church gave you in this reply" };
    const church = args.handedOut!.church;
    const source = hostOf(entry.url, church.host);
    const icon = churchIcon(source, church);
    // Kept only when copied from the entry, so the card says nothing the church's page does not.
    const said = plainWords(entry.lines.join(" "));
    const copied = (phrase?: string) => (phrase && plainWords(phrase) && said.includes(plainWords(phrase)) ? phrase.replace(/\.$/, "") : undefined);
    const facts = { when: copied(input.when), where: copied(input.where), about: copied(input.about) };
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "church_entry",
        v: 1,
        entryId: entry.id,
        title: entry.title,
        lines: entry.lines,
        ...(facts.when ? { when: facts.when } : {}),
        ...(facts.where ? { where: facts.where } : {}),
        ...(facts.about ? { about: facts.about } : {}),
        ...(entry.url ? { url: entry.url } : {}),
        ...(source ? { source } : {}),
        ...(icon ? { icon } : {}),
        churchName: church.name,
        fallback_text: truncate([`At ${church.name}: ${entry.title}.`, ...entry.lines, source ? `From ${source}.` : ""].filter(Boolean).join(" "), 2000),
      },
    };
  }

  if (input.kind === "church_list") {
    const places = [...new Set(input.placeIds)].map((id) => args.churchPlaces?.get(id));
    if (places.some((p) => !p)) return { ok: false, reason: "a placeId is not one of this turn's find_church results" };
    const found = places as FoundPlace[];
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "church_list",
        v: 1,
        places: found,
        fallback_text: truncate(`Churches near you: ${found.map((p) => `${p.name}${p.address ? `, ${p.address}` : ""}`).join("; ")}.`, 2000),
      },
    };
  }

  if (input.kind === "church_card") {
    const place = args.churchPlaces?.get(input.placeId);
    if (!place) return { ok: false, reason: "placeId is not one of this turn's find_church results" };
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "church_card",
        v: 1,
        mode: "confirm",
        ...place,
        fallback_text: truncate(`Is this your church? ${place.name}${place.address ? `, ${place.address}` : place.city ? `, ${place.city}` : ""}.`, 2000),
      },
    };
  }

  if (input.kind === "goal_proposal") {
    const { reading, refused } = checkGoalReading(input.reading);
    if (refused) return { ok: false, reason: refused };
    const { occasion, refused: occasionRefused } = occasionFor(input.occasion);
    if (occasionRefused) return { ok: false, reason: occasionRefused };
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "goal_proposal",
        v: 1,
        hydrate: true,
        title: input.title,
        why: input.why,
        shape: input.shape,
        category: input.category,
        how: input.how,
        reading,
        ...(occasion ? { occasion } : {}),
        fallback_text: truncate(`Goal suggestion: ${input.title}.${input.how ? ` ${input.how}` : ""}`, 2000),
      },
    };
  }

  if (input.kind === "journal_card") {
    if (input.goalId && args.goalIds && !args.goalIds.includes(input.goalId)) return { ok: false, reason: "goalId is not one of the user's goals" };
    const ref = input.ref_key ? parseReadingRef(input.ref_key) : null;
    if (input.ref_key && !ref) return { ok: false, reason: "ref_key must be BOOK:CHAPTER, BOOK:FIRST-LAST or BOOK:CHAPTER:FIRST-LAST" };
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "journal_card",
        v: 1,
        ...(input.goalId ? { goalId: input.goalId } : {}),
        title: input.title,
        seed: input.seed,
        ...(ref ? { ref_key: ref.refKey, reference: ref.reference } : {}),
        fallback_text: truncate(`Journal: ${input.title}. ${input.seed}`, 2000),
      },
    };
  }

  if (input.kind === "reading_card" || input.kind === "prompt_card") {
    if (args.goalIds && !args.goalIds.includes(input.goalId)) return { ok: false, reason: "goalId is not one of the user's goals" };
    const { occasion, refused } = occasionFor(input.occasion);
    if (refused) return { ok: false, reason: refused };
    if (input.kind === "prompt_card") {
      return {
        ok: true,
        block: {
          id: args.blockId,
          kind: "prompt_card",
          v: 1,
          hydrate: true,
          goalId: input.goalId,
          prompt: input.prompt,
          ...(occasion ? { occasion } : {}),
          fallback_text: truncate(`A question to write on: ${input.prompt}`, 2000),
        },
      };
    }
    const ref = parseReadingRef(input.ref_key);
    if (!ref) return { ok: false, reason: "ref_key must be BOOK:CHAPTER, BOOK:FIRST-LAST or BOOK:CHAPTER:FIRST-LAST" };
    // A reading offered alongside a church item reads that item's own passage.
    if (occasion && !args.handedOut!.items.get(occasion.itemId)!.passages.some((p) => readsPassage(ref.refKey, p))) {
      return { ok: false, reason: "a reading_card with an occasion must read one of that item's passages" };
    }
    const notes = readingNotes(ref.refKey, input.notes);
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "reading_card",
        v: 1,
        hydrate: true,
        goalId: input.goalId,
        ref_key: ref.refKey,
        reference: ref.reference,
        ...(input.focus ? { focus: input.focus } : {}),
        ...(notes.length ? { notes } : {}),
        ...(occasion ? { occasion } : {}),
        fallback_text: `Reading: ${ref.reference}.${input.focus ? ` Read for: ${input.focus}` : ""}`,
      },
    };
  }

  if (input.kind === "recap_card" || input.kind === "milestone_card" || input.kind === "note_recall") {
    if (args.goalIds && !args.goalIds.includes(input.goalId)) return { ok: false, reason: "goalId is not one of the user's goals" };
    if (input.kind === "recap_card") {
      const period = input.period ?? "week";
      return {
        ok: true,
        block: {
          id: args.blockId,
          kind: "recap_card",
          v: 1,
          hydrate: true,
          goalId: input.goalId,
          period,
          note: input.note,
          fallback_text: truncate(`A look back at the ${period}.${input.note ? ` ${input.note}` : ""}`, 2000),
        },
      };
    }
    if (input.kind === "milestone_card") {
      // Fail closed: a milestone is a score of a kind, so it is only shown when the goal is known not to be a Grow goal.
      const shape = args.goalShapes?.[input.goalId];
      if (!shape) return { ok: false, reason: "the goal's shape is not known" };
      if (shape === "grow") return { ok: false, reason: "milestone_card is never shown for a Grow goal" };
      return {
        ok: true,
        block: {
          id: args.blockId,
          kind: "milestone_card",
          v: 1,
          hydrate: true,
          goalId: input.goalId,
          completionId: input.completionId,
          fallback_text: "Something on this goal is finished.",
        },
      };
    }
    // note_recall: only words that are really in the brief, never anything the model wrote.
    if (!args.noteExcerpts?.includes(input.excerpt)) return { ok: false, reason: "the excerpt is not in the brief" };
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "note_recall",
        v: 1,
        hydrate: true,
        goalId: input.goalId,
        excerpt: input.excerpt,
        fallback_text: truncate(`You wrote: "${input.excerpt}"`, 2000),
      },
    };
  }

  if (input.kind === "goal_path" || input.kind === "goal_progress") {
    if (args.goalIds && !args.goalIds.includes(input.goalId)) return { ok: false, reason: "goalId is not one of the user's goals" };
    if (input.kind === "goal_path") {
      return {
        ok: true,
        block: {
          id: args.blockId,
          kind: "goal_path",
          v: 1,
          hydrate: true,
          goalId: input.goalId,
          steps: input.steps,
          fallback_text: truncate(`Plan for this goal${input.steps ? `: ${input.steps.join("; ")}` : ""}.`, 2000),
        },
      };
    }
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "goal_progress",
        v: 1,
        hydrate: true,
        goalId: input.goalId,
        note: input.note,
        fallback_text: truncate(`Where this goal stands.${input.note ? ` ${input.note}` : ""}`, 2000),
      },
    };
  }

  if (input.kind === "timeline") {
    // An unreadable reference drops the link and keeps the event.
    const events = input.events.map(({ ref_key, ...e }) => ({ ...e, link: toRefLink(ref_key) }));
    const checked = checkTimeline({ events, eras: input.eras, people: input.people }, args.passage);
    if (!checked.ok) return checked;
    const t = checked.value;
    const lines = t.events.map((e) => `${e.date_label ? `${e.date_label}: ` : "- "}${e.label}${e.link ? ` (${e.link.reference})` : ""}`);
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "timeline",
        v: 1,
        title: input.title,
        ...t,
        fallback_text: truncate([`Timeline: ${input.title}`, ...lines, `(${t.source})`].join("\n"), 2000),
      },
    };
  }

  if (input.kind === "family_tree") {
    const people = input.people.map(({ ref_key, ...p }) => ({ ...p, link: toRefLink(ref_key) }));
    const checked = checkFamilyTree({ people, focus: input.focus }, args.passage);
    if (!checked.ok) return checked;
    const tree = checked.value;
    const names = new Map(tree.people.map((p) => [p.id, p.name]));
    const list = (ids: string[]) => ids.map((id) => names.get(id)).join(" and ");
    const lines = tree.people.map(
      (p) =>
        `${p.name}${p.note ? ` (${p.note})` : ""}${p.parents.length ? `, child of ${list(p.parents)}` : ""}` +
        `${p.spouses.length ? `, married to ${list(p.spouses)}` : ""}${p.link ? ` (${p.link.reference})` : ""}`
    );
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "family_tree",
        v: 1,
        title: input.title,
        ...tree,
        fallback_text: truncate([`Family tree: ${input.title}`, ...lines, `(${tree.source})`].join("\n"), 2000),
      },
    };
  }

  if (input.kind === "table") {
    const problem = tableProblem(input.columns, input.rows);
    if (problem) return { ok: false, reason: problem };
    const rows = input.rows.map((r) => ({ ...(r.section ? { section: r.section } : {}), cells: r.cells }));
    const lines = rows.flatMap((r) => {
      const values = r.cells.slice(1).map((cell, i) => (input.columns.length === 2 ? cell : `${input.columns[i + 1]}: ${cell}`));
      return [...(r.section ? [`${r.section}:`] : []), `${r.cells[0]} — ${values.join("; ")}`];
    });
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "table",
        v: 1,
        title: input.title,
        source: STUDY_NOTE_SOURCE,
        columns: input.columns,
        rows,
        fallback_text: truncate([`Table: ${input.title}`, ...lines, `(${STUDY_NOTE_SOURCE})`].join("\n"), 2000),
      },
    };
  }

  if (input.kind === "map_card") {
    if (input.route) {
      return buildRouteMapBlock({ blockId: args.blockId, route: input.route, title: input.title, caption: input.caption });
    }
    if (!input.places?.length) return { ok: false, reason: "places: give place ids, or a route slug" };
    if (input.places.length > MAX_MODEL_MAP_PLACES) {
      console.warn(JSON.stringify({ tag: "guide.map_card", event: "places_trimmed", given: input.places.length, kept: MAX_MODEL_MAP_PLACES }));
    }
    const result = await buildMapBlockFromModel({
      blockId: args.blockId,
      // The model lists the most important first.
      places: input.places.slice(0, MAX_MODEL_MAP_PLACES),
      title: input.title,
      caption: input.caption,
      passage: args.passage ?? null,
    });
    return result.ok ? { ok: true, block: result.block, unresolvedPlaces: result.unresolved } : result;
  }

  if (input.kind === "quick_replies") {
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "quick_replies",
        v: 1,
        options: input.options,
        fallback_text: `(Reply options: ${input.options.join(" / ")})`,
      },
    };
  }

  if (input.kind === "context_callout") {
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "context_callout",
        v: 1,
        category: input.category,
        title: input.title,
        body: input.body,
        // An unreadable anchor is dropped; the background itself is still useful.
        anchor: toRefLink(input.ref_key),
        fallback_text: `${CONTEXT_CATEGORY_LABEL[input.category]} background: ${input.title}. ${input.body}`,
      },
    };
  }

  if (input.kind === "word_study") {
    const isGreek = input.language === "greek";
    if (!(isGreek ? GREEK_SCRIPT : HEBREW_SCRIPT).test(input.original) || LATIN_LETTER.test(input.original)) {
      return { ok: false, reason: `original must be written in ${isGreek ? "Greek" : "Hebrew"} script` };
    }
    if (!TRANSLITERATION.test(input.transliteration)) {
      return { ok: false, reason: "transliteration must use Latin letters" };
    }
    const related: Extract<GuideBlock, { kind: "word_study" }>["related"] = [];
    for (const item of input.related ?? []) {
      const link = toRefLink(item.ref_key);
      // Skip a bad or repeated reference rather than losing the whole card.
      if (!link || related.some((r) => r.ref_key === link.ref_key)) continue;
      related.push({ ...link, note: item.note });
    }
    const language = WORD_LANGUAGE_LABEL[input.language];
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "word_study",
        v: 1,
        term: input.term,
        language: input.language,
        original: input.original,
        transliteration: input.transliteration,
        gloss: input.gloss,
        explanation: input.explanation,
        anchor: toRefLink(input.ref_key),
        related,
        fallback_text: truncate(
          `Word study: "${input.term}" translates the ${language} ${input.original} (${input.transliteration}), "${input.gloss}". ${input.explanation} (AI study note)`,
          2000
        ),
      },
    };
  }

  if (input.kind === "compare_translations") {
    // Scripture text always comes from the Bible service, never from the model.
    const ref = parseRefKey(input.ref_key);
    if (!ref || ref.verseStart === undefined || ref.verseEnd === undefined) {
      return { ok: false, reason: "ref_key must be BOOK:CHAPTER:VERSE or BOOK:CHAPTER:VERSE-VERSE" };
    }
    if (ref.verseEnd - ref.verseStart + 1 > MAX_COMPARE_VERSES) {
      return { ok: false, reason: `compare at most ${MAX_COMPARE_VERSES} verses` };
    }
    const range = { bookId: ref.bookId, chapter: ref.chapter, verseStart: ref.verseStart, verseEnd: ref.verseEnd };
    const own = await readerTranslation(args.userId);
    const codes = pickCompareTranslations(own, input.translations ?? []);
    const loaded = await Promise.all(
      codes.map(async (code) => ({ code, verses: await loadVerses(range, code).catch(() => []) }))
    );
    const renderings = loaded
      .filter((r) => r.verses.length > 0)
      .map((r) => ({
        translation: r.code,
        name: TRANSLATION_INFO[r.code].name,
        approach: TRANSLATION_INFO[r.code].approach,
        verses: r.verses,
      }));
    if (renderings.length < 2) return { ok: false, reason: "fewer than two translations could be loaded" };

    const first = renderings[0].verses;
    const resolvedRef = { ...ref, verseStart: first[0].n, verseEnd: first[first.length - 1].n };
    const reference = displayReference(resolvedRef);
    const lines = renderings.map((r) => `${r.translation}: "${r.verses.map((v) => v.text).join(" ")}"`).join(" ");
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "compare_translations",
        v: 1,
        ref_key: canonicalRefKey(resolvedRef),
        book_id: ref.bookId,
        chapter: ref.chapter,
        verse_start: resolvedRef.verseStart,
        verse_end: resolvedRef.verseEnd,
        reference,
        user_translation: own,
        renderings,
        note: input.note,
        fallback_text: truncate(`${reference} in ${renderings.length} translations: ${lines}${input.note ? ` ${input.note}` : ""}`, 2000),
      },
    };
  }

  if (input.kind === "prayer_card") {
    const { occasion, refused } = occasionFor(input.occasion);
    if (refused) return { ok: false, reason: refused };
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "prayer_card",
        v: 1,
        title: input.title,
        body: input.body,
        ...(occasion ? { occasion } : {}),
        fallback_text: input.title ? `${input.title}: ${input.body}` : input.body,
      },
    };
  }

  if (input.kind === "cross_refs") {
    const items: Extract<GuideBlock, { kind: "cross_refs" }>["items"] = [];
    for (const item of input.items) {
      const ref = parseRefKey(item.ref_key);
      if (!ref) return { ok: false, reason: `invalid ref_key ${item.ref_key}` };
      items.push({
        ref_key: canonicalRefKey(ref),
        book_id: ref.bookId,
        chapter: ref.chapter,
        verse_start: ref.verseStart,
        verse_end: ref.verseEnd,
        reference: displayReference(ref),
        reason: item.reason,
      });
    }
    const list = items.map((i) => `${i.reference} (${i.reason})`).join("; ");
    return {
      ok: true,
      block: {
        id: args.blockId,
        kind: "cross_refs",
        v: 1,
        title: input.title,
        items,
        fallback_text: truncate(`See also: ${list}`, 2000),
      },
    };
  }

  // passage_card: Scripture text always comes from the Bible service, never from the model.
  const ref = parseRefKey(input.ref_key);
  if (!ref || ref.verseStart === undefined || ref.verseEnd === undefined) {
    return { ok: false, reason: "ref_key must be BOOK:CHAPTER:VERSE or BOOK:CHAPTER:VERSE-VERSE" };
  }
  if (ref.verseEnd - ref.verseStart + 1 > MAX_PASSAGE_VERSES) {
    return { ok: false, reason: `passage is longer than ${MAX_PASSAGE_VERSES} verses` };
  }

  let verses: Array<{ n: number; text: string }>;
  let translation: string;
  try {
    translation = await passageSource.readerTranslation(args.userId);
    verses = await passageSource.loadVerses(
      { bookId: ref.bookId, chapter: ref.chapter, verseStart: ref.verseStart, verseEnd: ref.verseEnd },
      translation
    );
  } catch {
    return { ok: false, reason: "passage could not be loaded" };
  }
  if (verses.length === 0) return { ok: false, reason: "no verses found for that ref_key" };

  const resolvedRef = { ...ref, verseStart: verses[0].n, verseEnd: verses[verses.length - 1].n };
  const reference = displayReference(resolvedRef);
  const text = verses.map((v) => v.text).join(" ");

  return {
    ok: true,
    block: {
      id: args.blockId,
      kind: "passage_card",
      v: 1,
      ref_key: canonicalRefKey(resolvedRef),
      book_id: ref.bookId,
      chapter: ref.chapter,
      verse_start: resolvedRef.verseStart,
      verse_end: resolvedRef.verseEnd,
      reference,
      translation,
      verses,
      note: input.note,
      fallback_text: truncate(`${reference}: "${text}"`, 2000),
    },
  };
}

const OPEN_QUESTION_START = /^(who|what|when|where|why|how|which|is|are|do|does|did|will|would|can|could|should)\b/i;

/**
 * Fallback for when the model ends on a question that lists its own choices after a colon
 * ("Where do you feel it most: pressure, compromise, or fear?") but did not call quick_replies.
 * Returns those choices as reply options, or null when the ending isn't such a list.
 */
export const closingChoiceOptions = (answerText: string): string[] | null => {
  const text = answerText.trim();
  if (!text.endsWith("?")) return null;
  const colon = text.lastIndexOf(": ");
  // The colon must be in the closing sentence.
  if (colon === -1 || /[.!?]\s/.test(text.slice(colon))) return null;
  const list = text.slice(colon + 2, -1).trim();
  if (OPEN_QUESTION_START.test(list)) return null;
  const items = list
    .split(/,\s*|\s+or\s+/)
    .map((i) => i.replace(/^(?:or|and)\s+/i, "").trim())
    .filter((i) => i && !/^(?:something|anything) else$/i.test(i));
  if (items.length < 2 || items.length > 5) return null;
  if (items.some((i) => i.length > 40 || i.split(/\s+/).length > 6)) return null;
  const options = items.map((i) => i.charAt(0).toUpperCase() + i.slice(1));
  return new Set(options.map((o) => o.toLowerCase())).size === options.length ? options : null;
};

/** References shown in blocks, so matching NAVIGATE_TO_VERSE chips can be dropped. */
export const blockReferences = (blocks: GuideBlock[]): Set<string> => {
  const refs = new Set<string>();
  for (const b of blocks) {
    if (b.kind === "passage_card" || b.kind === "reading_card") refs.add(b.reference);
    if (b.kind === "cross_refs") b.items.forEach((i) => refs.add(i.reference));
    if (b.kind === "compare_translations") refs.add(b.reference);
    if (b.kind === "word_study") b.related.forEach((r) => refs.add(r.reference));
    if ((b.kind === "word_study" || b.kind === "context_callout") && b.anchor) refs.add(b.anchor.reference);
    if (b.kind === "timeline" || b.kind === "family_tree") {
      for (const item of b.kind === "timeline" ? b.events : b.people) if (item.link) refs.add(item.link.reference);
    }
  }
  return refs;
};

/** Words to compare a phrase against an entry: case, quotes, dashes, spacing and a closing period ignored. */
function plainWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "");
}
