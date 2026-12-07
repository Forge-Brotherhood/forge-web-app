#!/usr/bin/env npx tsx
/**
 * Imports one real account into the heartbeat lab as a private sample, so the lab can be tried on a
 * real person. It reads the account's vault records from the database in DATABASE_URL (read only),
 * decrypts them on this computer with the account's recovery key, and writes them as dated entries:
 * Inputs A from the vault, Inputs B from the person's church.
 *
 * Usage, from the repository root:
 *   npx tsx --env-file=.env scripts/heartbeat-lab/import.ts <email> [sample]
 *
 * It asks for the recovery key and does not show, store or log it. <sample> must start with "my-",
 * which git ignores (default: "my-" and the start of the email). What it writes is the person's
 * private data, readable: keep it on this computer. See scripts/heartbeat-lab/README.md.
 */

import * as crypto from "crypto";
import * as readline from "readline";
import { Client } from "pg";
import { getBookDisplayNameFromCode } from "@/lib/bible/bookCodes";
import { isCurrent, passagesInWords, type ChurchItemRow } from "@/lib/church/chatChurch";
import { answersOf, communityOf, readSample, withCommunity, writeSample } from "./core";

/** How far back dated entries go. Standing records (preferences, goals, memory) are always taken. */
const DAYS = 14;
/** A chapter open for less than this in a day is not counted as read. */
const MIN_READING_SECONDS = 60;
/** Left out: full transcripts (too large to hand over whole), brief keys and the reading position. */
const COLLECTIONS = ["preferences", "life_context", "memory", "goal", "reading_segment", "note", "highlight", "chat_session", "journal", "activity", "outreach"];

// ---------- the account key (as forge-ios-app's VaultKey.swift) ----------

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The 32-byte account key a recovery key stands for, or null when it is not a recovery key. */
export function decodeRecoveryKey(text: string): Buffer | null {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const raw of text.toUpperCase()) {
    if (!/[A-Z0-9]/.test(raw)) continue;
    const value = CROCKFORD.indexOf(raw === "O" ? "0" : raw === "I" || raw === "L" ? "1" : raw);
    if (value === -1) return null;
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
    buffer &= (1 << bits) - 1;
  }
  if (bytes.length !== 35) return null;
  const key = Buffer.from(bytes.slice(0, 32));
  const checksum = crypto.createHash("sha256").update("forge.vault.recovery.v1").update(key).digest().subarray(0, 3);
  return checksum.equals(Buffer.from(bytes.slice(32))) ? key : null;
}

const derive = (accountKey: Buffer, purpose: string) => Buffer.from(crypto.hkdfSync("sha256", accountKey, Buffer.alloc(0), purpose, 32));

/** What the server holds to tell whether a key is the account's. */
export const keyCheck = (accountKey: Buffer) => derive(accountKey, "forge.vault.check.v1").subarray(0, 16).toString("hex");
export const recordKey = (accountKey: Buffer) => derive(accountKey, "forge.vault.records.v1");

