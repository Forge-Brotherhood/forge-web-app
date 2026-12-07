import assert from "node:assert/strict";
import { test } from "node:test";
import { townFromAddress } from "./key";

test("one town however the address spells it", () => {
  const a = townFromAddress("Maple Hollow", "Ohio", "United States");
  const b = townFromAddress("  maple   hollow ", "ohio", "USA");
  const c = townFromAddress("Maple Hollow (and online)", "Ohio.", "united states of america");
  assert.equal(a?.key, "maple hollow|ohio|united states");
  assert.equal(b?.key, a?.key);
  assert.equal(c?.key, a?.key);
  assert.equal(a?.name, "Maple Hollow");
});

test("accents and full stops are dropped from the key, kept in the name", () => {
  const t = townFromAddress("Saint-Évrard", "Québec", "Canada");
  assert.equal(t?.key, "saint-evrard|quebec|canada");
  assert.equal(t?.name, "Saint-Évrard");
  assert.equal(townFromAddress("St. Albans", "", "UK")?.key, "st albans||united kingdom");
});

test("no town without a city and a country", () => {
  assert.equal(townFromAddress(null, "Ohio", "United States"), null);
  assert.equal(townFromAddress("Not stated", "Ohio", "United States"), null);
  assert.equal(townFromAddress("Maple Hollow", "Ohio", null), null);
});
