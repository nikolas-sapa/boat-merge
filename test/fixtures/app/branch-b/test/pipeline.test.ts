import test from "node:test";
import assert from "node:assert/strict";

import { transforms, apply, register } from "../src/pipeline.ts";

test("upper transform uppercases", () => {
  assert.equal(apply("upper", "hello"), "HELLO");
});

test("lower transform lowercases", () => {
  assert.equal(apply("lower", "HELLO"), "hello");
});

test("register adds a custom transform", () => {
  register("reverse", (s) => [...s].reverse().join(""));
  assert.equal(apply("reverse", "abc"), "cba");
});

test("unknown transform throws", () => {
  assert.throws(() => apply("nope", "x"), /unknown transform/);
});

test("registry contains the builtins", () => {
  assert.ok(transforms["upper"]);
  assert.ok(transforms["lower"]);
});
