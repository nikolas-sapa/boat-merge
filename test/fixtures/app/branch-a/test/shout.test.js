import test from "node:test";
import assert from "node:assert/strict";

import { shout } from "../src/shout.js";
import { exclaim } from "../src/pipeline.js";

test("exclaim appends ! and uppercases (branch A's pipeline edit)", () => {
  assert.equal(exclaim("hi"), "HI!");
});

test("shout repeats the exclamation", () => {
  assert.equal(shout("hi", 3), "HI! HI! HI!");
});
