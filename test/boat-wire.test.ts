// Boat wire-format + gate tests. All parsers are pinned to the MEASURED
// shapes from the 2026-12-22 FS/V/B-1 spikes (live box_20 account). No boat
// command that starts or spends anything is executed here; the gate test uses
// a fake `boat` executable printing the REAL captured limits JSON.


import { join } from "node:path";
import { tmpdir } from "node:os";

import test from "node:test";
import assert from "node:assert/strict";

import {
  assertLiveUnlocked,
  forkSandbox,
  parseBoatExec,
  parseBoatFilesGetMeta,
  parseBoatFilesLs,
  parseBoatFilesPutMeta,
  parseBoatInfo,
  parseBoatSnapshotLatest,
  parseBoatSnapshotPull,
  waitForSnapshotComplete,
  ensureStoppedWithCompletedSnapshot,
} from "../src/boat-store.js";
import {
  boatExecArgs,
  boatFilesGetArgs,
  boatFilesLsArgs,
  boatFilesPutArgs,
  boatFilesRmArgs,
  boatForkArgs,
  boatInfoArgs,
  boatSnapshotLatestArgs,
  boatSnapshotPullArgs,
  boatStopArgs,
} from "../src/wire-args.js";
import { BLOCKED_LIMITS_JSON, OPEN_LIMITS_JSON, fakeBoat } from "./helpers.js";

test("arg builders produce the measured CLI surface", () => {
  assert.deepEqual(boatForkArgs("bx_1", 600), ["fork", "bx_1", "--ttl", "600", "--json", "--wait"]);
  assert.deepEqual(boatSnapshotLatestArgs("bx_1"), ["snapshot", "latest", "bx_1", "--json"]);
  assert.deepEqual(boatSnapshotPullArgs("snap_1", "/tmp/out"), ["snapshot", "pull", "snap_1", "-o", "/tmp/out"]);
  assert.deepEqual(boatSnapshotPullArgs("snap_1", "/tmp/out", "/home/user/x"), [
    "snapshot", "pull", "snap_1", "-o", "/tmp/out", "--path", "/home/user/x",
  ]);
  assert.deepEqual(boatFilesLsArgs("bx_1", "/home/user/app"), ["files", "ls", "bx_1", "/home/user/app", "--json"]);
  assert.deepEqual(boatFilesGetArgs("bx_1", "/home/user/app/x"), ["files", "get", "bx_1", "/home/user/app/x"]);
  assert.deepEqual(boatFilesPutArgs("bx_1", "/tmp/stage", "/home/user/app/x"), ["files", "put", "bx_1", "/tmp/stage", "/home/user/app/x", "--json"]);
  assert.deepEqual(boatFilesRmArgs("bx_1", "/home/user/app/x"), ["files", "rm", "bx_1", "/home/user/app/x"]);
  // V-1 measured: exitCode is authoritative in the --json output.
  assert.deepEqual(boatExecArgs("bx_1", "/home/user/app", "npm test", 600), [
    "exec", "bx_1", "--cwd", "/home/user/app", "--timeout", "600", "--json", "bash", "-lc", "npm test",
  ]);
  assert.deepEqual(boatStopArgs("bx_1"), ["stop", "bx_1", "--json"]);
  assert.deepEqual(boatInfoArgs("bx_1"), ["info", "bx_1", "--json"]);
});

// --- measured wire shapes (2026-12-22) ----------------------------------------

const MEASURED_EXEC = JSON.stringify({
  commandId: "cmd_9f2", cwd: "/home/user/app", exitCode: 1, finishedAt: "2026-12-22T10:00:02Z",
  launcherFailed: false, oomKilled: false, signal: null, startedAt: "2026-12-22T10:00:00Z",
  stderr: "1 failing", stderrTruncated: false, stdout: "ℹ pass 21\nℹ fail 1", stdoutTruncated: false,
  success: false, timedOut: false,
});

test("parseBoatExec: measured shape; exitCode authoritative", () => {
  const r = parseBoatExec(MEASURED_EXEC);
  assert.equal(r.exitCode, 1);
  assert.equal(r.success, false);
  assert.equal(r.oomKilled, false);
  assert.match(r.stdout, /fail 1/);
});

test("parseBoatExec: missing exitCode is a hard error", () => {
  assert.throws(() => parseBoatExec(JSON.stringify({ success: true })), /exitCode missing/);
});

