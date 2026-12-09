import { getBookDisplayNameFromCode } from "@/lib/bible/bookCodes";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";

/**
 * Reading the person (heartbeat-agent-contract.md §4): their opened shared records as the lines the
 * guide reads, moved from the heartbeat lab's import. Pure: records in, lines out. Dated entries are
 * the last 14 days by the dates inside each record (a row's `updatedAt` is only when it was uploaded);
 * standing facts have no window; expired memories and life context are skipped. A goal marked
 * device-only, and everything that belongs to it, is left out even if it was handed in.
 */

export type Entry = { id: string; line: string };

/** How far back dated entries go. */
const DAYS = 14;
/** A chapter open for less than this in a day is not counted as read. */
const MIN_READING_SECONDS = 60;

const ACTIVITY_STATUS: Record<string, string> = {
  posted: "Not taken up yet.",
  started: "They began it.",
  done: "They did it.",
  skipped: "They skipped it.",
  expired: "It lapsed unopened.",
};

/**
 * Whether an entry is something the person did or said, rather than something the guide sent or
 * offered that they have not touched yet. A quick pass looks only when one of these is new.
 */
export const isTheirs = (entry: Entry): boolean =>
  !/^(sent|outreach):/.test(entry.id) && !(entry.id.startsWith("activity:") && entry.line.includes(ACTIVITY_STATUS.posted));

const flat = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();
const short = (id: string) => id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();
const bookName = (bookId: string, fallback?: string | null) => getBookDisplayNameFromCode(bookId) ?? fallback ?? bookId;
const verses = (r: { bookId: string; chapter: number; verseStart: number; verseEnd: number }) =>
  `${bookName(r.bookId)} ${r.chapter}:${r.verseStart}${r.verseEnd !== r.verseStart ? `-${r.verseEnd}` : ""}`;
/** A calendar day in a record ("2026-12-04") as an instant: noon UTC, which is that day in every zone within 11 hours of UTC. */
const noonOf = (day: unknown) => `${String(day)}T12:00:00Z`;

