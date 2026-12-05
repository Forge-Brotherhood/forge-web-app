import { NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { getHomeBundle } from "@/lib/vault/vaultStore";

// GET /api/vault/home
// What the app's Home reads as it opens, in one request: the key check and Home's records,
// ciphertext only.
export async function GET() {
  const authResult = await getAuth();
  if (!authResult) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  return NextResponse.json(await getHomeBundle(authResult.userId));
}
