// The folder's edit in place: one exact replacement, or an append. Invented data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_FILE_CHARS } from "./config";
import { editFile, newFolder } from "./folder";

test("an edit replaces the one place its old text occurs and marks the file written", () => {
  const folder = newFolder({ "ideas.md": "## Strongest\n\n4. **Plan:** Rest. New.\n7. **Plan:** Work. New.\n" });
  assert.equal(editFile(folder, "ideas.md", "4. **Plan:** Rest. New.", "4. **Plan:** Rest. Sent 2026-12-09."), null);
  assert.equal(folder.files.get("ideas.md"), "## Strongest\n\n4. **Plan:** Rest. Sent 2026-12-09.\n7. **Plan:** Work. New.\n");
  assert.ok(folder.written.has("ideas.md"));
});

test("an empty old text appends, and creates the file when there is none", () => {
  const folder = newFolder({ "log.md": "# Log\n\n- 1 Dec: first heartbeat.\n" });
  assert.equal(editFile(folder, "log.md", "", "- 9 Dec: sent the Advent chain.\n"), null);
  assert.equal(folder.files.get("log.md"), "# Log\n\n- 1 Dec: first heartbeat.\n- 9 Dec: sent the Advent chain.\n");
  assert.equal(editFile(folder, "tries.md", "", "# Tries\n"), null);
  assert.equal(folder.files.get("tries.md"), "# Tries\n");
  assert.ok(folder.written.has("tries.md"));
});

test("an edit that cannot be placed exactly is refused with words the agent can act on, and changes nothing", () => {
  const folder = newFolder({ "who.md": "Told me: reads mornings.\nAssume: mornings.\n" });
  assert.match(editFile(folder, "who.md", "evenings", "x")!, /^Not written\. .*not in who\.md/);
  assert.match(editFile(folder, "who.md", "mornings", "x")!, /^Not written\. .*more than once/);
  assert.match(editFile(folder, "none.md", "a", "b")!, /^Not written\. There is no none\.md/);
  assert.match(editFile(folder, "../x.txt", "", "b")!, /named like/);
  assert.match(editFile(folder, "who.md", "", "x".repeat(MAX_FILE_CHARS))!, /at most 40000 characters/);
  assert.equal(folder.files.get("who.md"), "Told me: reads mornings.\nAssume: mornings.\n");
  assert.equal(folder.written.size, 0);
});
