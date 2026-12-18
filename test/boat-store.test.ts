// BoatStore pure helpers + the live gate. NO boat command that starts or
// spends anything is executed here: the gate test uses a fake `boat`
// executable that prints the REAL captured blocked `boat limits --json`
// output (live, 2026-12-17).

import test from "node:test";
import assert from "node:assert/strict";

import {
  assertLiveUnlocked,
  boatExecArgs,
  boatFilesGetArgs,
  boatFilesLsArgs,
  boatFilesPutArgs,
  boatFilesRmArgs,
  boatForkArgs,
  boatSnapshotPullArgs,
  boatSnapshotTreeArgs,
  parseBoatFilesLs,
  parseSnapshotTree,
} from "../src/boat-store.js";
import { BLOCKED_LIMITS_JSON, OPEN_LIMITS_JSON, fakeBoat } from "./helpers.js";

test("arg builders produce the documented CLI surface", () => {
  assert.deepEqual(boatForkArgs("bx_1", 600), ["fork", "bx_1", "--ttl", "600", "--json", "--wait"]);
  assert.deepEqual(boatSnapshotTreeArgs("snap_1"), ["snapshot", "tree", "snap_1", "--json"]);
  assert.deepEqual(boatSnapshotPullArgs("snap_1", "/tmp/out", "/home/user/app/src/pipeline.js"), [
    "snapshot", "pull", "snap_1", "-o", "/tmp/out", "--path", "/home/user/app/src/pipeline.js",
  ]);
  assert.deepEqual(boatFilesLsArgs("bx_1", "/home/user/app"), ["files", "ls", "bx_1", "/home/user/app", "--json"]);
  assert.deepEqual(boatFilesGetArgs("bx_1", "/home/user/app/x"), ["files", "get", "bx_1", "/home/user/app/x"]);
  assert.deepEqual(boatFilesPutArgs("bx_1", "/tmp/stage", "/home/user/app/x"), ["files", "put", "bx_1", "/tmp/stage", "/home/user/app/x"]);
  assert.deepEqual(boatFilesRmArgs("bx_1", "/home/user/app/x"), ["files", "rm", "bx_1", "/home/user/app/x"]);
  assert.deepEqual(boatExecArgs("bx_1", "/home/user/app", "npm test", 600), [
    "exec", "bx_1", "--cwd", "/home/user/app", "--timeout", "600", "bash", "-lc", "npm test",
  ]);
});

test("parseSnapshotTree: JSON array form", () => {
  const files = parseSnapshotTree(JSON.stringify([{ path: "/home/user/app/src/a.js", size: 12 }, { path: "README.md", size: 3 }]));
  assert.deepEqual(files, [
    { path: "README.md", size: 3 },
    { path: "src/a.js", size: 12 },
  ]);
});

test("parseSnapshotTree: {files:[...]} envelope form", () => {
  const files = parseSnapshotTree(JSON.stringify({ files: [{ path: "a", size: 1 }] }));
  assert.deepEqual(files, [{ path: "a", size: 1 }]);
});

test("parseSnapshotTree: line form (size path and path size)", () => {
  const files = parseSnapshotTree("12 src/a.js\nREADME.md 3\nno-size-file\n");
  assert.deepEqual(files, [
    { path: "no-size-file", size: 0 },
    { path: "README.md", size: 3 },
    { path: "src/a.js", size: 12 },
  ]);
});

test("parseBoatFilesLs: JSON array with name/size fields", () => {
  const files = parseBoatFilesLs(JSON.stringify([{ name: "src/pipeline.js", size: 566 }, { name: ".", size: 0 }]));
  assert.deepEqual(files, [{ path: "src/pipeline.js", size: 566 }]);
});

test("parseBoatFilesLs: falls back to line parsing", () => {
  assert.deepEqual(parseBoatFilesLs("566 src/pipeline.js"), [{ path: "src/pipeline.js", size: 566 }]);
});

test("GATE: assertLiveUnlocked REFUSES while the account is subscription_required-blocked", async () => {
  // Real captured output of `boat limits --json` on the blocked account.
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
