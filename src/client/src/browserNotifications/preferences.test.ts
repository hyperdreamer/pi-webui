import { describe, expect, it } from "vitest";
import {
  BROWSER_NOTIFICATION_PREFERENCE_KEY,
  createBrowserNotificationPreferenceStore,
  type BrowserNotificationStorage,
} from "./preferences";

describe("browser notification preferences", () => {
  it("preference_defaults_to_disabled", () => {
    const values = [
      null,
      "",
      "not-json",
      JSON.stringify({ version: 2, enabled: true }),
      JSON.stringify({ version: 1, enabled: "true" }),
      JSON.stringify({ version: 1, enabled: true, extra: false }),
    ];

    for (const value of values) {
      const storage = new MapStorage(value);
      const result = createBrowserNotificationPreferenceStore(storage).read();
      expect(result).toEqual({ ok: true, preference: { version: 1, enabled: false } });
      expect(storage.writes).toEqual([]);
    }
  });

  it("preference_round_trips_origin_storage", () => {
    const storage = new MapStorage();
    const store = createBrowserNotificationPreferenceStore(storage);

    expect(store.write(true)).toEqual({ ok: true, preference: { version: 1, enabled: true } });
    expect(storage.writes).toEqual([[BROWSER_NOTIFICATION_PREFERENCE_KEY, '{"version":1,"enabled":true}']]);
    expect(store.read()).toEqual({ ok: true, preference: { version: 1, enabled: true } });

    expect(store.write(false)).toEqual({ ok: true, preference: { version: 1, enabled: false } });
    expect(storage.writes).toEqual([
      [BROWSER_NOTIFICATION_PREFERENCE_KEY, '{"version":1,"enabled":true}'],
      [BROWSER_NOTIFICATION_PREFERENCE_KEY, '{"version":1,"enabled":false}'],
    ]);
    expect(store.read()).toEqual({ ok: true, preference: { version: 1, enabled: false } });
    expect(storage.keys()).toEqual([BROWSER_NOTIFICATION_PREFERENCE_KEY]);
  });

  it("preference_storage_failure_fails_disabled", () => {
    const missing = createBrowserNotificationPreferenceStore(undefined);
    expect(missing.read()).toEqual({
      ok: false,
      reason: "storage-unavailable",
      preference: { version: 1, enabled: false },
    });
    expect(missing.write(true)).toEqual({
      ok: false,
      reason: "storage-unavailable",
      preference: { version: 1, enabled: false },
    });
    expect(missing.write(false)).toEqual({
      ok: false,
      reason: "storage-unavailable",
      preference: { version: 1, enabled: false },
    });

    const throwing = createBrowserNotificationPreferenceStore(new ThrowingStorage());
    expect(throwing.read()).toEqual({
      ok: false,
      reason: "read-failed",
      preference: { version: 1, enabled: false },
    });
    expect(throwing.write(true)).toEqual({
      ok: false,
      reason: "write-failed",
      preference: { version: 1, enabled: false },
    });
    expect(throwing.write(false)).toEqual({
      ok: false,
      reason: "write-failed",
      preference: { version: 1, enabled: false },
    });
  });
});

class MapStorage implements BrowserNotificationStorage {
  private readonly values = new Map<string, string>();
  readonly writes: [string, string][] = [];

  constructor(value: string | null = null) {
    if (value !== null) this.values.set(BROWSER_NOTIFICATION_PREFERENCE_KEY, value);
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
    this.writes.push([key, value]);
  }

  keys(): string[] {
    return [...this.values.keys()];
  }
}

class ThrowingStorage implements BrowserNotificationStorage {
  getItem(): string | null {
    throw new Error("blocked");
  }

  setItem(): void {
    throw new Error("blocked");
  }
}
