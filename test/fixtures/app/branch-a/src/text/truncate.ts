// Truncate with an ellipsis marker. marker length counts toward the limit.
export function truncate(text: string, max: number, marker = "…"): string {
  if (text.length <= max) return text;
  if (max <= marker.length) return marker.slice(0, max);
  return text.slice(0, max - marker.length) + marker;
}
