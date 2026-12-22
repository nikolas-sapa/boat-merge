// Measured argv builders for the boat CLI (surface verified via --help,
// wire formats measured 2026-12-22). Kept pure so the tests can pin them
// without any boat execution.

export function boatForkArgs(sourceSandboxId: string, ttlSecs: number): string[] {
  // docs /cli-reference#boat-fork-id and /snapshots/resume-and-fork; the
  // parallel-agents recipe reads `.id` off the --json output.
  return ["fork", sourceSandboxId, "--ttl", String(ttlSecs), "--json", "--wait"];
}

export function boatSnapshotLatestArgs(sandboxId: string): string[] {
  return ["snapshot", "latest", sandboxId, "--json"];
}

/** NOTE: `boat snapshot tree` is REMOVED from the happy path — it 500s (platform bug, measured 2026-12-22). */
export function boatSnapshotPullArgs(snapshotId: string, outDir: string, remotePath?: string): string[] {
  const args = ["snapshot", "pull", snapshotId, "-o", outDir];
  if (remotePath) args.push("--path", remotePath);
  return args;
}

export function boatFilesLsArgs(sandboxId: string, dir: string): string[] {
  return ["files", "ls", sandboxId, dir, "--json"];
}

export function boatFilesGetArgs(sandboxId: string, remotePath: string): string[] {
  return ["files", "get", sandboxId, remotePath];
}

export function boatFilesPutArgs(sandboxId: string, localSource: string, remotePath: string): string[] {
  return ["files", "put", sandboxId, localSource, remotePath, "--json"];
}

export function boatFilesRmArgs(sandboxId: string, remotePath: string): string[] {
  return ["files", "rm", sandboxId, remotePath];
}

export function boatExecArgs(sandboxId: string, cwd: string, command: string, timeoutSecs: number): string[] {
  return ["exec", sandboxId, "--cwd", cwd, "--timeout", String(timeoutSecs), "--json", "bash", "-lc", command];
}

export function boatStopArgs(sandboxId: string): string[] {
  return ["stop", sandboxId, "--json"];
}

export function boatInfoArgs(sandboxId: string): string[] {
  return ["info", sandboxId, "--json"];
}
