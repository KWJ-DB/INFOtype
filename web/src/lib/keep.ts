/** The last answer kept on this device, shown at once while the fresh one is fetched (opening feels instant). */
export function kept<T>(key: string): T | undefined {
  try { const v = localStorage.getItem(`infotype.keep.${key}`); return v ? (JSON.parse(v) as T) : undefined; } catch { return undefined; }
}
export function keep<T>(key: string, value: T): T {
  try { localStorage.setItem(`infotype.keep.${key}`, JSON.stringify(value)); } catch { /* full or off */ }
  return value;
}
