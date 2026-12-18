// Arithmetic mean of a numeric series.
export function mean(values: number[]): number {
  if (values.length === 0) throw new Error("mean of empty series");
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}
