import { NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { cleanupInvalidTokens, sendPushNotification } from "@/lib/apns";
import { appNow } from "@/lib/devClock";
import { isGuideAgentEnabled } from "@/lib/guide/agent/config";
import { runGuideCron } from "@/lib/guide/agent/cron";
import { prismaGuideStore } from "@/lib/guide/agent/prismaStore";
import { guideRun } from "@/lib/guide/agent/workflow";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";
import { prisma } from "@/lib/prisma";
import { isPlusAccount } from "@/lib/subscription/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET /api/cron/guide
// Every 5 minutes (heartbeat-agent-contract.md §10): sweep lapsed guide grants, send due guide
// notifications as they were sealed, and start a Workflow run for each person who is due. Protected by
// the cron secret. Off, apart from the sweep, unless GUIDE_AGENT_ENABLED=true. Logs counts only.
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const summary = await runGuideCron({
      store: prismaGuideStore,
      enabled: isGuideAgentEnabled(),
      isPlus: isPlusAccount,
      startWorkflow: async (runId) => {
        await start(guideRun, [runId]);
      },
      push: {
        // The notification service extension that opens the sealed text is iOS only.
        tokensFor: async (userId) =>
          (await prisma.pushToken.findMany({ where: { userId, isActive: true, platform: "ios" }, select: { token: true }, orderBy: { updatedAt: "desc" }, take: 20 })).map((t) => t.token),
        send: sendPushNotification,
        cleanup: cleanupInvalidTokens,
      },
      log: (event) => console.info(JSON.stringify(event)),
      now: appNow,
    });
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(JSON.stringify({ tag: "api.cron.guide", event: "failed", error: error instanceof Error ? error.name : "unknown" }));
    return NextResponse.json({ error: "Guide cron failed" }, { status: 500 });
  }
}
