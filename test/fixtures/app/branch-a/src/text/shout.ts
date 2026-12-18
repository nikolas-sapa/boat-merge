// branch A (feature: shout path): shout the text, uppercase with a bang.
import { exclamatory } from "../pipeline.ts";

export function shout(text: string, times = 1): string {
  return Array.from({ length: times }, () => exclamatory(text)).join(" ");
}
