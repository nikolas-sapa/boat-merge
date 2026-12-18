// branch A: pretty printer with aligned columns.
// (Branch B has a different printer for the same path — the merge keeps the
// aligned-columns variant because the CLI consumes its stable width. See
// DESIGN.md and the add/add resolution in the fixture tests.)
export function pretty(obj: Record<string, unknown>): string {
  return Object.entries(obj)
    .map(([k, v]) => `${k.padEnd(12)} ${String(v)}`)
    .join("\n");
}
