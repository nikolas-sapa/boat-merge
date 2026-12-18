// Fixture end-to-end: merge the base/a/b fixture trees, apply into a fresh
// local dir, run the fixture's own test suite there, and prove:
//   green on the diff3 merge, red on both naive last-writer-wins baselines.
//
// The fixture (test/fixtures/app) is a 20+ file TypeScript project:
//   - 3 shared files edited on both branches (pipeline.ts, config.ts,
//     version.ts — different hunks, clean three-way merge),
//   - an add/add on src/format/pretty.ts (two different printers),
//   - a delete-vs-edit on src/legacy/legacy-format.ts,
//   - a binary file (assets/banner.bin) changed identically on both branches,
//   - non-overlapping new files (shout, memoize, echo, rate-limit).

import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { computeMerge, applyMerge, resolveConflicts } from "../src/engine.js";
import { LocalFsStore } from "../src/store.js";
import { runLocalVerification, gateMerge } from "../src/verifier.js";
import type { MergeReport } from "../src/types.js";

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "app");

function freshBase(): LocalFsStore {
  return new LocalFsStore(join(fixtureRoot, "base"), "base");
}

async function mergedCopy(policy: "diff3" | "take-a" | "take-b"): Promise<string> {
  const base = freshBase();
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const report = await computeMerge(base, a, b, { policy });

  const outDir = await mkdtemp(join(tmpdir(), `boat-merge-e2e-${policy}-`));
  // Fresh "fork" of base: copy the base tree, then apply the merge on top.
  await cp(join(fixtureRoot, "base"), outDir, { recursive: true });
  await applyMerge(report, base, { a, b }, new LocalFsStore(outDir, "merged"));
  return outDir;
}

test("fixture: raw merge report has the expected conflict structure", async () => {
  const base = freshBase();
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const report = await computeMerge(base, a, b);

  const byPath = new Map(report.files.map((f) => [f.path, f]));
  // shared-file edits, content-merged
  assert.equal(byPath.get("src/pipeline.ts")!.status, "modified-both");
  assert.equal(byPath.get("src/config.ts")!.status, "modified-both");
  assert.equal(byPath.get("src/version.ts")!.status, "modified-both");
  assert.equal(byPath.get("src/pipeline.ts")!.action, "take-merged");
  assert.equal(byPath.get("src/config.ts")!.action, "take-merged");
  assert.equal(byPath.get("src/version.ts")!.action, "take-merged");
  // binary, changed identically on both branches: clean
  assert.equal(byPath.get("assets/banner.bin")!.status, "modified-both");
  assert.equal(byPath.get("assets/banner.bin")!.action, "take-a");
  // add/add and delete-vs-edit: conflicts, NOT auto-merged
  assert.equal(byPath.get("src/format/pretty.ts")!.action, "conflict");
  assert.equal(byPath.get("src/legacy/legacy-format.ts")!.action, "conflict");
  assert.equal(report.summary.conflicts, 2);
  assert.equal(report.summary.clean, false);
});

test("fixture: resolutions close the conflicts; resolved report is clean", async () => {
  const base = freshBase();
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const raw = await computeMerge(base, a, b);
  const resolved = resolveConflicts(raw, {
    "src/format/pretty.ts": "take-a",
    "src/legacy/legacy-format.ts": "delete",
  });
  assert.equal(resolved.summary.clean, true);
  assert.equal(resolved.summary.resolvedConflicts, 2);
  assert.equal(resolved.files.find((f) => f.path === "src/format/pretty.ts")!.action, "take-a");
  assert.equal(resolved.files.find((f) => f.path === "src/legacy/legacy-format.ts")!.action, "delete");
});

test("fixture: merged tree passes the whole test suite (verification green)", async () => {
  const base = freshBase();
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const resolved = resolveConflicts(await computeMerge(base, a, b), {
    "src/format/pretty.ts": "take-a",
    "src/legacy/legacy-format.ts": "delete",
  });

  const outDir = await mkdtemp(join(tmpdir(), "boat-merge-fixture-"));
  try {
    await cp(join(fixtureRoot, "base"), outDir, { recursive: true });
    await applyMerge(resolved, base, { a, b }, new LocalFsStore(outDir, "merged"));

    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "pass", `expected pass, got fail\n${v.outputTail}`);
    // 17 base + 3 (shout×2, pretty×1) + 2 (echo) = 22 test cases, all green.
    assert.match(v.outputTail, /pass 22/);

    // The deletion really happened; the binary really merged.
    const banner = await (await import("node:fs/promises")).readFile(join(outDir, "assets", "banner.bin"), "utf8");
    assert.match(banner, /BANNER-V2/);
    const legacy = await (await import("node:fs/promises")).readFile(join(outDir, "src", "legacy", "legacy-format.ts"), "utf8").then(
      () => "exists",
      () => "gone",
    );
    assert.equal(legacy, "gone");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("fixture RED: naive take-a (A wins shared files) fails the merged suite", async () => {
  const outDir = await mergedCopy("take-a");
  try {
    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "fail", "take-a must be red: it lost B's summarize/echo behavior");
    assert.match(v.outputTail, /fail \d+/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("fixture RED: naive take-b (B wins shared files) fails the merged suite", async () => {
  const outDir = await mergedCopy("take-b");
  try {
    const v = await runLocalVerification({ cwd: outDir, command: "npm test", timeoutMs: 120_000 });
    assert.equal(v.verdict, "fail", "take-b must be red: it lost A's shout/exclamatory behavior");
    assert.match(v.outputTail, /fail \d+/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("fixture: CLI end-to-end with resolutions (spawn, exit 0, accepted)", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "boat-merge-cli-"));
  const { writeFileSync } = await import("node:fs");
  const resPath = join(outDir, "..", `resolutions-${Date.now()}.json`);
  try {
    writeFileSync(resPath, JSON.stringify({ "src/format/pretty.ts": "take-a", "src/legacy/legacy-format.ts": "delete" }));
    const { spawnSync } = await import("node:child_process");
    const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
    const r = spawnSync(process.execPath, [
      cli, "merge",
      "--base", join(fixtureRoot, "base"),
      "--a", join(fixtureRoot, "branch-a"),
      "--b", join(fixtureRoot, "branch-b"),
      "--out", outDir,
      "--verify", "npm test",
      "--resolutions", resPath,
    ], { encoding: "utf8", timeout: 180_000, env: cliEnv() });
    assert.equal(r.status, 0, `cli exit ${r.status}\nstdout:${r.stdout}\nstderr:${r.stderr}`);
    assert.match(r.stdout ?? "", /MERGE ACCEPTED: clean report \+ verification passed/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
    await rm(resPath, { force: true });
  }
});

/** Env for spawned CLIs: strip node:test context so nested `node --test` really runs. */
function cliEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
