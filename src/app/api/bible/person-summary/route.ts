import { NextRequest, NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { getPersonSummary, parsePersonQuery } from "@/lib/guide/personSummary";

// GET /api/bible/person-summary?name=Jacob&context=Isaac,Rebekah&refs=GEN:25:26
// A short AI summary of a person on a family tree, the same for everyone. Just { name, moments: [] } when none could be written.
export async function GET(request: NextRequest) {
  try {
    const authResult = await getAuth();
    if (!authResult) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const query = parsePersonQuery(request.nextUrl.searchParams);
    if (!query) {
      return NextResponse.json({ error: "name must be a name of up to 40 characters" }, { status: 400 });
    }
    return NextResponse.json(await getPersonSummary(query));
  } catch (error) {
    console.error("Error fetching person summary:", error);
    return NextResponse.json({ error: "Failed to fetch person summary" }, { status: 500 });
  }
}
