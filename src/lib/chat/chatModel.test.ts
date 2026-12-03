import assert from "node:assert/strict";
import { test } from "node:test";
import { takesCacheBreakpoints } from "./chatModel";

test("cache breakpoints only for GPT-5.6 and later", () => {
  for (const model of ["gpt-5.6", "gpt-5.10", "gpt-6.2-sol", "gpt-6.1-terra"]) assert.equal(takesCacheBreakpoints(model), true, model);
  for (const model of ["gpt-5.5", "gpt-5.1-mini", "gpt-4.1", "o4-mini", "gpt-6"]) assert.equal(takesCacheBreakpoints(model), false, model);
});
