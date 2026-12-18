// Verifier: a merge is only as good as its tests. No self-reported success.
//
// Local: spawn the test command in the merged directory and judge by exit
// code. Boat: `boat exec <mergedSandboxId> ...` (docs /cli-reference#boat-exec-
// id-command-), same rule. This matches the forkatlas clean-fork verification
// standard: the merge is REJECTED unless the verification command exits 0.

import { spawn } from "node:child_process";

import type { VerificationResult } from "./types.js";
import { boatExecArgs } from "./boat-store.js";

export type VerifyOptions = {
  cwd: string;
  /** Shell command, e.g. `npm test` or `node --test test/`. */
  command: string;
  timeoutMs?: number;
  /** Keep at most this many trailing characters of output. */
  tailChars?: number;
};

export async function runLocalVerification(opts: VerifyOptions): Promise<VerificationResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const tailChars = opts.tailChars ?? 4000;

  // CRITICAL: strip the node:test context variable. When boat-merge's own
  // suite runs under `node --test`, a naive child inherits NODE_TEST_CONTEXT
  // and the nested test run SKIPS ALL FILES and exits 0 — a fake green that
  // would let a broken merge pass verification. (Found the hard way: every
  // rejection test silently "passed" before this line.)
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "0" };
  delete env.NODE_TEST_CONTEXT;

  const child = spawn("bash", ["-lc", opts.command], { cwd: opts.cwd, env });
  let output = "";
  const collect = (chunk: Buffer | string): void => {
    output += chunk.toString();
    if (output.length > tailChars * 4) output = output.slice(-tailChars * 4);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const exitCode = await new Promise<number | null>((resolve) => {
    child.on("close", (code) => resolve(code));
    child.on("error", () => resolve(null));
  });
  clearTimeout(timer);

  return {
    verdict: exitCode === 0 ? "pass" : "fail",
    reason: exitCode === 0 ? "tests-passed" : "tests-failed",
    command: opts.command,
    exitCode,
    outputTail: output.slice(-tailChars),
    durationMs: Date.now() - started,
    target: opts.cwd,
  };
}

/**
 * Boat-side verification (NOT EXECUTED while the account is blocked).
 * Runs the command in the merged fork via `boat exec` and judges by exit
 * code, exactly like runLocalVerification. `boat exec` exits with the
 * command's exit code (docs /cli-reference#boat-exec-id-command-: the CLI
 * surfaces the sandbox command's status; verify the exact --json exit-code
 * field in the live spike, item V-1).
 */
export async function runBoatVerification(
  sandboxId: string,
  opts: { command: string; remoteCwd: string; timeoutSecs?: number; boatBin?: string; timeoutMs?: number },
): Promise<VerificationResult> {
  const started = Date.now();
  const timeoutSecs = opts.timeoutSecs ?? 600;
  const args = boatExecArgs(sandboxId, opts.remoteCwd, opts.command, timeoutSecs);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileP = promisify(execFile);
  let outputTail = "";
  try {
    const { stdout } = await execFileP(opts.boatBin ?? "boat", args, {
      timeout: (opts.timeoutMs ?? 660_000),
      maxBuffer: 64 * 1024 * 1024,
    });
    outputTail = stdout.slice(-4000);
    // Live-spike item V-1: with --json, `boat exec` prints a JSON object that
    // includes the command's exit status; parse it instead of relying on the
    // CLI process exit code once verified.
    return {
      verdict: "pass",
      reason: "tests-passed",
      command: opts.command,
      exitCode: 0,
      outputTail,
      durationMs: Date.now() - started,
      target: `sandbox:${sandboxId}`,
    };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string; killed?: boolean };
    const exitCode = typeof e.code === "number" ? e.code : null;
    const timedOut = e.killed === true;
    return {
      verdict: timedOut ? "rejected" : "fail",
      reason: timedOut ? "verification-timeout" : "tests-failed",
      command: opts.command,
      exitCode,
      outputTail: ((e.stdout ?? "") + (e.stderr ?? "")).slice(-4000),
      durationMs: Date.now() - started,
      target: `sandbox:${sandboxId}`,
    };
  }
}

/** A merge is acceptable only when the report is clean AND verification passes. */
export function gateMerge(
  report: { summary: { clean: boolean; conflicts: number } },
  verification: VerificationResult,
): { accept: boolean; reason: string } {
  if (!report.summary.clean) {
    return { accept: false, reason: `conflicts-present(${report.summary.conflicts})` };
  }
  if (verification.verdict !== "pass") {
    return { accept: false, reason: verification.reason };
  }
  return { accept: true, reason: "clean-and-verified" };
}
