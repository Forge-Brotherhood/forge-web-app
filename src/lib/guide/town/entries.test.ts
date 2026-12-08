import assert from "node:assert/strict";
import { test } from "node:test";
import { aroundOf, churchEntries, townEntries } from "./entries";
import { CHURCH, FINDS, NOW, TOWN } from "./fixtures";

test("church lines are written as the lab's import writes them", () => {
  const lines = churchEntries(CHURCH, "2026-12-07", "Their church is Cedar Lane Fellowship, in Maple Hollow.").map((e) => e.line);
  assert.deepEqual(lines, [
    "[church:info] Their church is Cedar Lane Fellowship, in Maple Hollow.",
    '[church:evt-evtcarol] Event: Carols by Candlelight, 2026-12-13 at 18:00. An evening of carols.',
    "[church:way-wayfoodp] Way to get involved: Food Pantry Team. Sort and hand out food on Thursdays.",
    '[church:msg-msgadven] Message, 2026-12-06: "Waiting Well", on Isaiah 40:1-11, in the series "Advent".',
  ]);
});

test("town lines carry kind, details and source, and past finds are left out", () => {
  const entries = townEntries(TOWN, FINDS, NOW);
  assert.equal(entries.length, 4);
  assert.match(entries[0].line, /^\[town:area\] What follows was found by searching the web for what is on in and around Maple Hollow, Ohio, on 2026-12-07\./);
  assert.equal(entries[1].line, '[town:evt-aaaa1111] "Lantern Walk". When: Saturday 12 December, 5pm. Where: Riverside Park. A walk with lanterns for families. Cost: free. Source: https://parks.example.org/lantern-walk');
  assert.equal(entries[2].line, '[town:serve-dddd4444] "Winter Coat Drive". When: Drop-offs until 20 December. Where: Maple Hollow Library. Coats for children and adults. To do ahead: Wash coats first. Source: https://help.example.org/coats');
  assert.equal(entries[3].id, "town:place-99998888");
  assert.equal(entries[1].ref, "town:aaaa1111bbbb2222cccc3333");
  assert.deepEqual(townEntries(TOWN, [FINDS[3]], NOW), []);
});

test("aroundOf gives the church first, then the town, as plain entries", () => {
  const entries = aroundOf({ church: CHURCH, town: TOWN, items: FINDS }, NOW);
  assert.equal(entries[0].id, "church:info");
  assert.equal(entries.at(-1)!.id, "town:place-99998888");
  assert.deepEqual(Object.keys(entries[1]).sort(), ["id", "line"]);
  assert.equal(aroundOf({ church: CHURCH, town: null, items: [] }, NOW).length, 4);
});
