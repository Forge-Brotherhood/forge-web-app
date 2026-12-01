import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeWebsite, resolveBodySchema, summaryBodySchema } from "./requests";

test("a church website is normalised to its host without www", () => {
  assert.deepEqual(normalizeWebsite("https://www.Northside.example/home#top"), { website: "https://www.northside.example/home", host: "northside.example" });
  assert.deepEqual(normalizeWebsite("northside.example"), { website: "https://northside.example/", host: "northside.example" });
  for (const bad of ["ftp://northside.example", "http://localhost/", "http://127.0.0.1/", "http://[::1]/", "https://user:pw@northside.example", "https://northside.example:8080/", "http://intranet/", "https://church.internal/", "not a url"]) {
    assert.equal(normalizeWebsite(bad), null, bad);
  }
});

test("POST /api/church/resolve body", () => {
  assert.deepEqual(resolveBodySchema.parse({ name: " Northside ", website: "https://northside.example", city: "Columbus", placeId: "ChIJ1" }), {
    name: "Northside",
    website: "https://northside.example",
    city: "Columbus",
    placeId: "ChIJ1",
  });
  assert.equal(resolveBodySchema.parse({ name: "House church", website: "", city: null }).website, undefined, "a church without a website is fine");
  for (const bad of [{}, { name: "" }, { name: "x".repeat(201) }, { name: "A", website: "http://127.0.0.1/" }, { name: "A", city: "x".repeat(101) }, { name: "A", placeId: 5 }]) {
    assert.equal(resolveBodySchema.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 60));
  }
});

test("POST /api/church/summary body carries the church id", () => {
  assert.deepEqual(summaryBodySchema.parse({ churchId: "c1" }), { churchId: "c1" });
  for (const bad of [{}, { churchId: "" }, { churchId: "x".repeat(65) }, null]) assert.equal(summaryBodySchema.safeParse(bad).success, false);
});
