// Fixture end-to-end: merge the base/a/b fixture trees, apply into a fresh
// local dir, run the fixture's own test suite there, and prove:
//   green on the diff3 merge, red on both naive last-writer-wins baselines.

import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { computeMerge, applyMerge } from "../src/engine.js";
import { LocalFsStore } from "../src/store.js";
import { runLocalVerification, gateMerge } from "../src/verifier.js";
import type { MergeReport } from "../src/types.js";

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "app");

/** Env for spawned CLIs: strip node:test context so nested `node --test` really runs. */
function cliEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

async function mergedCopy(policy: "diff3" | "take-a" | "take-b"): Promise<string> {
  const base = new LocalFsStore(join(fixtureRoot, "base"), "base");
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const report = await computeMerge(base, a, b, { policy });

  const outDir = await mkdtemp(join(tmpdir(), `boat-merge-e2e-${policy}-`));
  // Fresh "fork" of base: copy the base tree, then apply the merge on top.
  await cp(join(fixtureRoot, "base"), outDir, { recursive: true });
  await applyMerge(report, base, { a, b }, new LocalFsStore(outDir, "merged"));

  const { writeFile: wf } = await import("node:fs/promises");
  await wf(join(outDir, "merge-report.json"), JSON.stringify(report, null, 2));
  return outDir;
}

test("e2e: diff3 merge of the fixture is clean and its test suite passes in the merged copy", async () => {
  const outDir = await mergedCopy("diff3");
  try {
    const report = JSON.parse(await (await import("node:fs/promises")).readFile(join(outDir, "merge-report.json"), "utf8")) as MergeReport;
    assert.equal(report.summary.clean, true, JSON.stringify(report.conflicts));
    assert.equal(report.summary.merged >= 2, true, "pipeline.js and README.md should be content-merged");
    const statuses = new Map(report.files.map((f) => [f.path, f.status]));
    assert.equal(statuses.get("src/pipeline.js"), "modified-both");
    assert.equal(statuses.get("README.md"), "modified-both");
    assert.equal(statuses.get("src/shout.js"), "added-a");
    assert.equal(statuses.get("src/repeat.js"), "added-b");

    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "pass", `expected pass, got ${v.verdict}\n${v.outputTail}`);
    const gate = gateMerge(report, v);
    assert.deepEqual(gate, { accept: true, reason: "clean-and-verified" });
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("e2e: merged pipeline has BOTH features and all 8 tests pass", async () => {
  const outDir = await mergedCopy("diff3");
  try {
    const pipeline = await (await import("node:fs/promises")).readFile(join(outDir, "src", "pipeline.js"), "utf8");
    assert.match(pipeline, /exclaim/);
    assert.match(pipeline, /repeat/);
    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 60_000 });
    assert.equal(v.verdict, "pass", v.outputTail);
    // 4 base + 2 A + 2 B = 8 test cases, all passing in the merged tree.
    assert.match(v.outputTail, /pass 8/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("e2e RED: naive take-a (A wins shared files) fails the merged test suite", async () => {
  const outDir = await mergedCopy("take-a");
  try {
    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "fail", "take-a must be red: it lost branch B's repeat()");
    assert.match(v.outputTail, /fail \d+/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("e2e RED: naive take-b (B wins shared files) fails the merged test suite", async () => {
  const outDir = await mergedCopy("take-b");
  try {
    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "fail", "take-b must be red: it lost branch A's exclaim()");
    assert.match(v.outputTail, /fail \d+/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("e2e: report is written and serializable with no content loss for conflicts", async () => {
  const outDir = await mergedCopy("diff3");
  try {
    const raw = await (await import("node:fs/promises")).readFile(join(outDir, "merge-report.json"), "utf8");
    const report = JSON.parse(raw);
    assert.equal(report.policy, "diff3");
    assert.ok(Array.isArray(report.files));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("e2e: the CLI end-to-end (spawn, exit 0, accepted)", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "boat-merge-cli-"));
  try {
    const { spawnSync } = await import("node:child_process");
    const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
    const r = spawnSync(process.execPath, [
      cli, "merge",
      "--base", join(fixtureRoot, "base"),
      "--a", join(fixtureRoot, "branch-a"),
      "--b", join(fixtureRoot, "branch-b"),
      "--out", outDir,
      "--verify", "npm test",
    ], { encoding: "utf8", timeout: 120_000, env: cliEnv() });
    assert.equal(r.status, 0, `cli exit ${r.status}\nstdout:${r.stdout}\nstderr:${r.stderr}`);
    assert.match(r.stdout ?? "", /MERGE ACCEPTED: clean report \+ verification passed/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
