// Verifier tests: a merge is REJECTED when its tests fail. No self-reported
// success anywhere.

import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { computeMerge, applyMerge, resolveConflicts } from "../src/engine.js";
import { LocalFsStore } from "../src/store.js";
import { runLocalVerification, gateMerge } from "../src/verifier.js";

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "app");

test("verifier REJECTS a merged result whose test suite fails (sabotaged hunk)", async () => {
  const base = new LocalFsStore(join(fixtureRoot, "base"), "base");
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const rawReport = await computeMerge(base, a, b);
  // Resolve the fixture's structural conflicts (add/add + delete-modify)
  // exactly as the operator flow does; the sabotage below is separate.
  const report = resolveConflicts(rawReport, {
    "src/format/pretty.ts": "take-a",
    "src/legacy/legacy-format.ts": "delete",
  });
  assert.equal(report.summary.clean, true);

  const outDir = await mkdtemp(join(tmpdir(), "boat-merge-verify-"));
  try {
    await cp(join(fixtureRoot, "base"), outDir, { recursive: true });
    await applyMerge(report, base, { a, b }, new LocalFsStore(outDir, "merged"));
    // Sabotage: quietly break branch A's feature in the merged result —
    // exactly the failure mode a sloppy applier could produce.
    const pipelinePath = join(outDir, "src", "pipeline.ts");
    const original = await (await import("node:fs/promises")).readFile(pipelinePath, "utf8");
    assert.match(original, /toUpperCase\(\)\}!/, "merged pipeline should carry A's exclamatory");
    await writeFile(pipelinePath, original.replace("}!`;", "}`;"));

    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "fail");
    assert.equal(v.reason, "tests-failed");
    assert.notEqual(v.exitCode, 0);
    const gate = gateMerge(report, v);
    assert.equal(gate.accept, false);
    assert.equal(gate.reason, "tests-failed");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("verifier fails a command that cannot run (exit code, not crash)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boat-merge-verify2-"));
  try {
    const v = await runLocalVerification({ cwd: dir, command: "definitely-not-a-real-command-xyz" });
    assert.equal(v.verdict, "fail");
    assert.notEqual(v.exitCode, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verifier rejects an unclean report before any command runs", async () => {
  // gateMerge is pure: conflicts-present short-circuits regardless of verdict.
  const report = { summary: { clean: false, conflicts: 2 } };
  const fakePass = {
    verdict: "pass" as const,
    reason: "tests-passed",
    command: "x",
    exitCode: 0,
    outputTail: "",
    durationMs: 1,
    target: "t",
  };
  const gate = gateMerge(report, fakePass);
  assert.deepEqual(gate, { accept: false, reason: "conflicts-present(2)" });
});
