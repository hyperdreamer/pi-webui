export const BROWSER_NOTIFICATION_PREFERENCE_KEY = "pi-webui-browser-notifications-v1";

export interface BrowserNotificationPreference {
  readonly version: 1;
  readonly enabled: boolean;
}

export type BrowserNotificationPreferenceFailure =
  | "storage-unavailable"
  | "read-failed"
  | "write-failed";

export type BrowserNotificationPreferenceResult =
  | { readonly ok: true; readonly preference: BrowserNotificationPreference }
  | {
      readonly ok: false;
      readonly reason: BrowserNotificationPreferenceFailure;
      readonly preference: BrowserNotificationPreference;
    };

export interface BrowserNotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface BrowserNotificationPreferenceStore {
  read(): BrowserNotificationPreferenceResult;
  write(enabled: boolean): BrowserNotificationPreferenceResult;
}

const disabledPreference = (): BrowserNotificationPreference => ({ version: 1, enabled: false });

export function parseBrowserNotificationPreference(value: string | null): BrowserNotificationPreference {
  if (value === null) return disabledPreference();
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isBrowserNotificationPreference(parsed)) return disabledPreference();
    return { version: 1, enabled: parsed.enabled };
  } catch {
    return disabledPreference();
  }
}

export function createBrowserNotificationPreferenceStore(
  storage: BrowserNotificationStorage | undefined,
): BrowserNotificationPreferenceStore {
  return {
    read(): BrowserNotificationPreferenceResult {
      if (storage === undefined) {
        return { ok: false, reason: "storage-unavailable", preference: disabledPreference() };
      }
      try {
        const stored = parseBrowserNotificationPreference(storage.getItem(BROWSER_NOTIFICATION_PREFERENCE_KEY));
        return { ok: true, preference: stored };
      } catch {
        return { ok: false, reason: "read-failed", preference: disabledPreference() };
      }
    },

    write(enabled: boolean): BrowserNotificationPreferenceResult {
      if (storage === undefined) {
        return { ok: false, reason: "storage-unavailable", preference: disabledPreference() };
      }
      try {
        storage.setItem(
          BROWSER_NOTIFICATION_PREFERENCE_KEY,
          JSON.stringify({ version: 1, enabled }),
        );
        return { ok: true, preference: { version: 1, enabled } };
      } catch {
        return { ok: false, reason: "write-failed", preference: disabledPreference() };
      }
    },
  };
}

function isBrowserNotificationPreference(value: unknown): value is BrowserNotificationPreference {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("version") || !keys.includes("enabled")) return false;
  if (!("version" in value) || !("enabled" in value)) return false;
  return value.version === 1 && typeof value.enabled === "boolean";
}
