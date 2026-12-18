// Spread of a numeric series: max - min. Empty series spreads to 0.
export function range(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.max(...values) - Math.min(...values);
}
