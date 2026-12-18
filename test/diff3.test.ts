// Line-level diff3 unit tests: every resolution class.

import test from "node:test";
import assert from "node:assert/strict";

import { diff3Merge, diff3MergeText, splitLines, joinLines, isBinary } from "../src/diff3.js";

const L = (s: string) => s.split("\n");

test("splitLines/joinLines round-trip, including trailing newline", () => {
  assert.deepEqual(joinLines(splitLines("a\nb\n")), "a\nb\n");
  assert.deepEqual(splitLines("a\nb"), ["a", "b"]);
  assert.deepEqual(splitLines(""), []);
});

test("clean: non-overlapping edits from both sides merge", () => {
  const base = L("one\nupper\ntwo\nlower\nthree");
  const a = L("one\nUPPER\ntwo\nlower\nthree"); // A edits region 1
  const b = L("one\nupper\ntwo\nLOWER\nthree"); // B edits region 2
  const r = diff3Merge(base, a, b);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, L("one\nUPPER\ntwo\nLOWER\nthree"));
});

test("clean: both sides make the identical edit", () => {
  const base = L("a\nb\nc");
  const same = L("a\nB\nc");
  const r = diff3Merge(base, same, same);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, same);
});

test("clean: insertion by A only", () => {
  const base = L("a\nb\nc");
  const a = L("a\nb\nX\nc");
  const r = diff3Merge(base, a, base);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, a);
});

test("clean: same-point insertion with identical content", () => {
  const base = L("a\nc");
  const a = L("a\nX\nc");
  const b = L("a\nX\nc");
  const r = diff3Merge(base, a, b);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, L("a\nX\nc"));
});

test("conflict: same-point insertion with different content", () => {
  const base = L("a\nc");
  const a = L("a\nA-side\nc");
  const b = L("a\nB-side\nc");
  const r = diff3Merge(base, a, b);
  assert.equal(r.conflicts.length, 1);
  const h = r.conflicts[0]!;
  assert.deepEqual(h.aLines, ["A-side"]);
  assert.deepEqual(h.bLines, ["B-side"]);
  assert.deepEqual(h.baseLines, []);
  // markers present, both sides visible in merged output
  const joined = r.merged.join("\n");
  assert.match(joined, /<<<<<<< a/);
  assert.match(joined, /A-side/);
  assert.match(joined, /B-side/);
  assert.match(joined, />>>>>>> b/);
});

test("conflict: overlapping edits from both sides", () => {
  const base = L("keep1\nline\nkeep2");
  const a = L("keep1\nA edit\nkeep2");
  const b = L("keep1\nB edit\nkeep2");
  const r = diff3Merge(base, a, b);
  assert.equal(r.conflicts.length, 1);
  assert.deepEqual(r.conflicts[0]!.aLines, ["A edit"]);
  assert.deepEqual(r.conflicts[0]!.bLines, ["B edit"]);
  assert.deepEqual(r.conflicts[0]!.baseLines, ["line"]);
});

test("clean: adjacent but non-overlapping edits (A ends where B begins)", () => {
  const base = L("a\nb\nc\nd");
  const a = L("A\nb\nc\nd"); // replaced line 0 only
  const b = L("a\nb\nc\nD"); // replaced line 3 only
  const r = diff3Merge(base, a, b);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, L("A\nb\nc\nD"));
});

test("clean: A deletes a region, B leaves it alone", () => {
  const base = L("a\nb\nc\nd");
  const a = L("a\nd");
  const r = diff3Merge(base, a, base);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, L("a\nd"));
});

test("clean: whole-file rewrite on one side only", () => {
  const base = L("a\nb\nc");
  const a = L("totally\nnew");
  const r = diff3Merge(base, a, base);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, L("totally\nnew"));
});

test("clean: empty base with both sides inserting the same text", () => {
  const r = diff3Merge([], L("x"), L("x"));
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged, ["x"]);
});

test("conflict: different whole-file rewrites on both sides", () => {
  const r = diff3Merge(L("a"), L("A1\nA2"), L("B1\nB2"));
  assert.equal(r.conflicts.length, 1);
});

test("isBinary: NUL byte in first 8KiB", () => {
  const data = new Uint8Array(100);
  data[50] = 0;
  assert.equal(isBinary(data), true);
  assert.equal(isBinary(new TextEncoder().encode("plain text\n")), false);
});

test("diff3MergeText convenience keeps trailing newlines", () => {
  const r = diff3MergeText("a\nb\n", "A\nb\n", "a\nB\n");
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.merged.join("\n"), "A\nB\n");
});
