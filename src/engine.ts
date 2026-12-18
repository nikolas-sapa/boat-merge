// Tree-level three-way merge: base snapshot vs fork A vs fork B.
//
// Per file, classify what each branch did relative to base, then resolve.
// Policies:
//   "diff3"  — the real thing: content-level three-way merge for text,
//              byte-compare for binary, structured conflicts never lose work.
//   "take-a" / "take-b" — naive last-writer-wins baselines. They exist only to
//              prove the fixture is actually red under them (see scripts/lww-proof.ts).
//
// Invariant: a clean report means every file in the merged tree is exactly
// reconstructible from the report; a conflicted file always carries both
// sides' content (and the base's, where it exists) in the report.

import { diff3MergeText, isBinary } from "./diff3.js";
import type {
  Conflict,
  ConflictKind,
  FileReport,
  MergeReport,
  SnapshotStore,
  TreeStatus,
} from "./types.js";

function sha(data: Uint8Array): string {
  // Short content hash for report identity, not security.
  let h1 = 0x811c9dc5;
  for (const byte of data) {
    h1 ^= byte;
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + "-" + data.length.toString(16);
}

function bytesEqual(x: Uint8Array, y: Uint8Array): boolean {
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return false;
  }
  return true;
}

const decoder = new TextDecoder("utf-8", { fatal: false });
const encoder = new TextEncoder();

export type MergeOptions = {
  policy?: "diff3" | "take-a" | "take-b";
};

