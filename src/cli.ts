// boat-merge CLI.
//
//   node dist/src/cli.js merge --base DIR --a DIR --b DIR --out DIR [--verify "npm test"]
//
//   node dist/src/cli.js boat-merge --base-sandbox bx_x --a-sandbox bx_y --b-sandbox bx_z
//
// The `boat-merge` subcommand is the LIVE path. It is gated: it first runs
// `boat limits --json` (read-only) and refuses to touch anything that starts
// or spends while the account cannot start sandboxes. On 2026-12-17 the gate
// correctly refused with blockedReason=subscription_required. See DESIGN.md.

import { cp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { BoatSandboxStore, BoatSnapshotStore, assertLiveUnlocked, boatForkArgs } from "./boat-store.js";
import { computeMerge, applyMerge, resolveConflicts } from "./engine.js";
import { digestBranchNdjson, buildInjectionPrompt } from "./conversations.js";
import { LocalFsStore } from "./store.js";
import { gateMerge, runLocalVerification, runBoatVerification } from "./verifier.js";

type Args = Record<string, string | boolean | string[]>;

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (!tok.startsWith("--")) continue;
    const key = tok.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[key] = next;
      i++;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function usage(): string {
  return [
    "boat-merge — fork exists on Boat; merge is the missing primitive.",
    "",
    "Local (tests / fixture proof — no Boat account involved):",
    "  merge --base <dir> --a <dir> --b <dir> --out <dir> [--verify <cmd>] [--report <file>] [--allow-conflicts]",
    "",
    "Live (GATED on boat limits; writes nothing, starts nothing while blocked):",
    "  boat-merge --base-sandbox <id> --a-sandbox <id> --b-sandbox <id> [--verify-cmd <cmd>] [--ttl <sec>]",
    "",
    "  --help",
  ].join("\n");
}

async function cmdMerge(args: Args): Promise<number> {
  const baseDir = String(args.base ?? "");
  const aDir = String(args.a ?? "");
  const bDir = String(args.b ?? "");
  const outDir = String(args.out ?? "");
  if (!baseDir || !aDir || !bDir || !outDir) {
    console.error(usage());
    return 2;
  }
  const base = new LocalFsStore(resolve(baseDir), "base");
  const a = new LocalFsStore(resolve(aDir), "branch-a");
  const b = new LocalFsStore(resolve(bDir), "branch-b");
  const out = new LocalFsStore(resolve(outDir), "merged");

  const rawReport = await computeMerge(base, a, b, { policy: "diff3" });
  const reportPath = String(args.report ?? join(outDir, "merge-report.json"));

  // Operator resolution hook: --resolutions <file> maps conflicted paths to
  // "take-a" | "take-b" | "delete". The resolved report is what gets applied.
  let report = rawReport;
  if (rawReport.summary.conflicts > 0 && typeof args.resolutions === "string") {
    const { readFileSync } = await import("node:fs");
    const resolutions = JSON.parse(readFileSync(args.resolutions, "utf8")) as Record<string, string>;
    report = resolveConflicts(rawReport, resolutions as Record<string, "take-a" | "take-b" | "delete">);
    console.log(`resolutions applied: ${Object.keys(resolutions).length} path(s)`);
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));

  if (!report.summary.clean) {
    console.error(
      `merge has unresolved conflicts: ${report.conflicts.map((c) => c.path).join(", ")}`,
    );
    console.error(`report: ${reportPath}`);
    console.error("refusing to apply (fail-closed). Resolve via --resolutions <file> or use the raw report knowingly.");
    return 1;
  }

  // The applier's contract: the target starts as a FRESH FORK OF BASE (on
  // Boat, a new fork; locally, a copy of the base tree). Seed it, then apply.
  await cp(resolve(baseDir), resolve(outDir), { recursive: true });

  const { applied } = await applyMerge(report, base, { a, b }, out, { allowConflicts: false });
  console.log(`applied ${applied} change(s) -> ${outDir}`);
  console.log(`report: ${reportPath}`);

  if (typeof args.verify === "string") {
    console.log(`verifying: ${args.verify}`);
    const verification = await runLocalVerification({ cwd: resolve(outDir), command: args.verify });
    const gate = gateMerge(report, verification);
    console.log(`verifier: ${verification.verdict} (${verification.reason}, exit=${verification.exitCode}, ${verification.durationMs}ms)`);
    if (verification.outputTail) console.log(verification.outputTail.trim().split("\n").slice(-8).join("\n"));
    if (!gate.accept) {
      console.error(`MERGE REJECTED: ${gate.reason}`);
      return 1;
    }
    console.log("MERGE ACCEPTED: clean report + verification passed.");
  }
  return 0;
}

