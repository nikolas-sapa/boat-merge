// scripts/e-drills.ts — the E-1..E-4 live drills, READY TO RUN.
//
// These drills CREATE SANDBOXES, RUN AGENT PROMPTS AND SPEND MONEY. They are
// gated twice:
//   1. assertLiveUnlocked() — `boat limits --json` must report canStart;
//   2. the --i-know-this-costs flag must be present.
// Run them ONLY when the agent provider is configured on the dashboard
// (pending as of 2026-12-22). Not executed during the offline build.
//
// Usage (after `npm run build`):
//   node dist/scripts/e-drills.js e1   # full mirror: exact base -> 2 forks -> 2 conversations -> merge -> verify
//   node dist/scripts/e-drills.js e2   # conflict drill: both conversations edit the same line
//   node dist/scripts/e-drills.js e3   # injection drill: digests -> new conversation on the merged sandbox
//   node dist/scripts/e-drills.js e4   # rejection drill: sabotage a merged file -> verifier must REJECT
//
// All measured wire formats are in src/boat-store.ts (2026-12-22 pins).

import { writeFile } from "node:fs/promises";

import {
  BoatSandboxStore,
  assertLiveUnlocked,
  ensureStoppedWithCompletedSnapshot,
  forkSandbox,
  pullBaseStore,
  runBoat,
} from "../src/boat-store.js";
import { applyMerge, computeMerge, resolveConflicts } from "../src/engine.js";
import { digestBranchNdjson, buildInjectionPrompt } from "../src/conversations.js";
import { gateMerge, runBoatVerification } from "../src/verifier.js";

const REMOTE_ROOT = "/home/user/app";
const TTL_SECS = 600;
const DRILL_RESOLVE = {
  "src/format/pretty.ts": "take-a",
  "src/legacy/legacy-format.ts": "delete",
} as const;

function guard(hasFlag: boolean): boolean {
  return hasFlag;
}

async function gateOrExit(iKnowThisCosts: boolean): Promise<void> {
  await assertLiveUnlocked(); // read-only
  if (!guard(iKnowThisCosts)) {
    throw new Error("refusing to spend: pass --i-know-this-costs (these drills create sandboxes and run prompts)");
  }
}

async function promptSandbox(sandboxId: string, text: string): Promise<void> {
  const out = await runBoat({ bin: "boat", args: ["prompt", sandboxId, "--new", "--json", text] }, 900_000);
  console.log(`prompted ${sandboxId}: ${out.trim().split("\n")[0]?.slice(0, 200)}`);
}

async function teardown(sandboxIds: string[]): Promise<void> {
  // Measured cost discipline: stopped sandboxes bill at 0.5x until archiveAfter.
  // The drills DELETE what they created; they never delete the operator's boxes.
  for (const id of sandboxIds) {
    try {
      await runBoat({ bin: "boat", args: ["delete", id, "--yes"] }, 60_000);
      console.log(`deleted ${id}`);
    } catch (err) {
      console.error(`WARNING: could not delete ${id}: ${(err as Error).message}`);
    }
  }
}

