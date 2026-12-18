// Population variance of a numeric series.
export function variance(values: number[]): number {
  if (values.length === 0) throw new Error("variance of empty series");
  const m = values.reduce((acc, v) => acc + v, 0) / values.length;
  return values.reduce((acc, v) => acc + (v - m) ** 2, 0) / values.length;
}