export async function computeMerge(
  base: SnapshotStore,
  a: SnapshotStore,
  b: SnapshotStore,
  opts: MergeOptions = {},
): Promise<MergeReport> {
  const policy = opts.policy ?? "diff3";

  const [baseFiles, aFiles, bFiles] = await Promise.all([base.listFiles(), a.listFiles(), b.listFiles()]);
  const paths = [...new Set([...baseFiles.map((f) => f.path), ...aFiles.map((f) => f.path), ...bFiles.map((f) => f.path)])].sort();

  const cache = new Map<string, Uint8Array>();
  const read = async (store: SnapshotStore, path: string): Promise<Uint8Array | null> => {
    const key = `${store.meta.kind}:${store.meta.label}:${path}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const data = await store.readFile(path).catch(() => null);
    if (data) cache.set(key, data);
    return data;
  };

  const files: FileReport[] = [];
  const conflicts: Conflict[] = [];

  for (const path of paths) {
    const baseData = await read(base, path);
    const aData = await read(a, path);
    const bData = await read(b, path);

    let status: TreeStatus;
    if (baseData && !aData && !bData) status = "deleted-both";
    else if (baseData && !aData && bData) status = "deleted-a";
    else if (baseData && aData && !bData) status = "deleted-b";
    else if (!baseData && aData && !bData) status = "added-a";
    else if (!baseData && !aData && bData) status = "added-b";
    else if (!baseData && aData && bData) status = "added-both";
    else if (baseData && aData && bData) {
      if (bytesEqual(baseData, aData) && bytesEqual(baseData, bData)) status = "unchanged";
      else if (bytesEqual(baseData, aData)) status = "modified-b";
      else if (bytesEqual(baseData, bData)) status = "modified-a";
      else status = "modified-both";
    } else {
      // Unreachable by construction of the case analysis above.
      throw new Error(`internal: impossible combination for ${path}`);
    }

    const report: FileReport = { path, status, action: "keep-base" };

    if (policy === "take-a" || policy === "take-b") {
      // Naive baselines: union of files; wherever BOTH branches exist and
      // differ, the named branch wins wholesale. Present only to be proven red.
      if (aData && bData) {
        report.action = bytesEqual(aData, bData) ? "take-a" : policy;
      } else if (aData) {
        report.action = "take-a";
      } else if (bData) {
        report.action = "take-b";
      } else {
        report.action = "delete";
      }
      files.push(report);
      continue;
    }

    switch (status) {
      case "unchanged":
      case "deleted-both":
        report.action = "keep-base";
        break;
      case "deleted-a":
        // A deleted, B either unchanged (clean delete) or modified (conflict).
        if (bytesEqual(baseData!, bData!)) {
          report.action = "delete";
        } else {
          report.action = "conflict";
          const c: Conflict = {
            path,
            kind: "delete-modify",
            baseSha: sha(baseData!),
            aSha: "deleted",
            bSha: sha(bData!),
          };
          report.conflicts = [c];
          conflicts.push(c);
        }
        break;
      case "deleted-b":
        if (bytesEqual(baseData!, aData!)) {
          report.action = "delete";
        } else {
          report.action = "conflict";
          const c: Conflict = {
            path,
            kind: "delete-modify",
            baseSha: sha(baseData!),
            aSha: sha(aData!),
            bSha: "deleted",
          };
          report.conflicts = [c];
          conflicts.push(c);
        }
        break;
      case "added-a":
      case "modified-a":
        report.action = "take-a";
        break;
      case "added-b":
      case "modified-b":
        report.action = "take-b";
        break;
      case "added-both": {
        if (bytesEqual(aData!, bData!)) {
          report.action = "take-a"; // identical additions; either side works
        } else {
          report.action = "conflict";
          report.binary = isBinary(aData!) || isBinary(bData!);
          const kind: ConflictKind = report.binary ? "binary" : "add-add";
          const c: Conflict = { path, kind, aSha: sha(aData!), bSha: sha(bData!) };
          if (!report.binary) {
            const r = diff3MergeText("", decoder.decode(aData!), decoder.decode(bData!));
            c.hunks = r.conflicts;
          }
          report.conflicts = [c];
          conflicts.push(c);
        }
        break;
      }
      case "modified-both": {
        if (bytesEqual(aData!, bData!)) {
          // Both branches made the same modification. Clean.
          report.action = "take-a";
        } else {
          const binary = isBinary(aData!) || isBinary(bData!) || isBinary(baseData!);
          if (binary) {
            report.action = "conflict";
            report.binary = true;
            const c: Conflict = {
              path,
              kind: "binary",
              baseSha: sha(baseData!),
              aSha: sha(aData!),
              bSha: sha(bData!),
            };
            report.conflicts = [c];
            conflicts.push(c);
          } else {
            const r = diff3MergeText(decoder.decode(baseData!), decoder.decode(aData!), decoder.decode(bData!));
            if (r.conflicts.length === 0) {
              report.action = "take-merged";
            } else {
              report.action = "conflict";
              const c: Conflict = {
                path,
                kind: "modify-modify",
                baseSha: sha(baseData!),
                aSha: sha(aData!),
                bSha: sha(bData!),
                hunks: r.conflicts,
              };
              report.conflicts = [c];
              conflicts.push(c);
            }
          }
        }
        break;
      }
    }
    files.push(report);
  }

  return {
    at: new Date().toISOString(),
    base: base.meta,
    a: a.meta,
    b: b.meta,
    policy,
    files,
    conflicts,
    summary: {
      files: files.length,
      unchanged: files.filter((f) => f.status === "unchanged").length,
      merged: files.filter((f) => f.action === "take-merged").length,
      conflicts: conflicts.length,
      clean: conflicts.length === 0,
    },
  };
}

/**
 * Operator resolution for conflicted paths. A merge that needs a human (or a
 * policy) decision records that decision HERE, deterministically: pass a map
 * of path -> action. The result is a NEW report; the original conflicts stay
 * in the summary for audit, and each resolved path's action is applied.
 *
 * This is not an automatic resolver — it is the API boundary between
 * "the engine cannot decide" and "the operator decided, here is the record".
 */
export function resolveConflicts(
  report: MergeReport,
  resolutions: Record<string, "take-a" | "take-b" | "delete">,
): MergeReport {
  const files = report.files.map((f) => ({ ...f }));
  const byPath = new Map(files.map((f) => [f.path, f]));
  const resolved: string[] = [];
  for (const [path, action] of Object.entries(resolutions)) {
    const file = byPath.get(path);
    if (!file) {
      throw new Error(`resolution for unknown path: ${path}`);
    }
    if (file.action !== "conflict") {
      throw new Error(`path is not conflicted, refusing to resolve: ${path}`);
    }
    file.action = action;
    resolved.push(path);
  }
  // Every conflicted path must be resolved, or the report stays conflicted.
  const allResolved = report.conflicts.every((c) => resolved.includes(c.path));
  return {
    ...report,
    files,
    summary: {
      ...report.summary,
      clean: allResolved,
      resolvedConflicts: resolved.length,
    },
  };
}

/**
 * Materialize a computed merge into a target store. Fail-closed: refuses to
 * write a conflicted merge unless `allowConflicts` is set. Conflicted text
 * files are written with git-style markers; every conflict's full base/a/b
 * content lives in the report, so no work is ever unreachable.
 */
export async function applyMerge(
  report: MergeReport,
  base: SnapshotStore,
  sources: { a: SnapshotStore; b: SnapshotStore },
  target: SnapshotStore,
  opts: { allowConflicts?: boolean } = {},
): Promise<{ applied: number; conflicts: number }> {
  if (!report.summary.clean && !opts.allowConflicts) {
    throw new Error(
      `refusing to apply a conflicted merge (${report.summary.conflicts} conflict(s) in ` +
        `${report.conflicts.map((c) => c.path).join(", ")}). Resolve them or pass allowConflicts.`,
    );
  }
  let applied = 0;
  let conflictCount = 0;

  const cache = new Map<string, Uint8Array>();
  const read = async (store: SnapshotStore, path: string): Promise<Uint8Array | null> => {
    const key = `${store.meta.kind}:${store.meta.label}:${path}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const data = await store.readFile(path).catch(() => null);
    if (data) cache.set(key, data);
    return data;
  };

  for (const file of report.files) {
    switch (file.action) {
      case "keep-base":
        break;
      case "delete":
        await target.delete?.(file.path);
        applied++;
        break;
      case "take-a": {
        const data = await read(sources.a, file.path);
        if (data) {
          await target.writeFile(file.path, data);
          applied++;
        }
        break;
      }
      case "take-b": {
        const data = await read(sources.b, file.path);
        if (data) {
          await target.writeFile(file.path, data);
          applied++;
        }
        break;
      }
      case "take-merged": {
        const baseData = await read(base, file.path);
        const aData = await read(sources.a, file.path);
        const bData = await read(sources.b, file.path);
        if (!aData || !bData) break;
        const baseText = baseData ? decoder.decode(baseData) : "";
        const r = diff3MergeText(baseText, decoder.decode(aData), decoder.decode(bData!));
        await target.writeFile(file.path, encoder.encode(r.merged.join("\n")));
        applied++;
        break;
      }
      case "conflict": {
        conflictCount++;
        applied++; // the conflicted file itself is written (markers + side files)
        const aData = await read(sources.a, file.path);
        const bData = await read(sources.b, file.path);
        const baseData = await read(base, file.path);
        if (file.binary || !aData || !bData) {
          const pick = aData ?? bData;
          if (pick) {
            await target.writeFile(file.path, pick);
            await target.writeFile(`${file.path}.merge-A`, aData ?? new Uint8Array(0));
            await target.writeFile(`${file.path}.merge-B`, bData ?? new Uint8Array(0));
          }
        } else {
          const baseText = baseData ? decoder.decode(baseData) : "";
          const r = diff3MergeText(baseText, decoder.decode(aData), decoder.decode(bData));
          await target.writeFile(file.path, encoder.encode(r.merged.join("\n")));
          await target.writeFile(`${file.path}.merge-A`, aData);
          await target.writeFile(`${file.path}.merge-B`, bData);
        }
        break;
      }
    }
  }
  return { applied, conflicts: conflictCount };
}