/** Opens one record: AES-256-GCM, base64 of nonce, ciphertext and tag, bound to its collection and id. */
export function openRecord(key: Buffer, collection: string, id: string, ciphertext: string): any {
  const data = Buffer.from(ciphertext, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${collection}/${id}`));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]).toString("utf8"));
}

// ---------- records as entries ----------

export type OpenedRecord = { collection: string; id: string; record: any };

const flat = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();
const short = (id: string) => id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();
const dayWords = (date: Date) => date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
// The hour is given because when someone reads, writes and asks says a good deal about how their days run.
const dayTime = (date: Date) => `${dayWords(date)}, ${date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ").toLowerCase()}`;
const dayKey = (date: Date) => `${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
const partOfDay = (date: Date) => (date.getHours() < 5 ? "late at night" : date.getHours() < 12 ? "morning" : date.getHours() < 17 ? "afternoon" : date.getHours() < 22 ? "evening" : "late at night");
const bookName = (bookId: string, fallback?: string | null) => getBookDisplayNameFromCode(bookId) ?? fallback ?? bookId;
const verses = (r: { bookId: string; chapter: number; verseStart: number; verseEnd: number }) =>
  `${bookName(r.bookId)} ${r.chapter}:${r.verseStart}${r.verseEnd !== r.verseStart ? `-${r.verseEnd}` : ""}`;

const ACTIVITY_STATUS: Record<string, string> = {
  posted: "Not taken up yet.",
  started: "They began it.",
  done: "They did it.",
  skipped: "They skipped it.",
  expired: "It lapsed unopened.",
};

/**
 * Inputs A from a person's opened records, the church their vault names (for Inputs B), and what was
 * taken, by kind. Goals marked device-only, and everything that belongs to them, are left out, as they
 * are from anything Lumen prepares while the person is away.
 */
export function renderInputs(records: OpenedRecord[], now: Date) {
  const since = now.getTime() - DAYS * 86_400_000;
  const recent = (iso: unknown): Date | null => {
    const time = Date.parse(String(iso ?? ""));
    return Number.isFinite(time) && time >= since ? new Date(time) : null;
  };
  const expired = (iso: unknown) => Boolean(iso) && Date.parse(String(iso)) < now.getTime();
  const of = (collection: string) => records.filter((r) => r.collection === collection);

  const standing: string[] = [];
  const dated: { at: number; line: string }[] = [];
  const taken: Record<string, number> = {};
  const add = (kind: string, line: string, at?: Date) => {
    taken[kind] = (taken[kind] ?? 0) + 1;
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
  if (style.length) add("preferences", `[preferences:me] ${style.join(". ")}.`);

  let church: any = null;
  for (const { id, record } of of("life_context")) {
    if (expired(record.expiresAt)) continue;
    const value = record.value ?? {};
    const tag = short(id);
    const from = dayWords(new Date(record.createdAt));
    if (record.type === "church") church = value.church ?? null;
    else if (record.type === "season") add("season", `[season:${tag}] Since ${from}: ${flat(value.season).replace(/_/g, " ")}.${value.note ? ` Note: "${flat(value.note)}"` : ""}`);
    else if (record.type === "weekly_intention") {
      const words = [value.carrying && `carrying "${flat(value.carrying)}"`, value.hoping && `hoping "${flat(value.hoping)}"`].filter(Boolean);
      if (words.length) add("carrying", `[carrying:${tag}] This week, in their words: ${words.join("; ")}.`);
    } else if (record.type === "schedule") {
      const words = [value.busyDays?.length && `Busy days: ${value.busyDays.join(", ")}`, value.preferredTime && `Preferred time: ${value.preferredTime}`].filter(Boolean);
      if (words.length) add("schedule", `[schedule:${tag}] ${words.join(". ")}.`);
    } else if (record.type === "prayer_topic" && value.topic) add("prayer", `[prayer:${tag}] Since ${from}: praying about "${flat(value.topic)}".`);
    else if (record.type === "goal" && value.goal) add("intent", `[intent:${tag}] Since ${from}: said they want "${flat(value.goal)}".`);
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
    add("goal", `[goal:${short(id)}] ${words.join(" ")}`);
    for (const checkIn of goal.progress?.checkIns ?? []) {
      const at = recent(`${checkIn.date}T12:00:00`);
      if (at && checkIn.note) add("check-in", `[checkin:${short(id)}-${dayKey(at)}] ${dayWords(at)}, checked in on "${flat(goal.title)}": "${flat(checkIn.note)}"`, at);
    }
  }

  for (const { id, record } of of("memory")) {
    if (!expired(record.expiresAt)) add("memory", `[memory:${short(id)}] Remembered ${dayWords(new Date(record.createdAt))}: ${flat(record.text)}`);
  }

  // One line for a chapter on a day, however many visits it took.
  const readings = new Map<string, { at: Date; bookId: string; name: string; chapter: number; seconds: number }>();
  for (const { record } of of("reading_segment")) {
    const at = recent(record.startedAt);
    if (!at) continue;
    const key = `${record.bookId}.${record.chapter}.${dayKey(at)}`;
    const reading = readings.get(key) ?? { at, bookId: record.bookId, name: bookName(record.bookId, record.bookName), chapter: record.chapter, seconds: 0 };
    reading.seconds += record.durationSeconds ?? 0;
    if (at < reading.at) reading.at = at;
    readings.set(key, reading);
  }
  let glances = 0;
  for (const [key, reading] of readings) {
    if (reading.seconds < MIN_READING_SECONDS) glances++;
    else add("reading", `[reading:${key}] ${dayTime(reading.at)}, read ${reading.name} ${reading.chapter}, ${Math.round(reading.seconds / 60)} minutes.`, reading.at);
  }

  for (const { id, record } of of("note")) {
    const at = recent(record.updatedAt);
    if (at) add("note", `[note:${short(id)}] ${dayTime(at)}, on ${verses(record)}: "${flat(record.content)}"`, at);
  }
  for (const { id, record } of of("highlight")) {
    const at = recent(record.createdAt);
    if (at) add("highlight", `[highlight:${short(id)}] ${dayTime(at)}, highlighted ${verses(record)}.`, at);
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
    add("conversation", `[conversation:${short(id)}] ${words.join(" ")}`, at);
  }

  for (const { id, record } of of("journal")) {
    const at = recent(record.updatedAt);
    if (at && !deviceOnly.has(record.goalId)) add("journal", `[journal:${short(id)}] ${dayTime(at)}, titled "${flat(record.title)}": "${flat(record.body)}"`, at);
  }

  for (const { record } of of("activity")) {
    const at = recent(record.postedAt ?? `${record.scheduledFor}T12:00:00`);
    if (!at || deviceOnly.has(record.goalId) || !ACTIVITY_STATUS[record.status]) continue;
    const goal = goals.get(record.goalId);
    const words = [
      `${dayWords(at)}, you offered a ${flat(record.type).replace(/_/g, " ")}${goal ? ` for "${flat(goal.title)}"` : ""}${record.message ? `: "${flat(record.message)}"` : "."}`,
      ACTIVITY_STATUS[record.status],
      (record.outcome?.note ?? record.note) && `They wrote: "${flat(record.outcome?.note ?? record.note)}"`,
    ].filter(Boolean);
    add("activity", `[activity:${short(record.goalId ?? "general")}-${flat(record.type)}-${dayKey(at)}] ${words.join(" ")}`, at);
  }

  for (const { id, record } of of("outreach")) {
    const at = recent(record.at);
    if (at && !deviceOnly.has(record.goalId)) add("outreach", `[outreach:${short(id)}] ${dayTime(at)}, you sent a notification${record.opened ? ", which they opened" : ", not known to have been opened"}: "${flat(record.text)}"`, at);
  }

  const hour = now.getHours() % 12 || 12;
  const today = `Today is ${now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).replace(",", "")}, ${hour}:${String(now.getMinutes()).padStart(2, "0")} ${partOfDay(now) === "late at night" ? "at night" : `in the ${partOfDay(now)}`}. The person's first name is ${flat(preferences.displayName) || "(name)"}.`;
  const a = [today, "", ...standing, ...dated.sort((x, y) => x.at - y.at).map((entry) => entry.line)].join("\n");
  return { a, church, taken, glances, deviceOnlyGoals: deviceOnly.size };
}

/** Inputs B from the church the vault names. `found` is the server's church and its items, when it has them. */
export function renderChurch(home: any, found: { name: string; city: string | null; items: ChurchItemRow[] } | null, today: string): string | null {
  if (!home) return null;
  if (home.keepPrivate) return "[church:info] They have a home church and have asked that it be kept private.";
  if (home.status === "looking") return "[church:info] They are looking for a church.";
  if (home.status !== "has") return "[church:info] They have no home church they want to talk about now.";
  const name = found?.name ?? home.name ?? "not named";
  const city = found?.city ?? home.city;
  const lines = [`[church:info] Their church is ${name}${city ? `, in ${city}` : ""}.${home.involvement ? ` In their words: "${flat(home.involvement)}"` : ""}${home.raise === false ? " They have asked that you not bring up church news yourself." : ""}`];
  const when = (item: ChurchItemRow) => [item.startsAt, item.endsAt && item.endsAt !== item.startsAt ? item.endsAt : null].filter(Boolean).join(" to ").replace(/T/g, " at ");
  for (const item of found?.items ?? []) {
    if (item.kind !== "info" && !isCurrent(item, today)) continue;
    const tag = short(item.id);
    const summary = item.summary ? ` ${flat(item.summary)}` : "";
    const date = when(item) ? `, ${when(item)}` : "";
    if (item.kind === "series") lines.push(`[church:series-${tag}] Series "${flat(item.title)}"${date}.${summary}`);
    else if (item.kind === "message") {
      const passages = item.passages.length ? `, on ${passagesInWords(item.passages).join("; ")}` : "";
      lines.push(`[church:msg-${tag}] Message${date}: "${flat(item.title)}"${passages}${item.series ? `, in the series "${flat(item.series)}"` : ""}.${summary}`);
    } else if (item.kind === "event") lines.push(`[church:evt-${tag}] Event: ${flat(item.title)}${date}.${summary}`);
    else if (item.kind === "way") lines.push(`[church:way-${tag}] Way to get involved: ${flat(item.title)}.${summary}`);
    else lines.push(`[church:${flat(item.kind)}-${tag}] ${flat(item.title)}.${summary}`);
  }
  return lines.join("\n");
}

// ---------- the import ----------

/** The recovery key, typed without being shown. When input is piped in, it is read from there. */
async function askForKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    let text = "";
    for await (const chunk of process.stdin) text += chunk;
    return text;
  }
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const ask = "Recovery key (it will not be shown): ";
  // readline redraws the line as it is typed: let the question through and nothing else.
  (prompt as any)._writeToOutput = (text: string) => {
    if (text.startsWith(ask)) process.stdout.write(ask);
  };
  return new Promise((resolve) =>
    prompt.question(ask, (answer) => {
      prompt.close();
      process.stdout.write("\n");
      resolve(answer);
    }),
  );
}

