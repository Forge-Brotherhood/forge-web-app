import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { churchSummary } from "@/lib/church/churchStore";
import { summaryBodySchema } from "@/lib/church/requests";
import { appNow } from "@/lib/devClock";

export const runtime = "nodejs";

const noStore = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// POST /api/church/summary
// What the Home church screen shows. The church id is in the body, never the address. Touches the
// church's lastWantedAt, which carries no user. The log line has neither the user nor the church.
export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  try {
    if (!(await getAuth())) return noStore({ error: "Unauthorized" }, 401);
    const { churchId } = summaryBodySchema.parse(await request.json().catch(() => null));
    const summary = await churchSummary(churchId, appNow());
    console.info(JSON.stringify({ tag: "api.church.summary", event: summary ? "ok" : "not_found", latencyMs: Date.now() - startedAt }));
    return summary ? noStore(summary) : noStore({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof z.ZodError) return noStore({ error: "Invalid request data" }, 400);
    console.error(JSON.stringify({ tag: "api.church.summary", event: "failed", error: error instanceof Error ? error.name : "unknown", latencyMs: Date.now() - startedAt }));
    return noStore({ error: "Could not load the church" }, 500);
  }
}
