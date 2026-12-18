// BoatStore: SnapshotStore over the boat CLI.
//
// STATUS: WRITTEN, NOT EXECUTED. The Boat account is blocked
// (`subscription_required`); per the artifact's gate, NO command in this file
// may run until the live-spike phase (DESIGN.md). All local tests use
// LocalFsStore. The pure helpers at the bottom (arg building, output parsing)
// DO have unit tests, so the code is more than a sketch — but every CLI call
// here is unverified until the spike runs.
//
// Doc pages this file implements against (all read 2026-12-17 via
// https://r.jina.ai/https://docs.boat.dev/<page>):
//   /cli-reference                       — boat files ls|get|put|rm, exec, snapshot tree|pull
//   /snapshots                           — how snapshots work
//   /snapshots/resume-and-fork           — fork uses the NEWEST snapshot; a fork of a
//                                          RUNNING sandbox uses the last background
//                                          snapshot (taken each minute; writes from the
//                                          last ~1 min can be missing) -> exact-base rule
//   /snapshots/whats-saved               — what a snapshot includes/excludes
//   /snapshots/download-and-delete       — snapshot pull/download semantics
//   /integrated-agents/conversations     — events NDJSON shape, conversation survival
//
// Transfer decision (see DESIGN.md "file fidelity"):
//   Reading a BRANCH tree: exec commands in the fork sandbox via `boat exec`
//     and `boat files ls/get` (a running sandbox's live disk).
//   Reading the BASE: never the live disk of a running sandbox — take an
//     exact named snapshot (`boat snapshot <id> <name> --exact`) and read it
//     with `boat snapshot tree` / `boat snapshot pull --path`. This closes the
//     fork-fidelity gap documented on /snapshots/resume-and-fork.
//   Writing the merged result: into a FRESH FORK of the base
//     (`boat fork <baseSandboxId> --ttl 600 --json`), one `boat files put` per
//     file, `boat files rm` for deletions. The merged sandbox is a new id;
//     the source sandboxes are never touched.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { SnapshotStore, StoreFile, StoreMetadata } from "./types.js";

const execFileP = promisify(execFile);

export type BoatStoreOptions = {
  /** Fixture root inside the sandbox. Default /home/user/app. */
  remoteRoot?: string;
  /** Sandbox id (bx_...) when reading/writing a live sandbox. */
  sandboxId?: string;
  /** Snapshot id when reading an exact snapshot instead of a live sandbox. */
  snapshotId?: string;
  boatBin?: string;
  /** Timeout for a single CLI call, ms. */
  timeoutMs?: number;
};

export type BoatCommand = { bin: string; args: string[] };

