// localStorage helpers that never throw (private windows, quota, etc.).

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`gridview:${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(`gridview:${key}`, JSON.stringify(value));
  } catch {
    // Preferences are a convenience; losing them is fine.
  }
}