/** E-1 — full mirror. Success bar: report conflict-free after resolutions, verifier exit 0 on the merged fork. */
export async function e1(iKnowThisCosts: boolean): Promise<number> {
  await gateOrExit(iKnowThisCosts);
  console.log("E-1: push fixture base, snapshot --exact, fork branches, run conversations, merge, verify");

  // 1. Stage the fixture base into a fresh sandbox.
  const baseSandbox = await forkOfFreshBox();
  await runBoat({ bin: "boat", args: ["push", baseSandbox, "test/fixtures/app/base"] }, 300_000);
  console.log(`base sandbox: ${baseSandbox} (fixture pushed)`);

  // 2. Exact base: stop, wait for the completed snapshot (B-1 procedure),
  //    then fork branch sandboxes.
  await ensureStoppedWithCompletedSnapshot(baseSandbox, { stopAllowed: true });
  const branchA = await forkSandbox(baseSandbox, { ttlSecs: TTL_SECS });
  const branchB = await forkSandbox(baseSandbox, { ttlSecs: TTL_SECS });
  console.log(`branches: A=${branchA} B=${branchB}`);

  // 3. Two conversations, two different features (fixed small prompts).
  await promptSandbox(branchA, "In src/pipeline.ts add an exported function exclamatory(s) that returns `${s.toUpperCase()}!`. Add src/text/shout.ts exporting shout(text, times) using it, plus test/shout.test.ts with 2 tests. Run the suite; leave it green.");
  await promptSandbox(branchB, "In src/pipeline.ts add an exported function summarize(text, wordLimit) at the bottom. Add src/text/echo.ts exporting echo(text) that returns `${apply('upper', text)} ${text}` using pipeline's apply, plus test/echo.test.ts with 2 tests. Run the suite; leave it green.");

  // 4. Merge: base via snapshot pull, branches via files ls/get.
  const base = await pullBaseStore(baseSandbox, { remoteRoot: REMOTE_ROOT });
  const a = new BoatSandboxStore(branchA, { remoteRoot: REMOTE_ROOT });
  const b = new BoatSandboxStore(branchB, { remoteRoot: REMOTE_ROOT });
  const raw = await computeMerge(base, a, b);
  const report = raw.summary.conflicts > 0 ? resolveConflicts(raw, DRILL_RESOLVE) : raw;
  await writeFile("e1-merge-report.json", JSON.stringify(report, null, 2));
  console.log(`report: ${report.summary.files} files, ${report.summary.conflicts} raw conflicts, clean=${report.summary.clean}`);

  // 5. Merged fork of the stopped base, apply, verify.
  const mergedId = await forkSandbox(baseSandbox, { ttlSecs: TTL_SECS });
  await applyMerge(report, base, { a, b }, new BoatSandboxStore(mergedId, { remoteRoot: REMOTE_ROOT }));
  const v = await runBoatVerification(mergedId, { command: "npm test", remoteCwd: REMOTE_ROOT });
  console.log(`verifier: ${v.verdict} (${v.reason}, exit=${v.exitCode})`);
  console.log(v.outputTail);
  await teardown([baseSandbox, branchA, branchB, mergedId]);
  return gateMerge(report, v).accept ? 0 : 1;
}

/** E-2 — conflict drill: both conversations edit the SAME line; expect a structured modify-modify conflict, exit 1, branches untouched. */
export async function e2(iKnowThisCosts: boolean): Promise<number> {
  await gateOrExit(iKnowThisCosts);
  console.log("E-2: same-line edit on both branches -> structured conflict, fail-closed");
  const baseSandbox = await forkOfFreshBox();
  await runBoat({ bin: "boat", args: ["push", baseSandbox, "test/fixtures/app/base"] }, 300_000);
  await ensureStoppedWithCompletedSnapshot(baseSandbox, { stopAllowed: true });
  const branchA = await forkSandbox(baseSandbox, { ttlSecs: TTL_SECS });
  const branchB = await forkSandbox(baseSandbox, { ttlSecs: TTL_SECS });
  await promptSandbox(branchA, "Change the precision default in src/config.ts from 2 to 3. One line. Run the suite.");
  await promptSandbox(branchB, "Change the precision default in src/config.ts from 2 to 4. One line. Run the suite.");
  const base = await pullBaseStore(baseSandbox, { remoteRoot: REMOTE_ROOT });
  const a = new BoatSandboxStore(branchA, { remoteRoot: REMOTE_ROOT });
  const b = new BoatSandboxStore(branchB, { remoteRoot: REMOTE_ROOT });
  const report = await computeMerge(base, a, b);
  await writeFile("e2-merge-report.json", JSON.stringify(report, null, 2));
  const kind = report.conflicts[0]?.kind;
  console.log(`conflicts: ${report.summary.conflicts}, first kind: ${kind ?? "none"}`);
  await teardown([baseSandbox, branchA, branchB]);
  if (report.summary.clean) {
    console.error("E-2 FAILED: expected a modify-modify conflict, got a clean report");
    return 1;
  }
  console.log("E-2 PASSED: conflict surfaced, fail-closed, branch sandboxes untouched");
  return 0;
}

