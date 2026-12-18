// Shared types for boat-merge.
// No runtime dependencies. Everything here is plain data.

/** A file as a snapshot store reports it. `path` is relative, `/`-separated, no leading slash. */
export type StoreFile = {
  path: string;
  /** Total size in bytes. */
  size: number;
};

export type StoreKind = "local" | "boat";

export type StoreMetadata = {
  kind: StoreKind;
  /** What this store represents: a local fixture tree, a live sandbox, a snapshot id, ... */
  label: string;
};

/**
 * The only surface the merge engine needs. Two implementations:
 * LocalFsStore (directory trees, what all local tests use) and BoatStore
 * (the boat CLI, written but NOT executed while the account is blocked).
 */
export interface SnapshotStore {
  readonly meta: StoreMetadata;
  listFiles(): Promise<StoreFile[]>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  /** Optional: only needed for applying clean deletions. LocalFsStore and BoatStore implement it. */
  delete?(path: string): Promise<void>;
}

/** What changed to one file between base and a branch, at tree level. */
export type TreeStatus =
  | "unchanged"
  | "added-a"
  | "added-b"
  | "added-both"
  | "modified-a"
  | "modified-b"
  | "modified-both"
  | "deleted-a"
  | "deleted-b"
  | "deleted-both";

/** How the engine resolved a file. `conflict` never loses content: both sides are kept in the report. */
export type FileAction =
  | "keep-base" // unchanged, or both branches deleted it
  | "take-a"
  | "take-b"
  | "take-merged" // diff3 merged text, no conflicts inside
  | "delete" // clean delete
  | "conflict"; // written with conflict markers + both sides preserved in the report

export type ConflictKind =
  | "modify-modify" // overlapping text edits, diff3 could not reconcile
  | "add-add" // both branches added the same path with different content
  | "delete-modify" // one branch deleted, the other modified
  | "binary"; // binary file differs between branches (never line-merged)

export type Conflict = {
  path: string;
  kind: ConflictKind;
  /** Base content, if the file existed at base. Omitted for add/add. */
  baseSha?: string;
  aSha: string;
  bSha: string;
  /** For text conflicts: the unstable region, 0-based line numbers into each version. */
  hunks?: TextConflictHunk[];
};

export type TextConflictHunk = {
  baseStart: number; // line index into base (absent from base for add/add: -1)
  baseEnd: number;
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
  baseLines: string[];
  aLines: string[];
  bLines: string[];
};

export type FileReport = {
  path: string;
  status: TreeStatus;
  action: FileAction;
  /** True when the file is treated as binary (NUL-byte sniff) — never line-merged. */
  binary?: boolean;
  conflicts?: Conflict[];
};

export type MergeReport = {
  /** ISO timestamp when the merge was computed. */
  at: string;
  base: StoreMetadata;
  a: StoreMetadata;
  b: StoreMetadata;
  policy: "diff3" | "take-a" | "take-b";
  files: FileReport[];
  conflicts: Conflict[];
  /** Operator decisions applied via resolveConflicts (audit trail, not automation). */
  resolutions?: Array<{ path: string; resolution: "take-a" | "take-b" | "delete" }>;
  summary: {
    files: number;
    unchanged: number;
    merged: number;
    conflicts: number;
    /** True when every conflict is resolved (by the engine OR by a recorded resolution). */
    clean: boolean;
    /** Number of conflicts closed by a recorded operator resolution. */
    resolvedConflicts?: number;
  };
};

export type Verdict = "pass" | "fail" | "rejected";

export type VerificationResult = {
  verdict: Verdict;
  /** Machine-readable reason: "tests-failed", "conflicts-present", "command-not-found", ... */
  reason: string;
  command: string;
  exitCode: number | null;
  /** Last lines of combined output, for the report. Never the whole log. */
  outputTail: string;
  durationMs: number;
  /** Which sandbox/dir the command ran in. */
  target: string;
};
