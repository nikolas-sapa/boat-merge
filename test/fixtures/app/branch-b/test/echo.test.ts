import test from "node:test";
import assert from "node:assert/strict";

import { echo } from "../src/text/echo.ts";
import { summarize } from "../src/pipeline.ts";

test("summarize truncates to the word limit", () => {
  assert.equal(summarize("one two three four", 2), "one two");
});

test("echo mirrors the text with an uppercased twin", () => {
  assert.equal(echo("boat"), "BOAT boat");
});
