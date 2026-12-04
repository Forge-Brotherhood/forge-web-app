import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { fetchSiteIcon } from "@/lib/church/siteIcon";

export const runtime = "nodejs";

/**
 * GET /api/church-icon/[host]: a church website's icon, for the sources under Lumen's answers
 * (lumen-answers-plan.md). Only for a church we know, so it is no open proxy. The CDN keeps our copy,
 * so the phone never asks the church's site for it. Public: a church's icon is public, and the
 * request carries nothing about who asked.
 */

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=86400, s-maxage=86400" } });

export async function GET(_request: NextRequest, { params }: { params: Promise<{ host: string }> }) {
  const { host } = await params;
  const church = await prisma.church.findUnique({ where: { host: decodeURIComponent(host).toLowerCase() }, select: { website: true, host: true } });
  if (!church?.host) return notFound();
  const icon = await fetchSiteIcon(church.website ?? `https://${church.host}/`);
  if (!icon) return notFound();
  return new Response(icon.bytes, {
    headers: { "Content-Type": icon.type, "Cache-Control": "public, max-age=86400, s-maxage=2592000, stale-while-revalidate=604800" },
  });
}
