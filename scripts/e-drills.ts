// scripts/e-drills.ts — the LIVE E-drills (E1..E4). These are the only paths
// in this repo that create sandboxes, run agent prompts, and spend.
//
// Gates (both required):
//   1. assertLiveUnlocked()  — read-only `boat limits --json` must say canStart
//   2. --i-know-costs        — explicit acknowledgement of spend
//
// Measured wire formats: 2026-12-22 pins in src/boat-store.ts. Live-run
// corrections from 2026-12-24: `files ls` is single-level (listFiles walks),
// `new`/`fork --json` emit event lines (parse the last line).
//
// Usage (after `npm run build`):
//   node dist/scripts/e-drills.js e1 --i-know-costs            # full mirror
//   node dist/scripts/e-drills.js e2 --i-know-costs            # same-line conflict
//   node dist/scripts/e3 --  use: e3 --i-know-costs <mergedId> <branchA> <branchB>
//   node dist/scripts/e-drills.js e4 --i-know-costs <mergedSandboxId>
//
// Receipts: every drill writes drill-receipts/<drill>.json with latencies
// (wall-clock, measured, not estimated) and verdicts.

import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BoatSandboxStore,
  assertLiveUnlocked,
  ensureStoppedWithCompletedSnapshot,
  forkSandbox,
  pullBaseStore,
  runBoat,
} from "../src/boat-store.js";
import { applyMerge, computeMerge, resolveConflicts } from "../src/engine.js";
import { buildInjectionPrompt, digestBranchNdjson } from "../src/conversations.js";
import { runBoatVerification } from "../src/verifier.js";
import type { MergeReport, VerificationResult } from "../src/types.js";

const REMOTE_ROOT = "/home/user/app";
const BASE_TTL = 1200; // base box lives longer than the forks
const FORK_TTL = 900;
const PROVIDER = "mistral";

type Receipt = Record<string, unknown>;

async function saveReceipt(name: string, receipt: Receipt): Promise<void> {
  await mkdir("drill-receipts", { recursive: true });
  await writeFile(join("drill-receipts", `${name}.json`), JSON.stringify(receipt, null, 2));
  console.log(`receipt: drill-receipts/${name}.json`);
}

async function timed<T>(name: string, receipts: Receipt, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    const result = await fn();
    receipts[name] = { ms: Date.now() - t0 };
    return result;
  } catch (err) {
    receipts[name] = { ms: Date.now() - t0, error: (err as Error).message };
    throw err;
  }
}

const lastJsonLine = (out: string): unknown => {
  const lines = out.trim().split("\n").filter((l) => l.trim().startsWith("{"));
  return JSON.parse(lines[lines.length - 1]!) as { id?: string; sandboxId?: string; state?: string };
};

async function newBox(ttl: number): Promise<string> {
  const out = await runBoat({ bin: "boat", args: ["new", "--type", "small", "--ttl", String(ttl), "--json"] }, 300_000);
  const o = lastJsonLine(out) as { id?: string };
  if (!o.id) throw new Error(`boat new: no id in output: ${out.slice(0, 300)}`);
  return o.id;
}

async function promptOnce(sandboxId: string, text: string): Promise<string> {
  const out = await runBoat({ bin: "boat", args: ["prompt", sandboxId, "--provider", PROVIDER, text] }, 900_000);
  const lines = out.trim().split("\n").filter((l) => l.startsWith("{"));
  const doneLine = [...lines].reverse().find((l) => l.includes('"done"'));
  return doneLine ?? `turn-finished:${sandboxId}`;
}

