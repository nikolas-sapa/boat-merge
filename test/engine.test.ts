// Tree-level engine unit tests: every status class, fail-closed apply,
// binary handling, and the gate.

import test from "node:test";
import assert from "node:assert/strict";

import { computeMerge, applyMerge } from "../src/engine.js";
import { MemoryStore } from "./helpers.js";

test("status: unchanged / modified-a / modified-b / deleted-both", async () => {
  const base = new MemoryStore("base").set("same.txt", "x").set("modA.txt", "b").set("modB.txt", "b").set("gone.txt", "z");
  const a = new MemoryStore("a").set("same.txt", "x").set("modA.txt", "A").set("modB.txt", "b");
  const b = new MemoryStore("b").set("same.txt", "x").set("modA.txt", "b").set("modB.txt", "B");
  const r = await computeMerge(base, a, b);
  const byPath = new Map(r.files.map((f) => [f.path, f]));
  assert.equal(byPath.get("same.txt")!.status, "unchanged");
  assert.equal(byPath.get("same.txt")!.action, "keep-base");
  assert.equal(byPath.get("modA.txt")!.status, "modified-a");
  assert.equal(byPath.get("modA.txt")!.action, "take-a");
  assert.equal(byPath.get("modB.txt")!.status, "modified-b");
  assert.equal(byPath.get("modB.txt")!.action, "take-b");
  assert.equal(byPath.get("gone.txt")!.status, "deleted-both");
  assert.equal(byPath.get("gone.txt")!.action, "keep-base");
  assert.equal(r.summary.clean, true);
});

test("status: added-a / added-b / added-both identical is clean / added-both differing conflicts", async () => {
  const base = new MemoryStore("base");
  const a = new MemoryStore("a").set("onlyA.txt", "A").set("both-same.txt", "S").set("both-diff.txt", "from A");
  const b = new MemoryStore("b").set("onlyB.txt", "B").set("both-same.txt", "S").set("both-diff.txt", "from B");
  const r = await computeMerge(base, a, b);
  const byPath = new Map(r.files.map((f) => [f.path, f]));
  assert.equal(byPath.get("onlyA.txt")!.status, "added-a");
  assert.equal(byPath.get("onlyB.txt")!.status, "added-b");
  assert.equal(byPath.get("both-same.txt")!.status, "added-both");
  assert.equal(byPath.get("both-same.txt")!.action, "take-a");
  assert.equal(byPath.get("both-diff.txt")!.status, "added-both");
  assert.equal(byPath.get("both-diff.txt")!.action, "conflict");
  assert.equal(r.summary.clean, false);
  assert.equal(r.conflicts[0]!.kind, "add-add");
  assert.ok(r.conflicts[0]!.hunks && r.conflicts[0]!.hunks.length > 0);
});

test("status: clean delete (one side deleted, other unchanged) vs delete/modify conflict", async () => {
  const base = new MemoryStore("base").set("delA.txt", "b").set("delConflict.txt", "b");
  const a = new MemoryStore("a"); // A deleted both files
  const b = new MemoryStore("b").set("delA.txt", "b").set("delConflict.txt", "modified by B"); // B kept delA, modified delConflict
  const r = await computeMerge(base, a, b);
  const byPath = new Map(r.files.map((f) => [f.path, f]));
  assert.equal(byPath.get("delA.txt")!.status, "deleted-a");
  assert.equal(byPath.get("delA.txt")!.action, "delete");
  assert.equal(byPath.get("delConflict.txt")!.action, "conflict");
  assert.equal(r.conflicts[0]!.kind, "delete-modify");
  assert.equal(r.summary.clean, false);
});

test("status: modified-both, non-overlapping hunks -> take-merged; overlapping -> modify-modify conflict", async () => {
  const shared = "one\nupper\ntwo\nlower\nthree";
  const base = new MemoryStore("base").set("p.js", shared);
  const a = new MemoryStore("a").set("p.js", "one\nUPPER\ntwo\nlower\nthree");
  const b = new MemoryStore("b").set("p.js", "one\nupper\ntwo\nLOWER\nthree");
  const clean = await computeMerge(base, a, b);
  const f = clean.files[0]!;
  assert.equal(f.status, "modified-both");
  assert.equal(f.action, "take-merged");
  assert.equal(clean.summary.clean, true);

  const a2 = new MemoryStore("a").set("p.js", "one\nA edit\ntwo\nlower\nthree");
  const b2 = new MemoryStore("b").set("p.js", "one\nB edit\ntwo\nlower\nthree");
  const conflicted = await computeMerge(base, a2, b2);
  assert.equal(conflicted.files[0]!.action, "conflict");
  assert.equal(conflicted.conflicts[0]!.kind, "modify-modify");
  // full base/a/b region content is in the report: nothing lost
  const hunk = conflicted.conflicts[0]!.hunks![0]!;
  assert.deepEqual(hunk.baseLines, ["upper"]);
  assert.deepEqual(hunk.aLines, ["A edit"]);
  assert.deepEqual(hunk.bLines, ["B edit"]);
});

