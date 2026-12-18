import { variance } from "./variance.ts";
// Population standard deviation.
export function stddev(values: number[]): number {
  return Math.sqrt(variance(values));
}
