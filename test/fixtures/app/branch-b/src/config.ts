// Runtime configuration. Branch A touches the DEFAULTS region, branch B the
// LIMITS region. Different hunks in the same file: merges cleanly.

export type StatsConfig = {
  defaults: {
    precision: number;
    lowercase: boolean;
  };
  limits: {
    maxInputBytes: number;
  };
};

export const config = {
  defaults: {
    precision: 2,
    lowercase: true,
  },
  limits: {
    maxInputBytes: 1_000_000,
    // branch B (feature: echo path): recursion cap for deep output shaping.
    maxDepth: 32,
  },
};
