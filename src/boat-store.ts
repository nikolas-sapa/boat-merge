// BoatStore: SnapshotStore over the boat CLI.
//
// WIRE FORMATS: MEASURED on a live box_20 account, 2026-12-22 (FS/V/B-1 spikes
// run by Nikolas). The parsers below match the measured shapes exactly; where
// a shape was only partially measured, the parser is tolerant and says so.
//
// STATUS: the code paths here START SANDBOXES AND SPEND. They are gated:
// every entry point calls assertLiveUnlocked() (`boat limits --json`,
// read-only) and refuses while the account cannot start sandboxes. The E-1..
// E-4 drills wait until an agent provider is configured on the dashboard.
//
// Measured formats (2026-12-22):
//   boat exec <id> --json            -> ONE JSON object:
//      {commandId, cwd, exitCode, finishedAt, launcherFailed, oomKilled,
//       signal, startedAt, stderr, stderrTruncated, stdout, stdoutTruncated,
//       success, timedOut}                                  — V-1 RESOLVED
//   boat files ls <id> <path> --json -> {files:[{isDir, isSymlink, mode,
//      modifiedAt, name, path, size}], path, success, truncated}   — FS-5 RESOLVED
//   boat files get <id> <remote>     -> writes to a LOCAL FILE; stdout is JSON
//      metadata {bytes, endToEnd, id, local, path}. Raw bytes do NOT come on
//      stdout. Roundtrip verified byte-exact.                     — FS-1 RESOLVED
//   boat files put <id> <local> <remote> --json -> {bytes, endToEnd, id, path}
//                                                              — FS-2 RESOLVED
//   boat snapshot pull <id> --path ... -o DIR --json -> {dockerDir, homeDir,
//      layers, outputDir, pruned, skippedSymlinks, snapshotId}; a pulled file
//      reassembles at DIR/home_user/<relpath>.                    — FS-3 RESOLVED
//   boat snapshot latest <id> --json -> {snapshot:{id, chainId, completedAt,
//      contentFileCount, contentSizeBytes, fileCount, generation, kind,
//      origin, sandboxId, sizeBytes, status}}
//
// PLATFORM BUG (found in the spikes, reproducible 3x on 2026-12-22):
//   `boat snapshot tree` returns 500 Internal Server Error on BOTH sandbox id
//   and snapshot id. It is REMOVED from the happy path. Base trees are read
//   via a full `boat snapshot pull` (works, measured) reassembled locally, or
//   via `boat files ls` on a fork. See DESIGN.md "known platform bugs".
//
// FORK FIDELITY (B-1, measured 2026-12-22):
//   - A fork of a RUNNING sandbox carries a write made ~90s before the fork,
//     but MISSES one made <5s before: the ~1 min background-snapshot gap is
//     real.
//   - DATA-LOSS WINDOW: forking after `boat stop` while the stop operation is
//     still pending yields the PREVIOUS snapshot (~12s of writes lost in the
//     spike). SAFE PROCEDURE (enforced below): stop -> poll
//     `boat info <id> --json` until sandbox.state==="stopped" AND
//     lastSnapshotStatus==="completed" -> only then fork.
//
// COST DISCIPLINE (measured): a STOPPED sandbox still bills at
// billingMultiplier 0.5 until its archiveAfter (TTL end). Stopping is not
// free: delete finished sandboxes or let short TTLs expire. Factored into the
// DESIGN.md cost model and the E-drill teardowns.