async function cmdBoatMerge(args: Args): Promise<number> {
  const baseSandbox = String(args["base-sandbox"] ?? "");
  const aSandbox = String(args["a-sandbox"] ?? "");
  const bSandbox = String(args["b-sandbox"] ?? "");
  const verifyCmd = String(args["verify-cmd"] ?? "npm test");
  const ttl = Number(args.ttl ?? 600);
  const fixtureRoot = String(args["remote-root"] ?? "/home/user/app");
  if (!baseSandbox || !aSandbox || !bSandbox) {
    console.error(usage());
    return 2;
  }

  // GATE (docs /limits, /cli-reference#boat-limits): nothing below this line
  // may run until `boat limits --json` reports canStart. While the account is
  // blocked (subscription_required, captured live 2026-12-17) this returns 3
  // and NOTHING spends: no fork, no exec, no files command.
  try {
    const state = await assertLiveUnlocked();
    console.log(`live gate passed (canStart=${state.canStart})`);
  } catch (err) {
    console.error((err as Error).message);
    return 3;
  }

  // Everything below is the live-spike execution path (DESIGN.md §4). It is
  // written now, but every boat CLI wire format it depends on carries an
  // UNVERIFIED marker and a spike item id; expect to adjust parsing after
  // B-1/FS-4/FS-5 capture real output.
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);

  // 1. EXACT base snapshot (docs /snapshots/resume-and-fork: a fork of a
  //    running sandbox uses the last background snapshot and can miss the
  //    last ~60s of writes; --exact closes the gap).
  await run("boat", ["snapshot", baseSandbox, "boat-merge-base", "--exact", "--json"]);
  const listed = await run("boat", ["snapshots", baseSandbox, "--json"]);
  // UNVERIFIED (FS-4): snapshots --json entry field names. Expect {id, name, ...}.
  const snaps = JSON.parse(listed.stdout) as Array<{ id?: string; name?: string }> | { snapshots?: Array<{ id?: string; name?: string }> };
  const snapList = Array.isArray(snaps) ? snaps : (snaps.snapshots ?? []);
  const baseSnap = snapList.find((s) => s.name === "boat-merge-base");
  if (!baseSnap?.id) {
    console.error("could not resolve the exact base snapshot id (spike item FS-4)");
    return 3;
  }
  const base = new BoatSnapshotStore(baseSnap.id);

  // 2. Branch trees off the fork sandboxes' live disks.
  const a = new BoatSandboxStore(aSandbox, { remoteRoot: fixtureRoot });
  const b = new BoatSandboxStore(bSandbox, { remoteRoot: fixtureRoot });
  const report = await computeMerge(base, a, b, { policy: "diff3" });

  if (!report.summary.clean) {
    console.error(`merge has ${report.summary.conflicts} conflict(s): ${report.conflicts.map((c) => c.path).join(", ")}`);
    console.error("MERGE REJECTED: conflicts-present (fail-closed; nothing was written)");
    return 1;
  }

  // 3. Fresh fork of the base as the merged result (docs /snapshots/resume-and-fork).
  const forked = await run("boat", boatForkArgs(baseSandbox, ttl));
  // UNVERIFIED (spike item B-2): fork --json output field for the new sandbox id.
  const forkObj = JSON.parse(forked.stdout) as { id?: string; sandboxId?: string };
  const mergedId = forkObj.id ?? forkObj.sandboxId;
  if (!mergedId) {
    console.error("could not resolve the merged fork id (spike item B-2)");
    return 3;
  }
  const target = new BoatSandboxStore(mergedId, { remoteRoot: fixtureRoot });
  await applyMerge(report, base, { a, b }, target);

  // 4. Verify in the merged sandbox (docs /cli-reference#boat-exec-id-command-).
  const verification = await runBoatVerification(mergedId, {
    command: verifyCmd,
    remoteCwd: fixtureRoot,
    timeoutSecs: 600,
  });
  const gate = gateMerge(report, verification);
  console.log(
    `verifier: ${verification.verdict} (${verification.reason}, exit=${verification.exitCode}, ${verification.durationMs}ms) in sandbox ${mergedId}`,
  );
  if (verification.outputTail) console.log(verification.outputTail.trim().split("\n").slice(-8).join("\n"));

  // 5. Conversation digests + injection prompt for the merged sandbox's new
  //    conversation (docs /integrated-agents/conversations). Summary
  //    injection, not memory merge — the prompt says so itself.
  const digestA = digestBranchNdjson((await run("boat", ["events", aSandbox, "--json"])).stdout, "A");
  const digestB = digestBranchNdjson((await run("boat", ["events", bSandbox, "--json"])).stdout, "B");
  const injection = buildInjectionPrompt(
    { a: digestA, b: digestB },
    { files: report.summary.files, merged: report.summary.merged, conflicts: report.summary.conflicts, clean: report.summary.clean },
  );
  const promptPath = "boat-merge-injection-prompt.md";
  await (await import("node:fs/promises")).writeFile(promptPath, injection);
  console.log(
    `branch A: ${digestA.toolCalls.map((t) => `${t.name}×${t.count}`).join(", ") || "no tools"}, testStatus=${digestA.testStatus}`,
  );
  console.log(
    `branch B: ${digestB.toolCalls.map((t) => `${t.name}×${t.count}`).join(", ") || "no tools"}, testStatus=${digestB.testStatus}`,
  );
  console.log(
    `injection prompt written to ${promptPath}; send with: boat prompt ${mergedId} --new "$(cat ${promptPath})"`,
  );

  if (!gate.accept) {
    console.error(`MERGE REJECTED: ${gate.reason}`);
    return 1;
  }
  console.log(`MERGE ACCEPTED: clean report + verification passed. merged sandbox: ${mergedId}`);
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (!command || command === "--help" || command === "help") {
    console.log(usage());
    return 0;
  }
  if (command === "merge") return cmdMerge(parseArgs(argv.slice(1)));
  if (command === "boat-merge") return cmdBoatMerge(parseArgs(argv.slice(1)));
  console.error(`unknown command: ${command}\n\n${usage()}`);
  return 2;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
