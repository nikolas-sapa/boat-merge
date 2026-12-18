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
    // branch A (feature: shout path): deterministic rounding for display.
    rounding: "half-up" as const,
  },
  limits: {
    maxInputBytes: 1_000_000,
  },
};
