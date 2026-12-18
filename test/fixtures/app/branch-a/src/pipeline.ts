// Shared transform pipeline. Branch A adds a shout-path helper (top region),
// branch B adds a stats-bridge helper (bottom region). Different hunks in the
// same file: a correct three-way merge reconciles both without conflict.

export type Transform = (s: string) => string;

export const transforms: Record<string, Transform> = {
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
};

// branch A (feature: shout path) — lives in the TOP region of this file.
export function exclamatory(s: string): string {
  return `${s.toUpperCase()}!`;
}

export function register(name: string, fn: Transform): void {
  transforms[name] = fn;
}

export function apply(name: string, s: string): string {
  const fn = transforms[name];
  if (!fn) throw new Error(`unknown transform: ${name}`);
  return fn(s);
}