/** Run a boat CLI command. GATED: every caller must go through assertLiveUnlocked(). */
async function runBoat(cmd: BoatCommand, timeoutMs: number): Promise<string> {
  const { stdout } = await execFileP(cmd.bin, cmd.args, { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

/**
 * The merge gate. `boat limits` (read-only) must report the account able to
 * start sandboxes. While the account is blocked this throws, which is the
 * whole point: no Boat code path spends anything until the subscription is
 * active. (Live on 2026-12-17 this returned blockedReason:
 * "subscription_required", canStart:false.)
 */
export async function assertLiveUnlocked(boatBin = "boat"): Promise<{ canStart: boolean; blockedReason: string | null }> {
  const out = await runBoat({ bin: boatBin, args: ["limits", "--json"] }, 15_000);
  const limits = JSON.parse(out) as { canStart?: boolean; startBlockedReason?: string | null; blockedReason?: string | null };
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

/** A store over a LIVE sandbox's disk (both branches and the merged fork). */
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
   * `boat files ls --json` — docs /cli-reference. Lists /home/user by default;
   * we list the sandbox work directory of the fixture root instead, so paths
   * come back relative like LocalFsStore's.
   */
  async listFiles(): Promise<StoreFile[]> {
    const cmd = boatFilesLsArgs(this.sandboxId, this.remoteRoot);
    const out = await runBoat({ bin: this.boatBin, args: cmd }, this.timeoutMs);
    return parseBoatFilesLs(out);
  }

  async readFile(path: string): Promise<Uint8Array> {
    // `boat files get` writes to stdout in --json mode as base64? NOT VERIFIED —
    // the docs describe `get` as "Download a file. Any size; a cut connection
    // resumes" without specifying stdout form. Live-spike item FS-1: confirm
    // `boat files get <path>` stdout is raw bytes (expected) and add --json
    // framing only if it is not. Until then this decodes stdout as bytes.
    const cmd = boatFilesGetArgs(this.sandboxId, this.remote(path));
    const out = await runBoat({ bin: this.boatBin, args: cmd }, this.timeoutMs);
    return new TextEncoder().encode(out);
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    // `boat files put` replaces the file on the sandbox at once and keeps its
    // permissions (docs /cli-reference). The exact argument form (local source
    // path -> sandbox dest, or stdin) is live-spike item FS-2; implemented for
    // `boat files put <sandboxId> <localSource> <sandboxDest>` via a staging
    // file, since execFile has no stdin plumbing here.
    const { mkdtemp, writeFile: fsWriteFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "boat-merge-put-"));
    const stage = join(dir, path.split("/").pop() ?? "file");
    await fsWriteFile(stage, data);
    const cmd = boatFilesPutArgs(this.sandboxId, stage, this.remote(path));
    await runBoat({ bin: this.boatBin, args: cmd }, this.timeoutMs);
  }

  async delete(path: string): Promise<void> {
    const cmd = boatFilesRmArgs(this.sandboxId, this.remote(path));
    await runBoat({ bin: this.boatBin, args: cmd }, this.timeoutMs);
  }

  private remote(path: string): string {
    return `${this.remoteRoot}/${path}`;
  }
}

/**
 * A store over an EXACT saved snapshot. This is how the base is read:
 * `boat snapshot <id> <name> --exact` (docs /cli-reference#boat-snapshot-id-name),
 * then `boat snapshot tree` for the listing and `boat snapshot pull --path`
 * per file (docs /cli-reference#boat-snapshot-latest|tree|pull; works while
 * the sandbox is stopped).
 */
export class BoatSnapshotStore implements SnapshotStore {
  readonly meta: StoreMetadata;
  private readonly boatBin: string;
  private readonly timeoutMs: number;
  private readonly remoteRoot: string;

  constructor(readonly snapshotId: string, opts: BoatStoreOptions = {}) {
    this.boatBin = opts.boatBin ?? "boat";
    this.timeoutMs = opts.timeoutMs ?? 300_000;
    this.remoteRoot = opts.remoteRoot ?? "/home/user/app";
    this.meta = { kind: "boat", label: `snapshot:${snapshotId}` };
  }

  async listFiles(): Promise<StoreFile[]> {
    const cmd = boatSnapshotTreeArgs(this.snapshotId);
    const out = await runBoat({ bin: this.boatBin, args: cmd }, this.timeoutMs);
    return parseSnapshotTree(out);
  }

  async readFile(path: string): Promise<Uint8Array> {
    // `boat snapshot pull <snapshotId> -o <tmpDir> --path <remote path>` then
    // read the reassembled file from tmpDir (docs /cli-reference). The tmpDir
    // and prefix mapping (home_user/) are the live-spike item FS-3: confirm
    // where `--path /home/user/app/...` lands under the output dir.
    const pullDir = "/tmp/boat-merge-pull";
    const cmd = boatSnapshotPullArgs(this.snapshotId, pullDir, `${this.remoteRoot}/${path}`);
    await runBoat({ bin: this.boatBin, args: cmd }, this.timeoutMs);
    const { readFile } = await import("node:fs/promises");
    // FS-3 assumption: pull reassembles under <outDir>/home_user/<abs path>.
    return readFile(`${pullDir}/home_user${this.remoteRoot}/${path}`);
  }

  async writeFile(): Promise<void> {
    throw new Error("BoatSnapshotStore is read-only; write into a fresh fork (BoatSandboxStore) instead");
  }
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested locally, no boat execution).
// ---------------------------------------------------------------------------

/** Build the argv for `boat files ls <id> <dir> --json`. */
export function boatFilesLsArgs(sandboxId: string, dir: string): string[] {
  return ["files", "ls", sandboxId, dir, "--json"];
}

export function boatFilesGetArgs(sandboxId: string, remotePath: string): string[] {
  return ["files", "get", sandboxId, remotePath];
}

export function boatFilesPutArgs(sandboxId: string, localSource: string, remotePath: string): string[] {
  return ["files", "put", sandboxId, localSource, remotePath];
}

export function boatFilesRmArgs(sandboxId: string, remotePath: string): string[] {
  return ["files", "rm", sandboxId, remotePath];
}

export function boatSnapshotTreeArgs(snapshotId: string): string[] {
  return ["snapshot", "tree", snapshotId, "--json"];
}

export function boatSnapshotPullArgs(snapshotId: string, outDir: string, remotePath: string): string[] {
  return ["snapshot", "pull", snapshotId, "-o", outDir, "--path", remotePath];
}

export function boatExecArgs(sandboxId: string, cwd: string, command: string, timeoutSecs: number): string[] {
  return ["exec", sandboxId, "--cwd", cwd, "--timeout", String(timeoutSecs), "bash", "-lc", command];
}

export function boatForkArgs(sourceSandboxId: string, ttlSecs: number): string[] {
  // docs /cli-reference#boat-fork-id and /snapshots/resume-and-fork
  return ["fork", sourceSandboxId, "--ttl", String(ttlSecs), "--json", "--wait"];
}

/**
 * Parse `boat snapshot tree` output. NOT VERIFIED against live output: the
 * docs say only "files and sizes". Accepts (a) a JSON array or {files:[...]}
 * of {path,size} objects, or (b) whitespace-separated "size path" / "path size"
 * lines. Live-spike item FS-4: capture real output, pin the parser.
 */
export function parseSnapshotTree(out: string): StoreFile[] {
  const trimmed = out.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : ((parsed as { files?: unknown[] }).files ?? []);
    return (arr as { path?: unknown; size?: unknown }[])
      .filter((e) => typeof e.path === "string")
      .map((e) => ({ path: normalizePath(e.path as string), size: typeof e.size === "number" ? e.size : 0 }))
      .sort((x, y) => x.path.localeCompare(y.path));
  }
  const files: StoreFile[] = [];
  for (const line of trimmed.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const parts = t.split(/\s+/);
    const asSize = Number(parts[0]);
    if (parts.length >= 2 && Number.isFinite(asSize)) {
      files.push({ path: normalizePath(parts.slice(1).join(" ")), size: asSize });
    } else if (parts.length >= 2 && Number.isFinite(Number(parts[parts.length - 1]))) {
      const size = Number(parts[parts.length - 1]);
      files.push({ path: normalizePath(parts.slice(0, -1).join(" ")), size });
    } else {
      files.push({ path: normalizePath(t), size: 0 });
    }
  }
  return files.sort((x, y) => x.path.localeCompare(y.path));
}

/**
 * Parse `boat files ls --json` output. NOT VERIFIED live (item FS-5): expected
 * shape is a JSON array of entries with a path/name field. Falls back to the
 * same line parsing as the tree output.
 */
export function parseBoatFilesLs(out: string): StoreFile[] {
  const trimmed = out.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    const arr = Array.isArray(parsed)
      ? parsed
      : ((parsed as { files?: unknown[]; entries?: unknown[] }).files ??
        (parsed as { entries?: unknown[] }).entries ??
        []);
    return (arr as Record<string, unknown>[])
      .filter((e) => typeof e === "object" && e !== null)
      .map((e) => {
        const p = (e.path ?? e.name ?? e.file) as unknown;
        const size = (e.size ?? e.bytes) as unknown;
        return { path: normalizePath(String(p)), size: typeof size === "number" ? size : 0 };
      })
      .filter((e) => e.path !== "" && e.path !== ".")
      .sort((x, y) => x.path.localeCompare(y.path));
  }
  return parseSnapshotTree(trimmed);
}

function normalizePath(p: string): string {
  let out = p.replace(/^\/+/, "").replace(/\/+$/, "");
  // Snapshot pull reassembles under home_user/; sandbox listings may carry
  // /home/user/... or the work-dir prefix. Strip the known prefixes in order.
  if (out.startsWith("home_user/")) out = out.slice("home_user/".length);
  else if (out.startsWith("home/user/")) out = out.slice("home/user/".length);
  else if (out.startsWith("user/")) out = out.slice("user/".length);
  if (out.startsWith("app/")) out = out.slice("app/".length);
  return out;
}
