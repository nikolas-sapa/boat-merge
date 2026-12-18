// Shared pipeline. BOTH branches edit this file in different regions:
// branch A changes the upper path, branch B changes the lower path.
// The hunks are far apart, so diff3 merges them cleanly — and any
// last-writer-wins policy loses one side's feature.

export function upper(s) {
  return s.toUpperCase();
}

export function countWords(s) {
  return s.split(/\s+/).filter(Boolean).length;
}

export function lower(s) {
  return s.toLowerCase();
}

export function repeat(s, times = 2) {
  // branch B: feature Y — echo/repeat
  return Array.from({ length: times }, () => s).join(" ");
}

export function trimAll(s) {
  return s
    .split("\n")
    .map((line) => line.trim())
    .join("\n");
}
