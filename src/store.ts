// SnapshotStore interface + LocalFsStore.
//
// The interface is deliberately tiny (listFiles / readFile / writeFile /
// optional delete) so it maps 1:1 onto what the boat CLI can do over a
// sandbox or a snapshot:
//   listFiles  -> `boat files ls --json` (docs: /cli-reference#files)
//                 or `boat snapshot tree <snapshotId>` (docs: /cli-reference,
//                 "files and sizes", works while the sandbox is stopped)
//   readFile   -> `boat files get <path>` (docs: /cli-reference)
//                 or `boat snapshot pull <snapshotId> -o DIR --path <path>`
//                 (docs: /cli-reference#boat-snapshot-latest|tree|pull)
//   writeFile  -> `boat files put <path>` (docs: /cli-reference; "replaces
//                 the file on the sandbox at once, keeps its permissions")
//   delete     -> `boat files rm <path> [-r]` (docs: /cli-reference)
// See boat-store.ts for the (written, never executed here) implementation.

import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import type { SnapshotStore, StoreFile, StoreMetadata } from "./types.js";

export class LocalFsStore implements SnapshotStore {
  readonly meta: StoreMetadata;

  constructor(readonly root: string, label?: string) {
    this.meta = { kind: "local", label: label ?? root };
  }

  /** Recursive walk, `/`-separated relative paths. Empty directories are invisible: a store is a set of files. */
  async listFiles(): Promise<StoreFile[]> {
    const out: StoreFile[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return; // missing root: empty store
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          const st = await stat(full);
          out.push({ path: relative(this.root, full).split(sep).join("/"), size: st.size });
        }
      }
    };
    await walk(this.root);
    out.sort((x, y) => x.path.localeCompare(y.path));
    return out;
  }

  async readFile(path: string): Promise<Uint8Array> {
    return readFile(this.resolve(path));
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    const full = this.resolve(path);
    await mkdir(full.slice(0, full.lastIndexOf(sep)) || this.root, { recursive: true });
    await writeFile(full, data);
  }

  async delete(path: string): Promise<void> {
    await rm(this.resolve(path), { force: true, recursive: false });
  }

  private resolve(path: string): string {
    if (path.includes("..") || path.startsWith("/") || path.includes("\\")) {
      throw new Error(`unsafe path rejected by LocalFsStore: ${path}`);
    }
    return join(this.root, path);
  }
}
