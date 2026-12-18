import test from "node:test";
import assert from "node:assert/strict";

import { config } from "../src/config.ts";

test("defaults carry precision and lowercase", () => {
  assert.equal(config.defaults.precision, 2);
  assert.equal(config.defaults.lowercase, true);
});

test("limits carry a positive byte cap", () => {
  assert.ok(config.limits.maxInputBytes > 0);
});