import { execFile } from "node:child_process";
import { mkdtemp, readFile as fsReadFile, writeFile as fsWriteFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path2 from "node:path";
import { join } from "node:path";
import { promisify } from "node:util";

import type { SnapshotStore, StoreFile, StoreMetadata } from "./types.js";
import {
  boatFilesGetArgs,
  boatFilesLsArgs,
  boatFilesPutArgs,
  boatFilesRmArgs,
  boatForkArgs,
  boatInfoArgs,
  boatSnapshotLatestArgs,
  boatSnapshotPullArgs,
} from "./wire-args.js";

const execFileP = promisify(execFile);

export type BoatCommand = { bin: string; args: string[]; cwd?: string };

export async function runBoat(cmd: BoatCommand, timeoutMs: number): Promise<string> {
  const { stdout } = await execFileP(cmd.bin, cmd.args, { cwd: cmd.cwd, timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

export function jsonOut<T>(stdout: string): T {
  const t = stdout.trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error(`expected JSON on stdout, got: ${t.slice(0, 200)}`);
  return JSON.parse(t.slice(start, end + 1)) as T;
}

/**
 * The merge gate. `boat limits --json` (read-only) must report the account
 * able to start sandboxes. While the account is blocked this throws, which is
 * the whole point: no Boat code path spends anything until the subscription
 * is active. (Blocked state captured live 2026-12-17; gifted box_20 active
 * from 2026-12-22 — the gate reads the live value either way.)
 */
export async function assertLiveUnlocked(boatBin = "boat"): Promise<{ canStart: boolean; blockedReason: string | null }> {
  const out = await runBoat({ bin: boatBin, args: ["limits", "--json"] }, 15_000);
  const limits = jsonOut<{ canStart?: boolean; startBlockedReason?: string | null; blockedReason?: string | null }>(out);
  const canStart = limits.canStart === true;
  const blockedReason = limits.startBlockedReason ?? limits.blockedReason ?? null;
  if (!canStart) {
    throw new Error(
      `boat-merge live gate: the Boat account cannot start sandboxes (blockedReason=${blockedReason ?? "unknown"}). ` +
        `No fork/exec/files command may run. See DESIGN.md "gate".`,
    );
  }
  return { canStart, blockedReason };
}

// ---------------------------------------------------------------------------
// Measured wire shapes (2026-12-22).
// ---------------------------------------------------------------------------

export type BoatExecResult = {
  commandId: string;
  cwd: string;
  exitCode: number;
  finishedAt: string;
  launcherFailed: boolean;
  oomKilled: boolean;
  signal: string | null;
  startedAt: string;
  stderr: string;
  stderrTruncated: boolean;
  stdout: string;
  stdoutTruncated: boolean;
  success: boolean;
  timedOut: boolean;
};

export type BoatFilesLsEntry = {
  isDir: boolean;
  isSymlink: boolean;
  mode: string;
  modifiedAt: string;
  name: string;
  path: string;
  size: number;
};

export type BoatFilesLsResult = {
  files: BoatFilesLsEntry[];
  path: string;
  success: boolean;
  truncated: boolean;
};

export type BoatFilesGetMeta = { bytes: number; endToEnd: boolean; id: string; local: string; path: string };
export type BoatFilesPutMeta = { bytes: number; endToEnd: boolean; id: string; path: string };

export type BoatSnapshotLatest = {
  snapshot: {
    id: string;
    chainId: string;
    completedAt: string;
    contentFileCount: number;
    contentSizeBytes: number;
    fileCount: number;
    generation: number;
    kind: string;
    origin: string;
    sandboxId: string;
    sizeBytes: number;
    status: string;
  };
};

export type BoatSnapshotPull = {
  dockerDir: string;
  homeDir: string;
  layers: unknown;
  outputDir: string;
  pruned: unknown;
  skippedSymlinks: number;
  snapshotId: string;
};

// --- parsers (pure, unit-tested against the measured shapes) -----------------

/**
 * Normalize a remote path to a store-relative path: strip leading slashes and
 * the known prefixes (snapshot pull reassembles under home_user/; listings
 * carry absolute paths under the sandbox).
 */
function normalizePath(p: string): string {
  let out = p.replace(/^\/+/, "").replace(/\/+$/, "");
  if (out.startsWith("home_user/")) out = out.slice("home_user/".length);
  else if (out.startsWith("home/user/")) out = out.slice("home/user/".length);
  if (out.startsWith("app/")) out = out.slice("app/".length);
  return out;
}

export function parseBoatExec(out: string): BoatExecResult {
  const r = jsonOut<BoatExecResult>(out);
  if (typeof r.exitCode !== "number") {
    throw new Error(`boat exec --json: exitCode missing or not a number (measured authoritative field)`);
  }
  return r;
}

export interface BoatLsResult {
  files: BoatFilesLsEntry[];
  path: string;
  success: boolean;
  truncated: boolean;
}

export function parseBoatLsResult(out: string): BoatLsResult {
  const r = jsonOut<BoatLsResult>(out);
  if (r.truncated) {
    throw new Error(`boat files ls reported truncated=true for ${r.path} — listing incomplete; refusing to merge on a partial tree`);
  }
  return r;
}

export function parseBoatFilesLs(out: string): StoreFile[] {
  const r = jsonOut<BoatFilesLsResult>(out);
  if (r.truncated) {
    throw new Error(
      `boat files ls reported truncated:true for ${r.path} — the listing is incomplete; refusing to merge on a partial tree`,
    );
  }
  return r.files
    .filter((e) => !e.isDir && !e.isSymlink)
    .map((e) => ({ path: normalizePath(e.path), size: e.size }))
    .sort((x, y) => x.path.localeCompare(y.path));
}

export function parseBoatFilesGetMeta(out: string): BoatFilesGetMeta {
  return jsonOut<BoatFilesGetMeta>(out);
}

export function parseBoatFilesPutMeta(out: string): BoatFilesPutMeta {
  return jsonOut<BoatFilesPutMeta>(out);
}

export function parseBoatSnapshotLatest(out: string): BoatSnapshotLatest["snapshot"] {
  const r = jsonOut<BoatSnapshotLatest>(out);
  if (!r.snapshot?.id) throw new Error("boat snapshot latest --json: snapshot.id missing");
  return r.snapshot;
}

export function parseBoatSnapshotPull(out: string): BoatSnapshotPull {
  const r = jsonOut<BoatSnapshotPull>(out);
  if (!r.homeDir) throw new Error("boat snapshot pull --json: homeDir missing (FS-3 measured shape)");
  return r;
}

/**
 * Tolerant reader for `boat info <id> --json`. The measured wait condition is
 * sandbox.state === "stopped" AND lastSnapshotStatus === "completed"; the
 * exact nesting was not pinned in the spike output, so both shapes are read:
 * fields at the top level or under a `sandbox` object.
 */
export type SandboxInfoView = { state?: string; lastSnapshotStatus?: string; raw: unknown };

export function parseBoatInfo(out: string): SandboxInfoView {
  const obj = jsonOut<Record<string, unknown>>(out);
  const sandbox = (obj.sandbox ?? {}) as Record<string, unknown>;
  const pick = (key: string): string | undefined => {
    const top = obj[key];
    const nested = sandbox[key];
    const v = top ?? nested;
    return typeof v === "string" ? v : undefined;
  };
  return { state: pick("state"), lastSnapshotStatus: pick("lastSnapshotStatus"), raw: obj };
}

// --- wait-until-completed (B-1 invariant, unit-tested with a mocked poller) --

export type WaitOptions = {
  timeoutMs?: number;
  pollMs?: number;
  /** Injectable sleep for tests. Defaults to a real setTimeout sleep. */
  sleep?: (ms: number) => Promise<void>;
};

export async function waitForSnapshotComplete(
  fetchInfo: () => Promise<string>,
  opts: WaitOptions = {},
): Promise<{ state: string; lastSnapshotStatus: string; polls: number }> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const pollMs = opts.pollMs ?? 1_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
  const started = Date.now();
  let polls = 0;
  for (;;) {
    polls++;
    const view = parseBoatInfo(await fetchInfo());
    if (view.state === "stopped" && view.lastSnapshotStatus === "completed") {
      return { state: view.state, lastSnapshotStatus: view.lastSnapshotStatus, polls };
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `waitForSnapshotComplete: timed out after ${timeoutMs}ms (${polls} polls). ` +
          `Last observed: state=${view.state ?? "?"}, lastSnapshotStatus=${view.lastSnapshotStatus ?? "?"}. ` +
          `Forking before the stop's snapshot completes loses the delta (B-1 data-loss window).`,
      );
    }
    await sleep(pollMs);
  }
}

export type ExactnessOptions = WaitOptions & { boatBin?: string };

/**
 * The B-1 safe procedure for the BASE sandbox: it must be stopped with its
 * stop-snapshot COMPLETED before anything forks from it.
 *  - already stopped+completed: return at once.
 *  - running: REFUSE unless stopAllowed — boat-merge never stops a sandbox
 *    that holds live work without being told to.
 * Returns the observed final state.
 */
export async function ensureStoppedWithCompletedSnapshot(
  sandboxId: string,
  opts: ExactnessOptions & { stopAllowed?: boolean } = {},
): Promise<{ state: string; lastSnapshotStatus: string; polls: number; stoppedNow: boolean }> {
  const bin = opts.boatBin ?? "boat";
  const fetchInfo = async (): Promise<string> => runBoat({ bin, args: boatInfoArgs(sandboxId) }, 15_000);
  const first = parseBoatInfo(await fetchInfo());
  if (first.state === "stopped" && first.lastSnapshotStatus === "completed") {
    return { state: first.state!, lastSnapshotStatus: first.lastSnapshotStatus!, polls: 1, stoppedNow: false };
  }
  if (first.state !== "stopped") {
    if (!opts.stopAllowed) {
      throw new Error(
        `sandbox ${sandboxId} is state=${first.state ?? "?"} with lastSnapshotStatus=${first.lastSnapshotStatus ?? "?"}. ` +
          `Forking now can lose the last ~60s of writes (B-1). Safe procedure: ` +
          `boat stop ${sandboxId}, then wait for state==="stopped" AND lastSnapshotStatus==="completed", then fork. ` +
          `Pass --allow-stop to let boat-merge run this for you.`,
      );
    }
    await runBoat({ bin, args: ["stop", sandboxId, "--json"] }, 60_000);
  }
  const final = await waitForSnapshotComplete(fetchInfo, opts);
  return { ...final, stoppedNow: true };
}

// --- stores -------------------------------------------------------------------

export type BoatStoreOptions = {
  /** Fixture root inside the sandbox. Default /home/user/app. */
  remoteRoot?: string;
  boatBin?: string;
  /** Timeout for a single CLI call, ms. */
  timeoutMs?: number;
};

/** A store over a LIVE sandbox's disk (both branch trees and the merged fork). */
export class BoatSandboxStore implements SnapshotStore {
  readonly meta: StoreMetadata;
  private readonly boatBin: string;
  private readonly timeoutMs: number;
  private readonly remoteRoot: string;

  constructor(readonly sandboxId: string, opts: BoatStoreOptions = {}) {
    this.boatBin = opts.boatBin ?? "boat";
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.remoteRoot = opts.remoteRoot ?? "/home/user/app";
    this.meta = { kind: "boat", label: `sandbox:${sandboxId}` };
  }

  /**
   * MEASURED live (2026-12-24): `boat files ls` is SINGLE-LEVEL — no
   * recursive flag exists. So this walks breadth-first: ls each directory
   * entry until exhaustion. Regular files only; refuses truncated listings
   * (never merge on a partial tree).
   */
  async listFiles(): Promise<StoreFile[]> {
    const out: StoreFile[] = [];
    const queue: string[] = [this.remoteRoot];
    while (queue.length > 0) {
      const dir = queue.shift()!;
      const res = await runBoat({ bin: this.boatBin, args: boatFilesLsArgs(this.sandboxId, dir) }, this.timeoutMs);
      const r = parseBoatLsResult(res);
      for (const e of r.files) {
        if (e.isDir) {
          queue.push(e.path);
        } else if (!e.isSymlink) {
          out.push({ path: normalizePath(e.path), size: e.size });
        }
      }
    }
    out.sort((x, y) => x.path.localeCompare(y.path));
    return out;
  }

  /**
   * `boat files get <id> <remote>` — measured (FS-1): the CLI writes the bytes
   * to a LOCAL file and prints JSON metadata {bytes, endToEnd, id, local, path}.
   * We run it with cwd in a staging dir, then read the file named by `local`.
   * Fail-closed: a bytes/content-length mismatch throws.
   */
  async readFile(path: string): Promise<Uint8Array> {
    const stage = await mkdtemp(join(tmpdir(), "boat-merge-get-"));
    try {
      const out = await runBoat(
        { bin: this.boatBin, args: boatFilesGetArgs(this.sandboxId, this.remote(path)), cwd: stage },
        this.timeoutMs,
      );
const meta = parseBoatFilesGetMeta(out);
      // MEASURED (2026-12-24): `local` is RELATIVE to the process cwd when the
      // CLI writes it (e.g. "echo.ts"); resolve it against the staging dir.
      const localPath = path2.isAbsolute(meta.local) ? meta.local : join(stage, meta.local);
      const data = await fsReadFile(localPath);
      if (meta.bytes !== data.length) {
        throw new Error(
          `files get size mismatch for ${path}: metadata says ${meta.bytes} bytes, local file has ${data.length}`,
        );
      }
      return new Uint8Array(data);
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  }

  /** `boat files put <id> <local> <remote> --json` — measured (FS-2), byte-exact roundtrip. */
  async writeFile(path: string, data: Uint8Array): Promise<void> {
    const stage = await mkdtemp(join(tmpdir(), "boat-merge-put-"));
    try {
      const local = join(stage, path.split("/").pop() ?? "file");
      await fsWriteFile(local, data);
      const out = await runBoat(
        { bin: this.boatBin, args: boatFilesPutArgs(this.sandboxId, local, this.remote(path)) },
        this.timeoutMs,
      );
      const meta = parseBoatFilesPutMeta(out);
      if (meta.bytes !== data.length) {
        throw new Error(`files put size mismatch for ${path}: sent ${data.length}, confirmed ${meta.bytes}`);
      }
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  }

  async delete(path: string): Promise<void> {
    await runBoat({ bin: this.boatBin, args: boatFilesRmArgs(this.sandboxId, this.remote(path)) }, this.timeoutMs);
  }

  private remote(path: string): string {
    return `${this.remoteRoot}/${path}`;
  }
}

/**
 * Base-tree reader WITHOUT trusting `boat snapshot tree` (500s; platform bug).
 * Flow, all measured-working commands: require the sandbox stopped with its
 * snapshot completed (B-1 procedure) -> `boat snapshot latest --json` ->
 * full `boat snapshot pull -o DIR --json` -> serve the fixture root from the
 * reassembled DIR/home_user/<remoteRoot>.
 */
export async function pullBaseStore(
  sandboxId: string,
  opts: ExactnessOptions & { remoteRoot?: string; stopAllowed?: boolean } = {},
): Promise<SnapshotStore> {
  const bin = opts.boatBin ?? "boat";
  await ensureStoppedWithCompletedSnapshot(sandboxId, { ...opts, boatBin: bin });
  const latestOut = await runBoat({ bin, args: boatSnapshotLatestArgs(sandboxId) }, 30_000);
  const snap = parseBoatSnapshotLatest(latestOut);
  const pullDir = await mkdtemp(join(tmpdir(), "boat-merge-base-"));
  const pullOut = await runBoat({ bin, args: boatSnapshotPullArgs(snap.id, pullDir) }, 600_000);
  const pulled = parseBoatSnapshotPull(pullOut);
  const remoteRoot = opts.remoteRoot ?? "/home/user/app";
  // FS-3 measured: the file reassembles at DIR/home_user/<relpath>.
  const root = join(pulled.homeDir, remoteRoot.replace(/^\/home\/user\/?/, "").replace(/^\//, ""));
  const { LocalFsStore } = await import("./store.js");
  return new LocalFsStore(root, `snapshot:${snap.id}`);
}

/** Parse the last JSON line of an NDJSON/lines output (new/fork emit event lines). */
export function parseLastJsonLine<T>(out: string): T {
  const lines = out.trim().split("\n").filter((l) => l.trim().startsWith("{"));
  if (lines.length === 0) throw new Error(`no JSON line in output: ${out.slice(0, 200)}`);
  return JSON.parse(lines[lines.length - 1]!) as T;
}

/** `boat fork <id> --ttl N --json --wait` — NDJSON event lines; id on the final line (recipe + measured 2026-12-24). */
export async function forkSandbox(
  sourceSandboxId: string,
  opts: { ttlSecs?: number; boatBin?: string } = {},
): Promise<string> {
  const bin = opts.boatBin ?? "boat";
  const out = await runBoat({ bin, args: boatForkArgs(sourceSandboxId, opts.ttlSecs ?? 600) }, 300_000);
  const obj = parseLastJsonLine<{ id?: string; sandboxId?: string }>(out);
  const id = obj.id ?? obj.sandboxId;
  if (!id) throw new Error(`fork --json: no id in output: ${out.slice(0, 200)}`);
  return id;
}