/** The lab's rendering. `first` is the "Today is ..." line; `standing` are lines with no id. */
export function renderEntries(records: SharedRecord[], now: Date, timezone: string): { first: string; standing: string[]; entries: Entry[] } {
  const timeZone = timezone;
  const hourOf = (date: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(date)) % 24;
  const minuteOf = (date: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone, minute: "numeric" }).format(date));
  const dayWords = (date: Date) => date.toLocaleDateString("en-GB", { timeZone, day: "numeric", month: "short" });
  // The hour is given because when someone reads, writes and asks says a good deal about how their days run.
  const dayTime = (date: Date) =>
    `${dayWords(date)}, ${date.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ").toLowerCase()}`;
  const dayKey = (date: Date) => date.toLocaleDateString("en-CA", { timeZone }).slice(5).replace("-", "");
  const partOfDay = (date: Date) => {
    const hour = hourOf(date);
    return hour < 5 ? "late at night" : hour < 12 ? "morning" : hour < 17 ? "afternoon" : hour < 22 ? "evening" : "late at night";
  };

  const since = now.getTime() - DAYS * 86_400_000;
  const recent = (iso: unknown): Date | null => {
    const time = Date.parse(String(iso ?? ""));
    return Number.isFinite(time) && time >= since ? new Date(time) : null;
  };
  const expired = (iso: unknown) => Boolean(iso) && Date.parse(String(iso)) < now.getTime();
  const of = (collection: string) => records.filter((r) => r.collection === collection).map((r) => ({ id: r.id, record: (r.value ?? {}) as any }));

  const standing: string[] = [];
  const dated: { at: number; line: string }[] = [];
  const add = (line: string, at?: Date) => {
    if (at) dated.push({ at: at.getTime(), line });
    else standing.push(line);
  };

  const preferences = of("preferences")[0]?.record ?? {};
  const style = [
    preferences.explanationStyle && `Explanation style: ${preferences.explanationStyle}`,
    preferences.experienceLevel && `Experience: ${preferences.experienceLevel}`,
    preferences.encouragementStyle && `Encouragement: ${preferences.encouragementStyle}`,
    preferences.studyIntent?.length && `Study intent: ${preferences.studyIntent.join(", ")}`,
  ].filter(Boolean);
  if (style.length) add(`[preferences:me] ${style.join(". ")}.`);

  let town: string | null = null;
  for (const { id, record } of of("life_context")) {
    if (expired(record.expiresAt)) continue;
    const value = record.value ?? {};
    const tag = short(id);
    const from = dayWords(new Date(record.createdAt));
    if (record.type === "church") {
      const church = value.church ?? {};
      if (church.city && !church.keepPrivate) town = flat(church.city);
    } else if (record.type === "season") add(`[season:${tag}] Since ${from}: ${flat(value.season).replace(/_/g, " ")}.${value.note ? ` Note: "${flat(value.note)}"` : ""}`);
    else if (record.type === "weekly_intention") {
      const words = [value.carrying && `carrying "${flat(value.carrying)}"`, value.hoping && `hoping "${flat(value.hoping)}"`].filter(Boolean);
      if (words.length) add(`[carrying:${tag}] This week, in their words: ${words.join("; ")}.`);
    } else if (record.type === "schedule") {
      const words = [value.busyDays?.length && `Busy days: ${value.busyDays.join(", ")}`, value.preferredTime && `Preferred time: ${value.preferredTime}`].filter(Boolean);
      if (words.length) add(`[schedule:${tag}] ${words.join(". ")}.`);
    } else if (record.type === "prayer_topic" && value.topic) add(`[prayer:${tag}] Since ${from}: praying about "${flat(value.topic)}".`);
    else if (record.type === "goal" && value.goal) add(`[intent:${tag}] Since ${from}: said they want "${flat(value.goal)}".`);
  }

  const goals = new Map<string, any>();
  const deviceOnly = new Set<string>();
  for (const { id, record } of of("goal")) {
    if (record.deviceOnly) deviceOnly.add(id);
    else if (record.status !== "declined") goals.set(id, record);
  }
  for (const [id, goal] of goals) {
    const words = [
      `Goal since ${dayWords(new Date(goal.createdAt))}: "${flat(goal.title)}", ${flat(goal.rhythm).replace(/_/g, " ")}.`,
      goal.why && `Reason they gave: "${flat(goal.why)}".`,
      `Status: ${goal.status}.`,
      goal.targetDate && `Aiming for ${goal.targetDate}.`,
      goal.progress?.standing && `Where it stands, in your words: "${flat(goal.progress.standing)}"`,
    ].filter(Boolean);
    add(`[goal:${short(id)}] ${words.join(" ")}`);
    for (const checkIn of goal.progress?.checkIns ?? []) {
      const at = recent(noonOf(checkIn.date));
      if (at && checkIn.note) add(`[checkin:${short(id)}-${dayKey(at)}] ${dayWords(at)}, checked in on "${flat(goal.title)}": "${flat(checkIn.note)}"`, at);
    }
  }

  for (const { id, record } of of("memory")) {
    if (!expired(record.expiresAt)) add(`[memory:${short(id)}] Remembered ${dayWords(new Date(record.createdAt))}: ${flat(record.text)}`);
  }

  // One line for a chapter on a day, however many visits it took.
  const readings = new Map<string, { at: Date; name: string; chapter: number; seconds: number }>();
  for (const { record } of of("reading_segment")) {
    const at = recent(record.startedAt);
    if (!at) continue;
    const key = `${record.bookId}.${record.chapter}.${dayKey(at)}`;
    const reading = readings.get(key) ?? { at, name: bookName(record.bookId, record.bookName), chapter: record.chapter, seconds: 0 };
    reading.seconds += record.durationSeconds ?? 0;
    if (at < reading.at) reading.at = at;
    readings.set(key, reading);
  }
  for (const [key, reading] of readings) {
    if (reading.seconds >= MIN_READING_SECONDS) add(`[reading:${key}] ${dayTime(reading.at)}, read ${reading.name} ${reading.chapter}, ${Math.round(reading.seconds / 60)} minutes.`, reading.at);
  }

  for (const { id, record } of of("note")) {
    const at = recent(record.updatedAt);
    if (at) add(`[note:${short(id)}] ${dayTime(at)}, on ${verses(record)}: "${flat(record.content)}"`, at);
  }
  for (const { id, record } of of("highlight")) {
    const at = recent(record.createdAt);
    if (at) add(`[highlight:${short(id)}] ${dayTime(at)}, highlighted ${verses(record)}.`, at);
  }

  for (const { id, record } of of("chat_session")) {
    const at = recent(record.endedAt);
    if (!at || deviceOnly.has(record.goalId)) continue;
    const summary = record.summary;
    const goal = goals.get(record.goalId);
    const words = [
      `${dayTime(at)}.`,
      goal && `In the thread for the goal "${flat(goal.title)}".`,
      summary ? `Summary: ${flat(summary.summary)}` : record.threadSummary ? `So far: ${flat(record.threadSummary)}` : `It began: "${flat(record.title)}". No summary yet.`,
      summary?.topics?.length && `Topics: ${summary.topics.map(flat).join(", ")}.`,
      summary?.userExpressedConcerns?.length && `Concerns in their words: ${summary.userExpressedConcerns.map((c: string) => `"${flat(c)}"`).join("; ")}.`,
      summary?.openQuestions?.length && `Left open: ${summary.openQuestions.map(flat).join("; ")}`,
    ].filter(Boolean);
    add(`[conversation:${short(id)}] ${words.join(" ")}`, at);
  }

  for (const { id, record } of of("journal")) {
    const at = recent(record.updatedAt);
    if (at && !deviceOnly.has(record.goalId)) add(`[journal:${short(id)}] ${dayTime(at)}, titled "${flat(record.title)}": "${flat(record.body)}"`, at);
  }

  for (const { record } of of("activity")) {
    const at = recent(record.postedAt ?? noonOf(record.scheduledFor));
    if (!at || deviceOnly.has(record.goalId) || !ACTIVITY_STATUS[record.status]) continue;
    const goal = goals.get(record.goalId);
    const words = [
      `${dayWords(at)}, you offered a ${flat(record.type).replace(/_/g, " ")}${goal ? ` for "${flat(goal.title)}"` : ""}${record.message ? `: "${flat(record.message)}"` : "."}`,
      ACTIVITY_STATUS[record.status],
      (record.outcome?.note ?? record.note) && `They wrote: "${flat(record.outcome?.note ?? record.note)}"`,
    ].filter(Boolean);
    add(`[activity:${short(record.goalId ?? "general")}-${flat(record.type)}-${dayKey(at)}] ${words.join(" ")}`, at);
  }

  for (const { id, record } of of("outreach")) {
    const at = recent(record.at);
    if (at && !deviceOnly.has(record.goalId)) add(`[outreach:${short(id)}] ${dayTime(at)}, you sent a notification${record.opened ? ", which they opened" : ", not known to have been opened"}: "${flat(record.text)}"`, at);
  }

  // What the guide prepared, and what became of it: an answer, or sent and not answered so it can follow up.
  const actions = new Map(of("guide_action").map(({ id, record }) => [id, record]));
  for (const { id, record: status } of of("guide_action_status")) {
    const action = actions.get(id);
    if (!action) continue;
    const sent = `"${flat(action.card?.title ?? action.push?.title ?? action.idea)}"${action.thread ? `, on ${flat(action.thread)}` : ""}`;
    const answeredAt = status.answeredAt ? recent(status.answeredAt) : null;
    if (status.answeredAt) {
      if (!answeredAt) continue;
      const words = [
        `${dayTime(answeredAt)}, they answered what you sent: ${sent}.`,
        status.choice && `They chose "${flat(status.choice)}".`,
        status.words && `In their words: "${flat(status.words)}"`,
      ].filter(Boolean);
      add(`[answer:${short(id)}] ${words.join(" ")}`, answeredAt);
      continue;
    }
    const at = recent(status.openedAt ?? status.deliveredAt ?? status.dismissedAt);
    if (!at) continue;
    const state = [
      status.openedAt ? "They opened it and have not answered." : !status.dismissedAt && "It reached them; not opened yet.",
      status.dismissedAt && "They dismissed it.",
    ].filter(Boolean);
    add(`[sent:${short(id)}] ${dayTime(at)}, you sent ${sent}. ${state.join(" ")}`, at);
  }

  const hour = hourOf(now) % 12 || 12;
  const when = partOfDay(now) === "late at night" ? "at night" : `in the ${partOfDay(now)}`;
  const first = `Today is ${now.toLocaleDateString("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).replace(",", "")}, ${hour}:${String(minuteOf(now)).padStart(2, "0")} ${when}${town ? `, in ${town}` : ""}. The person's first name is ${flat(preferences.displayName) || "(name)"}.`;
  const entries = dated
    .sort((x, y) => x.at - y.at)
    .map(({ line }) => ({ id: line.slice(1, line.indexOf("]")), line }));
  return { first, standing, entries };
}
