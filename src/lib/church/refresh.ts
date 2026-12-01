import type { Church } from "@prisma/client";
import { dueChurches, saveRead } from "@/lib/church/churchStore";
import { readChurch, type ReaderDeps } from "@/lib/church/reader/readChurch";
import { publicFetch } from "@/lib/church/reader/publicFetch";
import { callReaderModel } from "@/lib/church/readerModel";
import { appNow } from "@/lib/devClock";

/** The reader as the server runs it: public hosts only, the chat model, the server's Google key. */
export const serverReaderDeps = (): ReaderDeps => ({
  fetch: publicFetch,
  model: callReaderModel,
  now: appNow,
  googleApiKey: process.env.GOOGLE_API_KEY || null,
});

/**
 * One log line per read: counts and codes, and the church id only when `logId` is set. Never a user, an
 * address or anything read. A read started from a person's request leaves the id out, because the
 * host files its log lines under that request.
 */
export async function refreshChurch(church: Church, logId: boolean, deps: ReaderDeps = serverReaderDeps()): Promise<"active" | "unreadable" | "failed"> {
  const id = logId ? { churchId: church.id } : {};
  const startedAt = Date.now();
  try {
    const read = await readChurch(
      { id: church.id, name: church.name, website: church.website!, city: church.city, region: church.region, country: church.country, previous: church.sources },
      deps
    );
    const outcome = await saveRead(church, read, deps.now());
    console.info(
      JSON.stringify({
        tag: "church.read",
        event: outcome,
        ...id,
        refused: read.reach.refused,
        items: read.items.length,
        hasLatest: Boolean(read.latestMessage),
        hasSeries: Boolean(read.currentSeries),
        requests: read.cost.requests,
        modelCalls: read.cost.modelCalls,
        inputTokens: read.cost.inputTokens,
        outputTokens: read.cost.outputTokens,
        latencyMs: Date.now() - startedAt,
      })
    );
    return outcome;
  } catch (error) {
    console.error(JSON.stringify({ tag: "church.read", event: "error", ...id, error: error instanceof Error ? error.name : "unknown", latencyMs: Date.now() - startedAt }));
    return "failed";
  }
}

/** Reads the churches that are due, oldest first, starting no new read after `budgetMs`. */
export async function refreshDueChurches(budgetMs: number): Promise<{ due: number; read: number; unreadable: number; failed: number }> {
  const startedAt = Date.now();
  const due = await dueChurches(appNow(), 25);
  const summary = { due: due.length, read: 0, unreadable: 0, failed: 0 };
  for (const church of due) {
    if (Date.now() - startedAt > budgetMs) break;
    const outcome = await refreshChurch(church, true);
    if (outcome === "active") summary.read++;
    else summary[outcome]++;
  }
  return summary;
}
