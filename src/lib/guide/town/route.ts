import { z } from "zod";

/**
 * GET /api/guide/town-set?churchId= (heartbeat-agent-contract.md §12), as a function of its parts so
 * its checks can be tested without Clerk or a database. The church id is not stored against the person,
 * and the log line has neither: only the outcome and a count.
 */

export const townSetQuerySchema = z.object({ churchId: z.string().trim().min(1).max(64) });

export type TownSetDeps = { signedIn: () => Promise<boolean>; townSet: (churchId: string, now: Date) => Promise<unknown[]>; now: () => Date };

export async function townSetResponse(url: URL, deps: TownSetDeps): Promise<{ status: number; body: unknown }> {
  const startedAt = Date.now();
  try {
    if (!(await deps.signedIn())) return { status: 401, body: { error: "Unauthorized" } };
    const parsed = townSetQuerySchema.safeParse({ churchId: url.searchParams.get("churchId") ?? undefined });
    if (!parsed.success) return { status: 400, body: { error: "Invalid request data" } };
    const items = await deps.townSet(parsed.data.churchId, deps.now());
    console.info(JSON.stringify({ tag: "api.guide.town-set", event: "ok", items: items.length, latencyMs: Date.now() - startedAt }));
    return { status: 200, body: { items } };
  } catch (error) {
    console.error(JSON.stringify({ tag: "api.guide.town-set", event: "failed", error: error instanceof Error ? error.name : "unknown", latencyMs: Date.now() - startedAt }));
    return { status: 500, body: { error: "Could not load the town set" } };
  }
}
