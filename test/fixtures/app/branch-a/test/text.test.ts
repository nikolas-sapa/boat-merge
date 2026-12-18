import test from "node:test";
import assert from "node:assert/strict";

import { slug, truncate, words, count, wrap } from "../src/text/index.ts";

test("slug normalizes separators", () => {
  assert.equal(slug("Hello, Boat World!"), "hello-boat-world");
});

test("truncate respects the limit", () => {
  assert.equal(truncate("abcdef", 5), "abcd…");
});

test("words splits on whitespace", () => {
  assert.deepEqual(words("a  b\tc"), ["a", "b", "c"]);
});

test("count counts occurrences", () => {
  assert.equal(count("a-b-a-b", "a-"), 2);
});

test("wrap breaks long lines", () => {
  assert.deepEqual(wrap("one two three four", 8), ["one two", "three", "four"]);
});
