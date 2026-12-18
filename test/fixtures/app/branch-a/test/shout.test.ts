import test from "node:test";
import assert from "node:assert/strict";

import { shout } from "../src/text/shout.ts";
import { exclamatory } from "../src/pipeline.ts";

test("exclamatory appends a bang and uppercases", () => {
  assert.equal(exclamatory("hi"), "HI!");
});

test("shout repeats the exclamation", () => {
  assert.equal(shout("hi", 3), "HI! HI! HI!");
});
