// Split into words on any whitespace run; empty runs are dropped.
export function words(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0);
}
