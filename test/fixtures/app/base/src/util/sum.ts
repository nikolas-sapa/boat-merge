// Sum of a numeric series; empty series sums to 0.
export function sum(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0);
}
