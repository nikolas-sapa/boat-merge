// Shared test helpers. Not a test file (no *.test.ts name).

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalFsStore } from "../src/store.js";
import type { SnapshotStore, StoreFile, StoreMetadata } from "../src/types.js";

/** In-memory store for engine unit tests. */
export class MemoryStore implements SnapshotStore {
  readonly meta: StoreMetadata;
  readonly files = new Map<string, Uint8Array>();

  constructor(label: string) {
    this.meta = { kind: "local", label };
  }

  async listFiles(): Promise<StoreFile[]> {
    return [...this.files.entries()]
      .map(([path, data]) => ({ path, size: data.length }))
      .sort((x, y) => x.path.localeCompare(y.path));
  }

  async readFile(path: string): Promise<Uint8Array> {
    const data = this.files.get(path);
    if (!data) throw new Error(`ENOENT: ${path}`);
    return data;
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    this.files.set(path, data);
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }

  set(path: string, content: string | Uint8Array): this {
    this.files.set(path, typeof content === "string" ? new TextEncoder().encode(content) : content);
    return this;
  }

  get(path: string): string | undefined {
    const data = this.files.get(path);
    return data === undefined ? undefined : new TextDecoder().decode(data);
  }
}

export async function tempStore(label: string): Promise<LocalFsStore> {
  const dir = await mkdtemp(join(tmpdir(), `boat-merge-${label}-`));
  return new LocalFsStore(dir, label);
}

export async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(full.slice(0, full.lastIndexOf("/")) || root, { recursive: true });
    await writeFile(full, content);
  }
}

/** The real, live-captured blocked limits JSON (boat limits, 2026-12-17) — trimmed to the fields the gate reads. */
export const BLOCKED_LIMITS_JSON = JSON.stringify({
  canStart: false,
  blockedReason: "subscription_required",
  startBlockedReason: "subscription_required",
  accessTier: "trial",
  activeSandboxes: 0,
});

export const OPEN_LIMITS_JSON = JSON.stringify({ canStart: true, blockedReason: null, startBlockedReason: null });

/** Write a fake `boat` executable that prints the given stdout for any invocation. */
export async function fakeBoat(stdout: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "fakeboat-"));
  const bin = join(dir, "boat");
  await writeFile(bin, `#!/bin/sh\ncat <<'EOF'\n${stdout}\nEOF\n`, { mode: 0o755 });
  return bin;
}
