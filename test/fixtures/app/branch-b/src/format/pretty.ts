// branch B: pretty printer — JSON form with stable key order.
// (Branch A has a different printer for the same path. The engine cannot
// decide between two honest printers; the fixture resolves to A's aligned
// variant. See the fixture tests and DESIGN.md.)
export function pretty(obj: Record<string, unknown>): string {
  return JSON.stringify(obj, null, 2);
}
