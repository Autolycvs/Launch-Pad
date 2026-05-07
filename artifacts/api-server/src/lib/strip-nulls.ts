type StripNulls<T> = T extends null
  ? undefined
  : T extends Date
    ? Date
    : T extends object
      ? { [K in keyof T]: StripNulls<T[K]> }
      : T;

export function stripNulls<T>(obj: T): StripNulls<T> {
  if (obj === null) return undefined as StripNulls<T>;
  if (obj instanceof Date) return obj as StripNulls<T>;
  if (Array.isArray(obj)) return obj.map(stripNulls) as StripNulls<T>;
  if (typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      result[k] = stripNulls(v);
    }
    return result as StripNulls<T>;
  }
  return obj as StripNulls<T>;
}