/** E-3 — injection drill: digests -> injection prompt -> new conversation on the merged sandbox references both branches without redoing work. */
export async function e3(iKnowThisCosts: boolean): Promise<number> {
  await gateOrExit(iKnowThisCosts);
  console.log("E-3: usage: e-drills.js e3 --i-know-this-costs <mergedSandboxId> <branchASandboxId> <branchBSandboxId>");
  const mergedId = process.argv[3];
  const branchAId = process.argv[4];
  const branchBId = process.argv[5];
  if (!mergedId || !branchAId || !branchBId) throw new Error("e3 needs the merged sandbox id and both branch sandbox ids");
  const evA = await runBoat({ bin: "boat", args: ["events", branchAId, "--json"] }, 60_000);
  const evB = await runBoat({ bin: "boat", args: ["events", branchBId, "--json"] }, 60_000);
  const digestA = digestBranchNdjson(evA, "A");
  const digestB = digestBranchNdjson(evB, "B");
  const injection = buildInjectionPrompt({ a: digestA, b: digestB }, { files: 0, merged: 0, conflicts: 0, clean: true });
  await writeFile("boat-merge-injection-prompt.md", injection);
  await promptSandbox(mergedId, injection);
  console.log("E-3: prompt sent; verify by reading the merged conversation (boat events) that both digests were referenced");
  return 0;
}

/** E-4 — rejection drill: sabotage one file in the merged sandbox; the verifier must REJECT. */
export async function e4(iKnowThisCosts: boolean): Promise<number> {
  await gateOrExit(iKnowThisCosts);
  console.log("E-4: requires an E-1 merged sandbox id as argument");
  const mergedId = process.argv[3];
  if (!mergedId) throw new Error("usage: e-drills.js e4 --i-know-this-costs <mergedSandboxId>");
  const target = new BoatSandboxStore(mergedId, { remoteRoot: REMOTE_ROOT });
  const pipeline = new TextDecoder().decode(await target.readFile("src/pipeline.ts"));
  if (!pipeline.includes("}!`")) throw new Error("expected branch A's exclamatory in the merged sandbox");
  await target.writeFile("src/pipeline.ts", new TextEncoder().encode(pipeline.replace("}!`", "}`")));
  const v = await runBoatVerification(mergedId, { command: "npm test", remoteCwd: REMOTE_ROOT });
  console.log(`verifier: ${v.verdict} (${v.reason}, exit=${v.exitCode})`);
  if (v.verdict !== "fail") {
    console.error("E-4 FAILED: the sabotage did not produce a rejection");
    return 1;
  }
  console.log("E-4 PASSED: broken merge is REJECTED by execution, not by self-report");
  return 0;
}

/** Helper for E-1/E-2: a fresh box from the fixture project template (small, short TTL). */
async function forkOfFreshBox(): Promise<string> {
  // Spawns a new small sandbox via `boat run` semantics without deleting it:
  // `boat new --type small --ttl 600 --json` and parse .id (recipe-documented).
  const out = await runBoat({ bin: "boat", args: ["new", "--type", "small", "--ttl", String(TTL_SECS), "--json"] }, 300_000);
  const obj = JSON.parse(out.trim().split("\n").pop()!) as { id?: string; sandboxId?: string };
  const id = obj.id ?? obj.sandboxId;
  if (!id) throw new Error(`boat new --json: no id in ${out.slice(0, 200)}`);
  return id;
}

const drills: Record<string, (flag: boolean) => Promise<number>> = { e1, e2, e3, e4 };
const which = process.argv[2];
const costs = process.argv.includes("--i-know-this-costs");
if (!which || !drills[which]) {
  console.error("usage: node dist/scripts/e-drills.js <e1|e2|e3|e4> [--i-know-this-costs] [...args]");
  process.exit(2);
}
drills[which]!(costs).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
