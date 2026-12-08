import { heartbeatRoute, noStore, readBody, unavailable } from "@/lib/heartbeat/http";
import { deleteGuideGrant, guideKmsIfAvailable, prismaGuideGrantStore as store, putGuideGrant, putGuideGrantSchema } from "@/lib/guide/vault/grant";
import { appNow } from "@/lib/devClock";

export const runtime = "nodejs";

// PUT /api/guide/grant
// Grants (or renews) the shared and push keys. Each is wrapped by KMS at once and only the wrapped forms are kept.
export const PUT = heartbeatRoute("api.guide.grant.put", async ({ userId, request, log }) => {
  const body = await readBody(request, putGuideGrantSchema);
  const kms = guideKmsIfAvailable();
  if (!kms) return unavailable();

  const result = await putGuideGrant({ store, kms }, userId, body, appNow());
  if (!result.ok) return noStore({ error: "That key is not this account's", code: result.reason }, 409);
  log({ event: "granted" });
  return noStore({ userId, expiresAt: result.expiresAt });
});

// DELETE /api/guide/grant
// Ends the grant: the wrapped keys are deleted. The guide's records stay in the vault. Always available.
export const DELETE = heartbeatRoute("api.guide.grant.delete", async ({ userId, log }) => {
  await deleteGuideGrant(userId);
  log({ event: "revoked" });
  return noStore({ success: true });
});
