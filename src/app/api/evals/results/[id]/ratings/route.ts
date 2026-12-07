import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

const bodySchema = z.union([
  // A rating of one item: 1 to 5 and why. Rating the same item again replaces it.
  z.object({ itemKey: z.string().min(1).max(40), score: z.number().int().min(1).max(5), text: z.string().trim().max(2000).default("") }),
  // A free comment, on one item or on the whole result.
  z.object({ itemKey: z.string().min(1).max(40).nullable().default(null), comment: z.string().trim().min(1).max(4000) }),
]);

// POST /api/evals/results/[id]/ratings
// A person's rating of one item of an eval result, or a comment on it. Eval outputs are synthetic, so the
// words are stored readable. For the admin, with the cron secret.
export async function POST(request: NextRequest, { params }: RouteParams) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

  const { id } = await params;
  const result = await prisma.evalResult.findUnique({ where: { id }, select: { id: true } });
  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = parsed.data;
  if ("comment" in body) {
    const rating = await prisma.evalRating.create({ data: { resultId: id, kind: "comment", itemKey: body.itemKey, text: body.comment } });
    return NextResponse.json({ rating }, { status: 201 });
  }
  const rating = await prisma.$transaction(async (tx) => {
    const existing = await tx.evalRating.findFirst({ where: { resultId: id, kind: "rating", itemKey: body.itemKey }, select: { id: true } });
    return existing
      ? tx.evalRating.update({ where: { id: existing.id }, data: { score: body.score, text: body.text } })
      : tx.evalRating.create({ data: { resultId: id, kind: "rating", itemKey: body.itemKey, score: body.score, text: body.text } });
  });
  return NextResponse.json({ rating });
}