async function teardown(ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await runBoat({ bin: "boat", args: ["delete", id, "--yes"] }, 60_000);
      console.log(`teardown: deleted ${id}`);
    } catch (err) {
      console.error(`teardown WARNING: ${id}: ${(err as Error).message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// E-1: full mirror. Push fixture -> stop+snapshot -> fork A/B -> prompts ->
// merge -> fresh fork -> apply -> verify. Records every latency.
// ---------------------------------------------------------------------------
export async function e1(iKnow: boolean): Promise<number> {
  const receipts: Receipt = { drill: "E1", startedAt: new Date().toISOString() };
  const created: string[] = [];
  try {
    await assertLiveUnlocked();
    if (!iKnow) throw new Error("refusing to spend: pass --i-know-costs");

    const base = await timed("newBase", receipts, () => newBox(BASE_TTL));
    created.push(base);
    console.log(`base: ${base}`);

    await timed("pushFixture", receipts, () => runBoat({ bin: "boat", args: ["push", base, "test/fixtures/app/base", "--to", REMOTE_ROOT, "--json"] }, 300_000));
    const pushed = await new BoatSandboxStore(base, { remoteRoot: REMOTE_ROOT }).listFiles();
    receipts.pushedFileCount = pushed.length;
    console.log(`pushed: ${pushed.length} regular files`);

    const stopRes = await timed("stopAndAwaitSnapshot", receipts, () =>
      ensureStoppedWithCompletedSnapshot(base, { stopAllowed: true, pollMs: 1000 }),
    );
    receipts.stopWait = stopRes;

    const branchA = await timed("forkA", receipts, () => forkSandbox(base, { ttlSecs: FORK_TTL }));
    const branchB = await timed("forkB", receipts, () => forkSandbox(base, { ttlSecs: FORK_TTL }));
    created.push(branchA, branchB);
    console.log(`branches: A=${branchA} B=${branchB}`);

    const promptA = "Small change, be precise. In src/pipeline.ts add one exported function: `export function exclamatory(s: string): string { return s.toUpperCase() + \"!\"; }` placed after the transforms constant. Add a new file src/text/shout.ts that imports exclamatory from ../pipeline.ts and exports `shout(text: string, times = 1)` repeating exclamatory(text) times with spaces. Add test file test/shout.test.ts with exactly 2 node:test tests (exclamatory appends ! and uppercases; shout repeats with spaces). Run the test suite (npm test) and make sure it passes. Change nothing else.";
    const promptB = "Small change, be precise. In src/pipeline.ts add one exported function at the very bottom of the file: `export function summarize(text: string, wordLimit: number): string` returning the first wordLimit whitespace-separated words joined by spaces. Add a new file src/text/echo.ts exporting `echo(text: string)` that returns `${apply('upper', text)} ${text}` using the pipeline's exported apply. Add a test file test/echo.test.ts with exactly 2 node:test tests (one for summarize, one for echo). Run the test suite (npm test) and make sure it passes. Change nothing else.";
    await timed("promptA", receipts, () => promptOnce(branchA, promptA));
    await timed("promptB", receipts, () => promptOnce(branchB, promptB));

    const baseStore = await timed("pullBaseStore", receipts, () => pullBaseStore(base, { remoteRoot: REMOTE_ROOT }));
    const a = new BoatSandboxStore(branchA, { remoteRoot: REMOTE_ROOT });
    const b = new BoatSandboxStore(branchB, { remoteRoot: REMOTE_ROOT });
    const aFiles = await a.listFiles();
    const bFiles = await b.listFiles();
    receipts.branchFileCounts = { a: aFiles.length, b: bFiles.length };

    let report: MergeReport;
    const computeStart = Date.now();
    report = await computeMerge(baseStore, a, b, { policy: "diff3" });
    receipts.computeMerge = { ms: Date.now() - computeStart, conflicts: report.summary.conflicts, files: report.summary.files, merged: report.summary.merged };
    console.log(`merge: files=${report.summary.files} mergedContent=${report.summary.merged} conflicts=${report.summary.conflicts}`);

    if (report.conflicts.length > 0) {
      // Fail-closed: E-1's prompts should not conflict. Record honestly and stop.
      await writeFile("drill-e1-conflicted-report.json", JSON.stringify(report, null, 2));
      receipts.verdict = "CONFLICTED";
      receipts.conflicts = report.conflicts.map((c) => ({ path: c.path, kind: c.kind }));
      await saveReceipt("e1", receipts);
      await teardown(created);
      console.error(`E-1 result: CONFLICTED — live prompts produced: ${report.conflicts.map((c) => `${c.path} (${c.kind})`).join(", ")}`);
      return 1;
    }

    const mergedId = await timed("forkMerged", receipts, () => forkSandbox(base, { ttlSecs: FORK_TTL }));
    created.push(mergedId);
    console.log(`merged fork: ${mergedId}`);
    const applyStart = Date.now();
    const applyRes = await applyMerge(report, baseStore, { a, b }, new BoatSandboxStore(mergedId, { remoteRoot: REMOTE_ROOT }));
    receipts.apply = { ms: Date.now() - applyStart, ...applyRes };
    console.log(`applied: ${JSON.stringify(applyRes)}`);

    const v: VerificationResult = await timed("verify", receipts, () =>
      runBoatVerification(mergedId, { command: "npm test", remoteCwd: REMOTE_ROOT }),
    );
    receipts.verifier = { verdict: v.verdict, reason: v.reason, exitCode: v.exitCode, ms: v.durationMs };
    console.log(`verifier: ${v.verdict} (${v.reason}, exit=${v.exitCode}, ${v.durationMs}ms)`);
    console.log(v.outputTail.split("\n").slice(-8).join("\n"));

    receipts.mergedSandboxId = mergedId;
    receipts.branchIds = { a: branchA, b: branchB };
    receipts.baseSandboxId = base;
    receipts.finishedAt = new Date().toISOString();
    await saveReceipt("e1", receipts);
    const accepted = gate(report, v);
    await teardown(created);
    console.log(accepted ? "E-1: ACCEPTED" : "E-1: REJECTED");
    return accepted ? 0 : 1;
  } catch (err) {
    receipts.error = (err as Error).message;
    await saveReceipt("e1-failed", receipts);
    console.error("E-1 ERROR:", (err as Error).message);
    await teardown(created);
    return 1;
  }
}

function gate(report: MergeReport, v: VerificationResult): boolean {
  return report.summary.clean && v.verdict === "pass";
}

// ---------------------------------------------------------------------------
// E-2: both conversations edit the SAME line -> structured conflict, fail-closed.
// ---------------------------------------------------------------------------
export async function e2(iKnow: boolean): Promise<number> {
  const receipts: Receipt = { drill: "E2", startedAt: new Date().toISOString() };
  const created: string[] = [];
  try {
    await assertLiveUnlocked();
    if (!iKnow) throw new Error("refusing to spend: pass --i-know-costs");
    const base = await newBox(BASE_TTL);
    created.push(base);
    await runBoat({ bin: "boat", args: ["push", base, "test/fixtures/app/base", "--to", REMOTE_ROOT, "--json"] }, 300_000);
    await ensureStoppedWithCompletedSnapshot(base, { stopAllowed: true, pollMs: 1000 });
    const branchA = await forkSandbox(base, { ttlSecs: FORK_TTL });
    const branchB = await forkSandbox(base, { ttlSewc: FORK_TTL } as never);
    created.push(branchA, branchB);

    const promptSame = (n: number) =>
      `Make exactly one edit: in src/config.ts change the precision value in the config object from 2 to ${n}. Change nothing else. Run the test suite once; do not fix anything else.`;
    await promptOnce(branchA, promptSame(3));
    await promptOnce(branchB, promptSame(4));

    const baseStore = await pullBaseStore(base, { remoteRoot: REMOTE_ROOT });
    const a = new BoatSandboxStore(branchA, { remoteRoot: REMOTE_ROOT });
    const b = new BoatSandboxStore(branchB, { remoteRoot: REMOTE_ROOT });
    const report = await computeMerge(baseStore, a, b, { policy: "diff3" });
    await writeFile("drill-e2-report.json", JSON.stringify(report, null, 2));
    receipts.conflicts = report.conflicts.map((c) => ({ path: c.path, kind: c.kind, hunks: c.hunks?.length ?? 0 }));
    receipts.clean = report.summary.clean;
    await saveReceipt("e2", receipts);
    await teardown(created);
    if (report.summary.clean) {
      console.error("E-2 FAILED: expected a conflict, got a clean report");
      return 1;
    }
    console.log(`E-2 PASSED: structured conflict (${report.conflicts.map((c) => c.kind).join(",")}) surfaced; branches untouched`);
    return 0;
  } catch (err) {
    receipts.error = (err as Error).message;
    await saveReceipt("e2-failed", receipts);
    console.error("E-2 ERROR:", (err as Error).message);
    await teardown(created);
    return 1;
  }
}

// ---------------------------------------------------------------------------
// E-3: injection drill on an existing merged sandbox (from E-1).
// ---------------------------------------------------------------------------
export async function e3(iKnow: boolean, mergedId: string, branchA: string, branchB: string): Promise<number> {
  const receipts: Receipt = { drill: "E3", mergedId, branchA, branchB };
  await assertLiveUnlocked();
  if (!iKnow) throw new Error("refusing to spend: pass --i-know-costs");
  if (!mergedId || !branchA || !branchB) throw new Error("usage: e-drills.js e3 --i-know-costs <merged> <branchA> <branchB>");
  const evA = await runBoat({ bin: "boat", args: ["events", branchA, "--json"] }, 60_000);
  const evB = await runBoat({ bin: "boat", args: ["events", branchB, "--json"] }, 60_000);
  const digestA = digestBranchNdjson(evA, "A");
  const digestB = digestBranchNdjson(evB, "B");
  const injection = buildInjectionPrompt({ a: digestA, b: digestB }, { files: 1, merged: 1, conflicts: 0, clean: true });
  await writeFile("drill-e3-injection-prompt.md", injection);
  receipts.digestA = { turns: digestA.prompts.length, tools: digestA.toolCalls, testStatus: digestA.testStatus };
  receipts.digestB = { turns: digestB.prompts.length, tools: digestB.toolCalls, testStatus: digestB.testStatus };
  await promptOnce(mergedId, injection);
  await saveReceipt("e3", receipts);
  console.log("E-3: injection prompt sent to a NEW conversation on the merged sandbox.");
  console.log("Verify by reading: boat events <merged> --json | jq 'select(.event==\"chat\")' | tail");
  return 0;
}

// ---------------------------------------------------------------------------
// E-4: rejection drill on an existing merged sandbox.
// ---------------------------------------------------------------------------
export async function e4(iKnow: boolean, mergedId: string): Promise<number> {
  const receipts: Receipt = { drill: "E4", mergedId: mergedId ?? "" };
  await assertLiveUnlocked();
  if (!iKnow) throw new Error("refusing to spend: pass --i-know-costs");
  if (!mergedId) throw new Error("usage: e-drills.js e4 --i-know-costs <mergedSandboxId>");
  const target = new BoatSandboxStore(mergedId, { remoteRoot: REMOTE_ROOT });
  const pipeline = new TextDecoder().decode(await target.readFile("src/pipeline.ts"));
  if (!pipeline.includes("exclamatory")) throw new Error("expected exclamatory in the merged sandbox pipeline");
  const sabotaged = pipeline.replace('+"!"', '+""').replace('+"!"', '+""');
  if (sabotaged === pipeline) throw new Error("sabotage replacement matched nothing");
  await target.writeFile("src/pipeline.ts", new TextEncoder().encode(sabotaged));
  const v = await runBoatVerification(mergedId, { command: "npm test", remoteCwd: REMOTE_ROOT });
  receipts.verifier = { verdict: v.verdict, reason: v.reason, exitCode: v.exitCode };
  await saveReceipt("e4", receipts);
  console.log(`verifier: ${v.verdict} (${v.reason}, exit=${v.exitCode})`);
  if (v.verdict !== "fail") {
    console.error("E-4 FAILED: the sabotage did NOT produce a rejection — the honesty gate is broken");
    return 1;
  }
  console.log("E-4 PASSED: broken merge REJECTED by execution, not by self-report");
  return 0;
}

const drills: Record<string, (iKnow: boolean, ...rest: string[]) => Promise<number>> = {
  e1: (f) => e1(f),
  e2: (f) => e2(f),
  e3: (f, ...rest) => e3(f, rest[0] ?? "", rest[1] ?? "", rest[2] ?? ""),
  e4: (f, ...rest) => e4(f, rest[0] ?? ""),
};

const which = process.argv[2];
const iKnow = process.argv.includes("--i-know-costs");
const rest = process.argv.slice(3).filter((a) => !a.startsWith("--"));
if (!which || !drills[which]) {
  console.error("usage: node dist/scripts/e-drills.js <e1|e2|e3|e4> --i-know-costs [args]");
  process.exit(2);
}
drills[which](iKnow, ...rest).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