/** Runs the queries in a read-only transaction, on a connection of their own. */
async function reading<T>(databaseUrl: string, queries: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query("BEGIN READ ONLY");
    return await queries(db);
  } finally {
    await db.end();
  }
}

async function main() {
  const [email, named] = process.argv.slice(2);
  const sample = named ?? `my-${(email ?? "").split(/[^A-Za-z0-9]/)[0].toLowerCase()}`;
  if (!email || !/^my-[a-z0-9][a-z0-9-]*$/.test(sample)) {
    throw new Error('Usage: npx tsx --env-file=.env scripts/heartbeat-lab/import.ts <email> [sample]\nThe sample\'s name must start with "my-", so git ignores it.');
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");

  console.log(`Reading from ${new URL(databaseUrl).hostname}, read only.`);
  const user = await reading(databaseUrl, async (db) => (await db.query(`SELECT u.id, k."keyCheck" FROM "User" u LEFT JOIN "VaultKey" k ON k."userId" = u.id WHERE lower(u.email::text) = lower($1)`, [email])).rows[0]);
  if (!user) throw new Error("No account has that email.");
  if (!user.keyCheck) throw new Error("That account has no vault.");

  // No connection is open while the key is typed: the database closes one that is left waiting.
  const accountKey = decodeRecoveryKey(await askForKey());
  if (!accountKey) throw new Error("That is not a recovery key: it is the wrong length, or a character is mistyped.");
  if (keyCheck(accountKey) !== user.keyCheck) throw new Error("That recovery key is not this account's key.");

  await reading(databaseUrl, async (db) => {
    const key = recordKey(accountKey);
    const rows = (await db.query(`SELECT collection, id, ciphertext FROM "VaultRecord" WHERE "userId" = $1 AND collection = ANY($2)`, [user.id, COLLECTIONS])).rows;
    const opened: OpenedRecord[] = [];
    let unreadable = 0;
    for (const row of rows) {
      try {
        opened.push({ collection: row.collection, id: row.id, record: openRecord(key, row.collection, row.id, row.ciphertext) });
      } catch {
        unreadable++;
      }
    }

    const now = new Date();
    const { a, church, taken, glances, deviceOnlyGoals } = renderInputs(opened, now);
    let found = null;
    if (church?.status === "has" && church.churchId && !church.keepPrivate) {
      const row = (await db.query(`SELECT name, city FROM "Church" WHERE id = $1`, [church.churchId])).rows[0];
      const items = (await db.query(`SELECT * FROM "ChurchItem" WHERE "churchId" = $1 ORDER BY kind, "startsAt"`, [church.churchId])).rows;
      if (row) found = { ...row, items };
    }
    const b = renderChurch(church, found, now.toLocaleDateString("en-CA"));
    // What the lab gathered about their community, and what they answered in the lab, are not in the vault, so they are kept.
    const kept = readSample(sample);
    writeSample(sample, { a: [a, ...answersOf(kept.a)].join("\n"), b: withCommunity(b, communityOf(kept.b)) });

    console.log(`Opened ${opened.length} of ${rows.length} records${unreadable ? ` (${unreadable} could not be read)` : ""}.`);
    console.log(`Inputs A: ${Object.entries(taken).map(([kind, count]) => `${count} ${kind}`).join(", ") || "nothing"}.`);
    if (glances) console.log(`Left out ${glances} chapter visits of under a minute.`);
    if (deviceOnlyGoals) console.log(`Left out ${deviceOnlyGoals} device-only goals and what belongs to them.`);
    console.log(`Inputs B: ${b ? `${b.split("\n").length} entries from their church` : "nothing; the vault names no church"}.`);
    console.log(`Written to scripts/heartbeat-lab/samples/${sample}, which git ignores. It is private data, readable: keep it on this computer.`);
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
