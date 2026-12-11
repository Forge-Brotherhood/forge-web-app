import { NextRequest, NextResponse } from "next/server";
import { agreement, compareItems } from "@/lib/evals/agreement";
import { canCompareSuites, compareRuns } from "@/lib/evals/compare";
import { evalSuite } from "@/lib/evals/suites";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

// GET /api/evals/runs/[id]?compareTo=
// One run and every result in it, with their ratings and how often the grader agrees with them, in this run
// and across the suite. With compareTo, another run of the same suite case by case, and for suites graded
// item by item, each rubric question's yes rate and each code check's failures before and after.
// Matched voice suites may also be compared across suite ids.
export async function GET(request: NextRequest, { params }: RouteParams) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const run = await prisma.evalRun.findUnique({
    where: { id },
    include: { results: { orderBy: [{ caseId: "asc" }, { repeat: "asc" }], include: { ratings: { orderBy: { createdAt: "asc" } } } } },
  });
  if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const suiteRated = await prisma.evalResult.findMany({
    where: { run: { suiteId: run.suiteId }, ratings: { some: { kind: "rating" } } },
    select: { id: true, items: true, ratings: { select: { resultId: true, kind: true, itemKey: true, score: true } } },
  });
  const agreed = {
    run: agreement(run.results, run.results.flatMap((r) => r.ratings)),
    suite: agreement(suiteRated, suiteRated.flatMap((r) => r.ratings)),
  };

  const compareTo = new URL(request.url).searchParams.get("compareTo");
  let comparison = null;
  if (compareTo) {
    const other = await prisma.evalRun.findUnique({
      where: { id: compareTo },
      include: { results: { orderBy: [{ caseId: "asc" }, { repeat: "asc" }], include: { ratings: { orderBy: { createdAt: "asc" } } } } },
    });
    if (!other || !canCompareSuites(evalSuite(run.suiteId), evalSuite(other.suiteId))) {
      return NextResponse.json({ error: "Choose a run of the same suite or its matched voice baseline" }, { status: 400 });
    }
    // The earlier of the two is "before", whichever way round they were asked for.
    // A case still running has no verdict yet.
    const done = <T extends { status: string }>(results: T[]) => results.filter((r) => r.status !== "running");
    const [before, after] = other.createdAt <= run.createdAt ? [done(other.results), done(run.results)] : [done(run.results), done(other.results)];
    comparison = { runId: other.id, run: other, cases: compareRuns(before, after), ...compareItems(before, after) };
  }

  return NextResponse.json({ run, comparison, agreement: agreed }, { headers: { "Cache-Control": "no-store" } });
}
