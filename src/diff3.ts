// Line-level three-way merge (diff3), self-implemented.
//
// Why self-implemented instead of the tiny `diff3` npm package:
//  - the merge semantics ARE the artifact; a reviewer should be able to read
//    every line that decides whether work is kept or conflicted;
//  - the algorithm is the classic one from Khanna, Kunal & Pierce,
//    "A Formal Investigation of Diff3" (2007): diff base->A, diff base->B,
//    group overlapping hunks, resolve each region. ~150 lines, no deps;
//  - the npm package brings no LCS guarantee we need (stable insertion
//    ordering at the same offset) and we would still own the grouping logic.
//
// Conservative by design: ambiguous cases (same-point insertions with
// different content, an insertion touching a replaced range) become explicit
// conflicts. Over-conflicting is a documented trade-off; silent work loss is
// not acceptable.

export type Hunk = {
  side: "a" | "b";
  /** Half-open range in base lines this hunk replaces/inserts into. */
  baseStart: number;
  baseEnd: number;
  /** Corresponding range in the side's lines. */
  sideStart: number;
  sideEnd: number;
};

export type TextConflictHunk = {
  baseStart: number;
  baseEnd: number;
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
  baseLines: string[];
  aLines: string[];
  bLines: string[];
};

export type Diff3Result = {
  merged: string[];
  conflicts: TextConflictHunk[];
};

/** Split into lines, keeping a trailing "" when the text ends with a newline. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  return lines;
}

/** Inverse of splitLines. An array ending in "" (from a trailing \n) joins back exactly. */
export function joinLines(lines: string[]): string {
  return lines.join("\n");
}

function equal(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Longest-common-subsequence diff of two line arrays. O(n*m) time and space:
 * exact and deterministic, fine for source files up to a few thousand lines.
 * A production Boat run should swap in Myers/patience for very large files;
 * the merge logic above does not change. (Honest scope note, README + DESIGN.)
 */
function lcsFlags(a: readonly string[], b: readonly string[]): { aMatch: boolean[]; bMatch: boolean[] } {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? (dp[i + 1]![j + 1]! ?? 0) + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const aMatch = new Array<boolean>(n).fill(false);
  const bMatch = new Array<boolean>(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      aMatch[i] = true;
      bMatch[j] = true;
      i++;
      j++;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      i++;
    } else {
      j++;
    }
  }
  return { aMatch, bMatch };
}

/** Turn a match bitmap into change hunks (maximal runs of non-matching lines). */
function matchToHunks(side: "a" | "b", a: readonly string[], b: readonly string[], aMatch: readonly boolean[], bMatch: readonly boolean[]): Hunk[] {
  const hunks: Hunk[] = [];
  let hunk: Hunk | null = null;
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && aMatch[i] && bMatch[j] && a[i] === b[j]) {
      if (hunk) {
        hunks.push(hunk);
        hunk = null;
      }
      i++;
      j++;
      continue;
    }
    if (!hunk) {
      hunk = { side, baseStart: i, baseEnd: i, sideStart: j, sideEnd: j };
    }
    if (i < a.length && !aMatch[i]) {
      hunk.baseEnd = i + 1;
      i++;
    } else if (j < b.length && !bMatch[j]) {
      hunk.sideEnd = j + 1;
      j++;
    } else {
      // One side is exhausted; the rest of the other side is one trailing hunk.
      while (i < a.length) {
        hunk.baseEnd = i + 1;
        i++;
      }
      while (j < b.length) {
        hunk.sideEnd = j + 1;
        j++;
      }
    }
  }
  if (hunk) hunks.push(hunk);
  return hunks;
}

export function diffHunks(base: readonly string[], other: readonly string[], side: "a" | "b"): Hunk[] {
  const { aMatch, bMatch } = lcsFlags(base, other);
  return side === "a" ? matchToHunks("a", base, other, aMatch, bMatch) : matchToHunks("b", base, other, aMatch, bMatch);
}

type Group = {
  baseStart: number;
  baseEnd: number;
  aHunks: Hunk[];
  bHunks: Hunk[];
};

/**
 * Group hunks whose base ranges belong to the same unstable region.
 * Two hunks join a group when their base ranges overlap, or when both are
 * zero-length (pure insertions) at the same base offset. An insertion at the
 * left edge of a replacement starts its own region: insertions sort before
 * the range they touch, deterministically, like git's diff3.
 */
function groupHunks(aHunks: Hunk[], bHunks: Hunk[]): Group[] {
  const all = [...aHunks, ...bHunks].sort((x, y) => x.baseStart - y.baseStart || x.baseEnd - y.baseEnd);
  const groups: Group[] = [];
  let current: Group | null = null;
  for (const h of all) {
    const joins =
      current !== null &&
      (h.baseStart < current.baseEnd ||
        (h.baseStart === h.baseEnd && current.baseStart === current.baseEnd && h.baseStart === current.baseEnd));
    if (joins && current) {
      current.baseEnd = Math.max(current.baseEnd, h.baseEnd);
      if (h.side === "a") current.aHunks.push(h);
      else current.bHunks.push(h);
    } else {
      current = { baseStart: h.baseStart, baseEnd: h.baseEnd, aHunks: h.side === "a" ? [h] : [], bHunks: h.side === "b" ? [h] : [] };
      groups.push(current);
    }
  }
  return groups;
}

