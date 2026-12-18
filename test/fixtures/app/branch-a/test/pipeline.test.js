import test from "node:test";
import assert from "node:assert/strict";

import { upper, lower, countWords, trimAll } from "../src/pipeline.js";

test("upper uppercases", () => {
  assert.equal(upper("hello"), "HELLO");
});

test("lower lowercases", () => {
  assert.equal(lower("HELLO"), "hello");
});

test("countWords counts", () => {
  assert.equal(countWords("a b  c"), 3);
});

test("trimAll trims each line", () => {
  assert.equal(trimAll("  a \n b "), "a\nb");
});
