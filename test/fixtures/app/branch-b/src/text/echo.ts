// branch B (feature: echo path): echo the text back with an uppercased twin.
import { apply } from "../pipeline.ts";

export function echo(text: string): string {
  return `${apply("upper", text)} ${text}`;
}
