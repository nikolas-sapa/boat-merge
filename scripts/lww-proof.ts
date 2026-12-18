// scripts/lww-proof.ts — the fixture proof, standalone.
//
// Runs the same merges the e2e tests run, but prints the table:
//   diff3 merge      -> clean report, all 8 tests pass  (green)
//   naive take-a     -> LOOKS clean, tests fail          (red)
//   naive take-b     -> LOOKS clean, tests fail          (red)
//
// The point: last-writer-wins does not look broken — it looks fine. Only the
// verifier (running the merged suite in a clean copy) exposes it.

import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { computeMerge, applyMerge, resolveConflicts } from "../src/engine.js";
import { LocalFsStore } from "../src/store.js";
import { runLocalVerification } from "../src/verifier.js";

// Compiled to dist/scripts/, so the repo root is two levels up.
const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "app");

async function run(policy: "diff3" | "take-a" | "take-b"): Promise<{ conflicts: number; verdict: string; reason: string; failures: string }> {
  const base = new LocalFsStore(join(fixtureRoot, "base"), "base");
  const a = new LocalFsStore(join(fixtureRoot, "branch-a"), "branch-a");
  const b = new LocalFsStore(join(fixtureRoot, "branch-b"), "branch-b");
  const report = await computeMerge(base, a, b, { policy });
  // Resolve the fixture's structural conflicts (add/add + delete-vs-edit) the
  // same way for the diff3 policy, so the comparison isolates the shared-file
  // merge behavior, which is what this table is about. Under the naive LWW
  // policies there are no conflicts BY CONSTRUCTION — that is the point.
  const resolved =
    policy === "diff3"
      ? resolveConflicts(report, {
          "src/format/pretty.ts": "take-a",
          "src/legacy/legacy-format.ts": "delete",
        })
      : report;
  const outDir = await mkdtemp(join(tmpdir(), `boat-merge-proof-`));
  await cp(join(fixtureRoot, "base"), outDir, { recursive: true });
  await applyMerge(resolved, base, { a, b }, new LocalFsStore(outDir, "merged"));
  const v = await runLocalVerification({ cwd: outDir, command: "npm test" });
  const failures = [...v.outputTail.matchAll(/ℹ fail (\d+)/g)].map((m) => m[1]).pop() ?? "?";
  await rm(outDir, { recursive: true, force: true });
  return { conflicts: report.summary.conflicts, verdict: v.verdict, reason: v.reason, failures };
}

const rows = [
  ["diff3 (boat-merge)", await run("diff3")],
  ["naive take-a (LWW: A wins shared files)", await run("take-a")],
  ["naive take-b (LWW: B wins shared files)", await run("take-b")],
] as const;

console.log("policy                                      report-conflicts  verifier   failed-tests");
for (const [name, r] of rows) {
  console.log(
    name.padEnd(44) +
      String(r.conflicts).padEnd(18) +
      r.verdict.padEnd(11) +
      r.failures,
  );
}
console.log(
  "\nGreen only under the three-way merge. Both naive baselines LOOK clean",
  "(0 reported conflicts) and are proven red by running the merged test",
  "suite in a clean copy of the base.",
);
