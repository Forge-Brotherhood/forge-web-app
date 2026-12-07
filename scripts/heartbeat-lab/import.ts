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
import { renderEntries } from "@/lib/guide/agent/entries";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import { isCurrent, passagesInWords, type ChurchItemRow } from "@/lib/church/chatChurch";
import { answersOf, communityOf, readSample, withCommunity, writeSample } from "./core";

/** Left out: full transcripts (too large to hand over whole), brief keys and the reading position. */
const COLLECTIONS = ["preferences", "life_context", "memory", "goal", "reading_segment", "note", "highlight", "chat_session", "journal", "activity", "outreach", "guide_action", "guide_action_status"];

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
export const sharedKey = (accountKey: Buffer) => derive(accountKey, "forge.vault.shared.v1");

/** Opens one record: AES-256-GCM, base64 of nonce, ciphertext and tag, bound to its collection and id. */
export function openRecord(key: Buffer, collection: string, id: string, ciphertext: string): any {
  const data = Buffer.from(ciphertext, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${collection}/${id}`));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]).toString("utf8"));
}

/** The record opened with the first key that fits, or undefined when none does. */
function openWithAny(keys: Buffer[], collection: string, id: string, ciphertext: string): unknown {
  for (const key of keys) {
    try {
      return openRecord(key, collection, id, ciphertext);
    } catch {
      // the next key
    }
  }
  return undefined;
}

// ---------- records as entries ----------

const flat = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();
const short = (id: string) => id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();

/**
 * Inputs A from a person's opened records, through the app's own renderer (src/lib/guide/agent/entries.ts),
 * so the lab reads a person exactly as the guide does. Also the church their vault names (for Inputs B),
 * what was taken, by kind, and how many device-only goals were left out with what belongs to them.
 */
export function renderInputs(records: SharedRecord[], now: Date) {
  const { first, standing, entries } = renderEntries(records, now, Intl.DateTimeFormat().resolvedOptions().timeZone);
  const taken: Record<string, number> = {};
  for (const line of [...standing, ...entries.map((entry) => entry.line)]) {
    const kind = line.slice(1, line.indexOf(":"));
    taken[kind] = (taken[kind] ?? 0) + 1;
  }
  const value = (r: SharedRecord) => (r.value ?? {}) as any;
  const churchRecord = records.find((r) => r.collection === "life_context" && value(r).type === "church" && !(value(r).expiresAt && Date.parse(value(r).expiresAt) < now.getTime()));
  const church = churchRecord ? (value(churchRecord).value?.church ?? null) : null;
  const deviceOnlyGoals = records.filter((r) => r.collection === "goal" && value(r).deviceOnly).length;
  const a = [first, "", ...standing, ...entries.map((entry) => entry.line)].join("\n");
  return { a, church, taken, deviceOnlyGoals };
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
    // A record is under the record key or, once the phone has re-sealed it, the shared key: each is tried.
    const keys = [recordKey(accountKey), sharedKey(accountKey)];
    const rows = (await db.query(`SELECT collection, id, ciphertext, "updatedAt" FROM "VaultRecord" WHERE "userId" = $1 AND collection = ANY($2)`, [user.id, COLLECTIONS])).rows;
    const opened: SharedRecord[] = [];
    let unreadable = 0;
    for (const row of rows) {
      const value = openWithAny(keys, row.collection, row.id, row.ciphertext);
      if (value === undefined) unreadable++;
      else opened.push({ collection: row.collection, id: row.id, value, updatedAt: row.updatedAt });
    }

    const now = new Date();
    const { a, church, taken, deviceOnlyGoals } = renderInputs(opened, now);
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
