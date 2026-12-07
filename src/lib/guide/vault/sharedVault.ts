/**
 * PLACEHOLDER for the vault workstream (heartbeat-agent-contract.md §14). Only the signatures are
 * here, so the agent workstream type-checks; it is replaced whole at merge.
 */

export type SharedRecord = { collection: string; id: string; value: unknown; updatedAt: Date };
export type GuideKeys = { shared: Buffer; push: Buffer };

const notMerged = (): never => {
  throw new Error("not merged yet");
};

/** Null when the person has no live grant. The caller zeroes both buffers when done. */
export function unwrapGuideKeys(_userId: string): Promise<GuideKeys | null> {
  return notMerged();
}
/** Every shared record in these collections that opens with the key. Unreadable rows are skipped and counted, never thrown. */
export function listShared(_userId: string, _key: Buffer, _collections: string[]): Promise<{ records: SharedRecord[]; skipped: number }> {
  return notMerged();
}
/** Writes and deletes (value null) in one transaction, sealed under the key, scope "shared". */
export function saveShared(_userId: string, _key: Buffer, _writes: { collection: string; id: string; value: unknown | null }[]): Promise<void> {
  return notMerged();
}
/** Seals with associated data `<collection>/<id>`, the vault's wire form. */
export function sealWith(_key: Buffer, _collection: string, _id: string, _value: unknown): string {
  return notMerged();
}
export function openWith(_key: Buffer, _collection: string, _id: string, _ciphertext: string): unknown {
  return notMerged();
}
