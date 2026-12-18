// Package metadata. Branch A appends a changelog entry, branch B adds a build
// channel constant. Different hunks in the same file: merges cleanly.

export const VERSION = "2.0.0";

export const CHANGELOG: string[] = [
  "2.0.0: stats + text packages, legacy format on the deprecation path",
];

// branch B (feature: echo path): release channel tag.
export const BUILD_CHANNEL = "stable";