test("parseBoatFilesLs: measured shape {files:[...], success, truncated}", () => {
  const out = JSON.stringify({
    files: [
      { isDir: true, isSymlink: false, mode: "0755", modifiedAt: "2026-12-22T10:00:00Z", name: "src", path: "/home/user/app/src", size: 0 },
      { isDir: false, isSymlink: false, mode: "0644", modifiedAt: "2026-12-22T10:00:00Z", name: "pipeline.ts", path: "/home/user/app/src/pipeline.ts", size: 566 },
      { isDir: false, isSymlink: true, mode: "0777", modifiedAt: "2026-12-22T10:00:00Z", name: "latest", path: "/home/user/app/latest", size: 5 },
    ],
    path: "/home/user/app", success: true, truncated: false,
  });
  const files = parseBoatFilesLs(out);
  assert.deepEqual(files, [{ path: "src/pipeline.ts", size: 566 }]);
});

test("parseBoatFilesLs: truncated listing refuses (never merge on a partial tree)", () => {
  const out = JSON.stringify({ files: [{ isDir: false, isSymlink: false, mode: "0644", modifiedAt: "", name: "a", path: "/home/user/app/a", size: 1 }], path: "/home/user/app", success: true, truncated: true });
  assert.throws(() => parseBoatFilesLs(out), /truncated/);
});

test("parseBoatFilesGetMeta / PutMeta: measured shapes", () => {
  const g = parseBoatFilesGetMeta(JSON.stringify({ bytes: 566, endToEnd: true, id: "op_1", local: "/tmp/x/pipeline.ts", path: "/home/user/app/src/pipeline.ts" }));
  assert.equal(g.local, "/tmp/x/pipeline.ts");
  assert.equal(g.bytes, 566);
  const p = parseBoatFilesPutMeta(JSON.stringify({ bytes: 566, endToEnd: true, id: "op_2", path: "/home/user/app/src/pipeline.ts" }));
  assert.equal(p.bytes, 566);
});

test("parseBoatSnapshotLatest: measured shape", () => {
  const s = parseBoatSnapshotLatest(JSON.stringify({
    snapshot: {
      id: "snap_7", chainId: "chain_2", completedAt: "2026-12-22T10:00:00Z", contentFileCount: 42,
      contentSizeBytes: 101_000, fileCount: 44, generation: 3, kind: "incremental", origin: "captured",
      sandboxId: "bx_1", sizeBytes: 120_000, status: "completed",
    },
  }));
  assert.equal(s.id, "snap_7");
  assert.equal(s.status, "completed");
});

test("parseBoatSnapshotPull: measured shape; homeDir is where home_user/ lands", () => {
  const p = parseBoatSnapshotPull(JSON.stringify({
    dockerDir: "/tmp/out/docker", homeDir: "/tmp/out/home_user", layers: [], outputDir: "/tmp/out",
    pruned: null, skippedSymlinks: 0, snapshotId: "snap_7",
  }));
  assert.equal(p.homeDir, "/tmp/out/home_user");
  assert.equal(p.snapshotId, "snap_7");
});

test("parseBoatInfo: tolerant to top-level and nested shapes", () => {
  const top = parseBoatInfo(JSON.stringify({ state: "stopped", lastSnapshotStatus: "completed" }));
  assert.equal(top.state, "stopped");
  const nested = parseBoatInfo(JSON.stringify({ sandbox: { state: "running", lastSnapshotStatus: "capturing" } }));
  assert.equal(nested.state, "running");
  assert.equal(nested.lastSnapshotStatus, "capturing");
});

// --- B-1 wait-until-completed (mocked polling; NO live calls) ------------------

const noopSleep = async (): Promise<void> => undefined;

test("waitForSnapshotComplete: pending -> stopped+completed; forks only after completion", async () => {
  const frames = [
    JSON.stringify({ sandbox: { state: "stopping", lastSnapshotStatus: "pending" } }),
    JSON.stringify({ sandbox: { state: "stopped", lastSnapshotStatus: "pending" } }),
    JSON.stringify({ sandbox: { state: "stopped", lastSnapshotStatus: "completed" } }),
  ];
  let calls = 0;
  const r = await waitForSnapshotComplete(() => Promise.resolve(frames[calls++]!), { pollMs: 0, sleep: noopSleep });
  assert.equal(r.polls, 3);
  assert.equal(r.state, "stopped");
  assert.equal(r.lastSnapshotStatus, "completed");
});

