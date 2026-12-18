import test from "node:test";
import assert from "node:assert/strict";

import { mean, median, mode, variance, stddev, range } from "../src/stats/index.ts";

test("mean of a series", () => {
  assert.equal(mean([1, 2, 3, 4]), 2.5);
});

test("median picks the middle", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("mode picks the most frequent", () => {
  assert.equal(mode([1, 2, 2, 3]), 2);
});

test("variance and stddev of a constant series are zero", () => {
  assert.equal(variance([5, 5, 5]), 0);
  assert.equal(stddev([5, 5, 5]), 0);
});

test("range is max minus min", () => {
  assert.equal(range([1, 9, 4]), 8);
});