test("binary: identical additions clean, differing -> binary conflict, never line-merged", async () => {
  const pngA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const pngB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2]);
  const base = new MemoryStore("base").set("logo.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]));
  const a = new MemoryStore("a").set("logo.png", pngA);
  const b = new MemoryStore("b").set("logo.png", pngB);
  const r = await computeMerge(base, a, b);
  assert.equal(r.files[0]!.action, "conflict");
  assert.equal(r.files[0]!.binary, true);
  assert.equal(r.conflicts[0]!.kind, "binary");
  assert.equal(r.conflicts[0]!.hunks, undefined, "binary conflicts carry no line hunks");

  const bSame = new MemoryStore("b").set("logo.png", pngA);
  const rSame = await computeMerge(base, a, bSame);
  assert.equal(rSame.summary.clean, true);
});

test("applyMerge is fail-closed on a conflicted report", async () => {
  const base = new MemoryStore("base").set("p.txt", "b");
  const a = new MemoryStore("a").set("p.txt", "A");
  const b = new MemoryStore("b").set("p.txt", "B");
  const report = await computeMerge(base, a, b);
  const target = new MemoryStore("target");
  await assert.rejects(() => applyMerge(report, base, { a, b }, target), /refusing to apply a conflicted merge/);
  assert.equal(target.files.size, 0, "nothing was written");
});

test("applyMerge with allowConflicts writes markers + both sides preserved", async () => {
  const base = new MemoryStore("base").set("p.txt", "b");
  const a = new MemoryStore("a").set("p.txt", "A");
  const b = new MemoryStore("b").set("p.txt", "B");
  const report = await computeMerge(base, a, b);
  const target = new MemoryStore("target");
  const { applied, conflicts } = await applyMerge(report, base, { a, b }, target, { allowConflicts: true });
  assert.equal(applied, 1);
  assert.equal(conflicts, 1);
  const merged = target.get("p.txt")!;
  assert.match(merged, /<<<<<<< a\nA\n=======\nB\n>>>>>>> b/);
  assert.equal(target.get("p.txt.merge-A"), "A");
  assert.equal(target.get("p.txt.merge-B"), "B");
});

test("applyMerge writes take-a/take-b/take-merged and honors clean deletes", async () => {
  const base = new MemoryStore("base").set("modA.txt", "b").set("modB.txt", "b").set("cleanDel.txt", "z").set("shared.js", "one\nupper\ntwo\nlower\nthree");
  const a = new MemoryStore("a").set("modA.txt", "A").set("modB.txt", "b").set("shared.js", "one\nUPPER\ntwo\nlower\nthree"); // A deleted cleanDel.txt
  const b = new MemoryStore("b").set("modA.txt", "b").set("modB.txt", "B").set("cleanDel.txt", "z").set("shared.js", "one\nupper\ntwo\nLOWER\nthree");
  const report = await computeMerge(base, a, b);
  const target = new MemoryStore("target");
  // Start target as a fresh copy of base, like a fresh fork of the base sandbox.
  for (const [p, d] of base.files) await target.writeFile(p, d);
  const { applied } = await applyMerge(report, base, { a, b }, target);
  assert.equal(target.get("modA.txt"), "A");
  assert.equal(target.get("modB.txt"), "B");
  assert.equal(target.get("shared.js"), "one\nUPPER\ntwo\nLOWER\nthree");
  assert.equal(target.get("cleanDel.txt"), undefined);
  assert.equal(applied, 4);
  assert.equal(report.summary.clean, true);
});

test("policy take-a / take-b are the naive baselines (union tree, winner per conflicted file)", async () => {
  const base = new MemoryStore("base").set("shared.js", "one\nupper\ntwo\nlower\nthree");
  const a = new MemoryStore("a").set("shared.js", "one\nUPPER\ntwo\nlower\nthree").set("onlyA.txt", "A");
  const b = MemoryStoreSet("shared.js", "one\nupper\ntwo\nLOWER\nthree", "onlyB.txt", "B");
  const rA = await computeMerge(base, a, b, { policy: "take-a" });
  assert.deepEqual(rA.files.map((f) => f.path).sort(), ["onlyA.txt", "onlyB.txt", "shared.js"]);
  assert.equal(rA.files.find((f) => f.path === "shared.js")!.action, "take-a");
  const rB = await computeMerge(base, a, b, { policy: "take-b" });
  assert.equal(rB.files.find((f) => f.path === "shared.js")!.action, "take-b");
  // naive policies report zero conflicts by construction — that is the point:
  // they LOOK clean and are wrong. The e2e test proves they fail verification.
  assert.equal(rA.summary.conflicts, 0);
});

function MemoryStoreSet(...kv: string[]): MemoryStore {
  const s = new MemoryStore("b");
  for (let i = 0; i < kv.length; i += 2) s.set(kv[i]!, kv[i + 1]!);
  return s;
}
