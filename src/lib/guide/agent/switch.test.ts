// The switch between the old heartbeat and the guide agent: the agent owns a person only with the
// switch on and a live guide grant, and the old beat route then answers with an empty beat.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import { beatOutputSchema } from "@/lib/heartbeat/schemas";
import { beatOffOutput, guideAgentOwns } from "./switch";

// The activity registry behind the beat schema opens the KV client; closed so the process exits.
after(() => getKVClient().disconnect?.());

const NOW = new Date("2026-12-07T15:00:00Z");
const grant = (at: Date | null) => async () => at;

test("the agent owns a person only with the switch on and a grant that has not lapsed", async () => {
  const live = new Date(NOW.getTime() + 60_000);
  assert.equal(await guideAgentOwns("u", NOW, { enabled: true, grantExpiresAt: grant(live) }), true);
  assert.equal(await guideAgentOwns("u", NOW, { enabled: false, grantExpiresAt: grant(live) }), false);
  assert.equal(await guideAgentOwns("u", NOW, { enabled: true, grantExpiresAt: grant(null) }), false);
  assert.equal(await guideAgentOwns("u", NOW, { enabled: true, grantExpiresAt: grant(NOW) }), false);
});

test("with the switch off the grant is never looked up", async () => {
  let looked = false;
  await guideAgentOwns("u", NOW, { enabled: false, grantExpiresAt: async () => ((looked = true), null) });
  assert.equal(looked, false);
});

test("the off beat is a valid, empty beat that calls no model and looks again a day later", () => {
  const out = beatOutputSchema.parse(beatOffOutput(NOW));
  assert.deepEqual([out.posts, out.activities, out.goalChanges, out.workingNotes], [[], [], [], []]);
  assert.equal(out.meta.modelCalled, false);
  assert.equal(out.nextBeatAt, "2026-12-08T15:00:00.000Z");
});
