import test from "node:test";
import assert from "node:assert/strict";

import { echo } from "../src/repeat.js";
import { repeat } from "../src/pipeline.js";

test("repeat repeats (branch B's pipeline edit)", () => {
  assert.equal(repeat("ha", 3), "ha ha ha");
});

test("echo defaults to twice", () => {
  assert.equal(echo("boom"), "boom boom");
});
