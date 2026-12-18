import test from "node:test";
import assert from "node:assert/strict";

import { pretty } from "../src/format/pretty.ts";

test("pretty prints aligned key/value rows", () => {
  const out = pretty({ name: "boat", n: 3 });
  assert.match(out, /^name\s+boat$/m);
  assert.match(out, /^n\s+3$/m);
});
