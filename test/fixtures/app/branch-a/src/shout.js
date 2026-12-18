// branch A: feature X — the shout module.
import { exclaim } from "./pipeline.js";

export function shout(text, times = 1) {
  return Array.from({ length: times }, () => exclaim(text)).join(" ");
}