test("waitForSnapshotComplete: times out rather than forking early (B-1 data-loss window)", async () => {
  // The measured failure mode: stop still pending -> the previous snapshot.
  const stuck = JSON.stringify({ sandbox: { state: "stopped", lastSnapshotStatus: "pending" } });
  await assert.rejects(
    () => waitForSnapshotComplete(() => Promise.resolve(stuck), { pollMs: 0, sleep: noopSleep, timeoutMs: 50 }),
    /timed out[\s\S]*Forking before the stop's snapshot completes/,
  );
});

test("ensureStopped: already stopped+completed returns without stopping", async () => {
  const done = JSON.stringify({ sandbox: { state: "stopped", lastSnapshotStatus: "completed" } });
  const r = await ensureStoppedWithCompletedSnapshot("bx_1", {
    boatBin: await fakeBoat(done),
  });
  assert.equal(r.stoppedNow, false);
  assert.equal(r.lastSnapshotStatus, "completed");
});

test("ensureStopped: refuses a RUNNING sandbox unless stop is explicitly allowed", async () => {
  const running = JSON.stringify({ sandbox: { state: "running", lastSnapshotStatus: "completed" } });
  const bin = await fakeBoat(running);
  await assert.rejects(
    () => ensureStoppedWithCompletedSnapshot("bx_1", { boatBin: bin }),
    /Forking now can lose[\s\S]*--allow-stop/,
  );
});

test("ensureStopped: with stop allowed, runs stop then waits for the completed snapshot", async () => {
  // Fake boat with persistent state: first `info` says running, after a `stop`
  // it says stopped+completed. (Each CLI invocation is a fresh shell, so the
  // state lives in a counter file, like the real platform's operation record.)
  const dir = await (await import("node:fs/promises")).mkdtemp(join(tmpdir(), "fakeboat-stop-"));
  const bin = join(dir, "boat");
  const script = [
    "#!/bin/sh",
    `state_file="$(dirname "$0")/state"`,
    'if [ "$1" = "info" ]; then',
    '  if [ -f "$state_file" ]; then',
    `    echo '${JSON.stringify({ sandbox: { state: "stopped", lastSnapshotStatus: "completed" } })}'`,
    "  else",
    `    echo '${JSON.stringify({ sandbox: { state: "running", lastSnapshotStatus: "completed" } })}'`,
    "  fi",
    'elif [ "$1" = "stop" ]; then',
    '  echo stopped > "$state_file"',
    `  echo '${"{}"}'`.replace("{}", '{"ok":true}'),
    "fi",
  ].join("\n");
  await (await import("node:fs/promises")).writeFile(bin, script, { mode: 0o755 });
  const r = await ensureStoppedWithCompletedSnapshot("bx_1", { boatBin: bin, pollMs: 0, sleep: noopSleep, stopAllowed: true });
  assert.equal(r.stoppedNow, true);
  assert.equal(r.state, "stopped");
  assert.equal(r.lastSnapshotStatus, "completed");
});

// --- gate ---------------------------------------------------------------------

test("GATE: assertLiveUnlocked REFUSES while the account is subscription_required-blocked", async () => {
  const bin = await fakeBoat(BLOCKED_LIMITS_JSON);
  await assert.rejects(
    () => assertLiveUnlocked(bin),
    /cannot start sandboxes[\s\S]*subscription_required[\s\S]*No fork\/exec\/files command may run/,
  );
});

test("GATE: assertLiveUnlocked passes only when boat limits reports canStart", async () => {
  const bin = await fakeBoat(OPEN_LIMITS_JSON);
  const state = await assertLiveUnlocked(bin);
  assert.equal(state.canStart, true);
});

// forkSandbox: exercises the fake CLI end to end on the parsing path.
test("forkSandbox parses the .id field of fork --json (recipe-documented)", async () => {
  const dir = await import("node:fs/promises").then((fs) => fs.mkdtemp("/tmp/fakeboat-fork-"));
  const bin = join(dir, "boat");
  await (await import("node:fs/promises")).writeFile(bin, '#!/bin/sh\necho \'{"id":"bx_new","state":"creating"}\'\n', { mode: 0o755 });
  const id = await forkSandbox("bx_1", { ttlSecs: 600, boatBin: bin });
  assert.equal(id, "bx_new");
});

