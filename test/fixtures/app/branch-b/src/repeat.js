// branch B: feature Y — the echo module.
import { repeat } from "./pipeline.js";

export function echo(text, times = 2) {
  return repeat(text, times);
}
