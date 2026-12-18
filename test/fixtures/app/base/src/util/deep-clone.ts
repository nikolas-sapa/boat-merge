// Structured clone for JSON-safe values.
export function deepClone<T>(value: T): T {
  return structuredClone(value);
}