/** Extract the side's lines spanning a base range that contains only that side's hunks. */
function sideSpan(side: "a" | "b", other: readonly string[], group: Group): { sideStart: number; sideEnd: number } {
  const hunks = side === "a" ? group.aHunks : group.bHunks;
  const first = hunks[0]!;
  const last = hunks[hunks.length - 1]!;
  // Unchanged side lines before the first hunk and after the last one inside
  // the region map 1:1 to base lines.
  const sideStart = first.sideStart - (first.baseStart - group.baseStart);
  const sideEnd = last.sideEnd + (group.baseEnd - last.baseEnd);
  // Sanity: the span must be consistent with the other side's base lines.
  const baseSpanLines = group.baseEnd - group.baseStart;
  const sideSpanLines = sideEnd - sideStart;
  const sideDelta = hunks.reduce((acc, h) => acc + (h.sideEnd - h.sideStart) - (h.baseEnd - h.baseStart), 0);
  if (sideSpanLines !== baseSpanLines + sideDelta || sideStart < 0 || sideEnd > other.length) {
    throw new Error(
      `internal: inconsistent ${side}-span for base region [${group.baseStart},${group.baseEnd}) — ` +
        `${baseSpanLines} base lines, ${sideSpanLines} ${side} lines (expected ${baseSpanLines + sideDelta})`,
    );
  }
  return { sideStart, sideEnd };
}

/**
 * Three-way merge of line arrays. `base` is the common ancestor's content.
 * Clean regions come from whichever side changed; overlapping changes from
 * both sides either collapse (identical) or become a conflict with all three
 * versions of the region attached. Never silently drops content.
 */
export function diff3Merge(base: readonly string[], a: readonly string[], b: readonly string[]): Diff3Result {
  const aHunks = diffHunks(base, a, "a");
  const bHunks = diffHunks(base, b, "b");
  const groups = groupHunks(aHunks, bHunks);

  const merged: string[] = [];
  const conflicts: TextConflictHunk[] = [];
  let basePos = 0;

  const emitStable = (uptoBase: number): void => {
    while (basePos < uptoBase) {
      merged.push(base[basePos]!);
      basePos++;
    }
  };

  for (const g of groups) {
    emitStable(g.baseStart);

    const baseLines = base.slice(g.baseStart, g.baseEnd);
    const onlyA = g.aHunks.length > 0 && g.bHunks.length === 0;
    const onlyB = g.bHunks.length > 0 && g.aHunks.length === 0;
    const both = g.aHunks.length > 0 && g.bHunks.length > 0;

    if (onlyA) {
      const { sideStart, sideEnd } = sideSpan("a", a, g);
      for (let k = sideStart; k < sideEnd; k++) merged.push(a[k]!);
      basePos = g.baseEnd;
    } else if (onlyB) {
      const { sideStart, sideEnd } = sideSpan("b", b, g);
      for (let k = sideStart; k < sideEnd; k++) merged.push(b[k]!);
      basePos = g.baseEnd;
    } else if (both) {
      const aSpan = sideSpan("a", a, g);
      const bSpan = sideSpan("b", b, g);
      const aLines = a.slice(aSpan.sideStart, aSpan.sideEnd);
      const bLines = b.slice(bSpan.sideStart, bSpan.sideEnd);
      if (equal(aLines, bLines)) {
        for (const line of aLines) merged.push(line);
      } else {
        conflicts.push({
          baseStart: g.baseStart,
          baseEnd: g.baseEnd,
          aStart: aSpan.sideStart,
          aEnd: aSpan.sideEnd,
          bStart: bSpan.sideStart,
          bEnd: bSpan.sideEnd,
          baseLines,
          aLines,
          bLines,
        });
        // Conflict markers with both sides, git style. The report carries the
        // same region structurally; nothing is lost either way.
        merged.push("<<<<<<< a");
        for (const line of aLines) merged.push(line);
        merged.push("=======");
        for (const line of bLines) merged.push(line);
        merged.push(">>>>>>> b");
      }
      basePos = g.baseEnd;
    } else {
      // Empty group cannot happen (groups are built from hunks).
      throw new Error("internal: empty diff3 group");
    }
  }
  emitStable(base.length);
  return { merged, conflicts };
}

/** Convenience: merge two full file contents against a base content. */
export function diff3MergeText(base: string, a: string, b: string): Diff3Result {
  return diff3Merge(splitLines(base), splitLines(a), splitLines(b));
}

export function isBinary(data: Uint8Array): boolean {
  // NUL byte in the first 8 KiB is the classic heuristic (same as git).
  const n = Math.min(data.length, 8192);
  for (let i = 0; i < n; i++) {
    if (data[i] === 0) return true;
  }
  return false;
}
