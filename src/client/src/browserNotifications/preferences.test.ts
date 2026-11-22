import { describe, expect, it, vi } from "vitest";
import {
  BrowserNotificationCandidates,
  type BrowserCompletionCandidate,
} from "./completionCandidates";
import {
  BrowserNotificationController,
  type BrowserNotificationApi,
  type BrowserNotificationDocument,
  type BrowserNotificationHandle,
  type BrowserNotificationPageEvents,
} from "./controller";
import type {
  BrowserNotificationClaimGateResult,
  BrowserNotificationClaimResult,
  BrowserNotificationClaimStore,
  BrowserNotificationBlockedResult,
  BrowserNotificationPruneResult,
} from "./claimStore";
import type { BrowserNotificationClock, BrowserNotificationViewerChannel } from "./viewerQueryChannel";
import {
  BROWSER_NOTIFICATION_PREFERENCE_KEY,
  createBrowserNotificationPreferenceStore,
  type BrowserNotificationPreferenceResult,
  type BrowserNotificationPreferenceStore,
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

  it("preference_storage_failure_fails_disabled", async () => {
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

    const controllerPreferences = new ControllerPreferences();
    const controller = new BrowserNotificationController({
      preferences: controllerPreferences,
      candidates: new BrowserNotificationCandidates(),
      claims: new ControllerClaims(),
      createViewerChannel: () => new ControllerViewer(),
      notification: controllerNotification(),
      isSecureContext: () => true,
      document: new ControllerDocument(),
      pageEvents: new ControllerPageEvents(),
      clock: new ControllerClock(),
      isActiveChat: () => false,
      resolveNames: () => ({ sessionName: undefined, projectName: undefined }),
      focusWindow: vi.fn(),
      navigate: () => Promise.resolve(),
      onChange: vi.fn(),
    });
    controller.connect();
    await controller.refreshAvailability();
    controllerPreferences.failWrites = true;
    await controller.setEnabled(false);
    expect(controller.snapshot.preference).toEqual({ version: 1, enabled: false });

    controllerPreferences.failWrites = false;
    controllerPreferences.preference = { version: 1, enabled: true };
    await controller.refreshAvailability();
    expect(controller.snapshot.preference).toEqual({ version: 1, enabled: false });

    await controller.setEnabled(true);
    expect(controller.snapshot.preference).toEqual({ version: 1, enabled: true });
    controller.dispose();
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

class ControllerPreferences implements BrowserNotificationPreferenceStore {
  preference = { version: 1 as const, enabled: true };
  failWrites = false;

  read(): BrowserNotificationPreferenceResult {
    return { ok: true, preference: this.preference };
  }

  write(enabled: boolean): BrowserNotificationPreferenceResult {
    if (this.failWrites) return { ok: false, reason: "write-failed", preference: { version: 1, enabled: false } };
    this.preference = { version: 1, enabled };
    return { ok: true, preference: this.preference };
  }
}

class ControllerClaims implements BrowserNotificationClaimStore {
  readonly coordination = { state: "available" as const };

  open(): Promise<typeof this.coordination> { return Promise.resolve(this.coordination); }

  tryClaim(candidate: BrowserCompletionCandidate, disposition: "displayed" | "suppressed", gate: () => BrowserNotificationClaimGateResult): Promise<BrowserNotificationClaimResult> {
    const result = gate();
    if (!result.ok) return Promise.resolve({ kind: "rejected", reason: result.reason });
    return Promise.resolve({ kind: "claimed", record: { disposition, claimedAt: 0, machineId: candidate.machineId, completionOrder: candidate.completionOrder } });
  }

  markBlocked(): Promise<BrowserNotificationBlockedResult> { return Promise.resolve({ kind: "blocked" }); }
  prune(): Promise<BrowserNotificationPruneResult> { return Promise.resolve({ ok: true, removed: 0 }); }
  close(): void { return undefined; }
}

class ControllerViewer implements BrowserNotificationViewerChannel {
  readonly availability = "available" as const;
  query(): Promise<"not-viewing"> { return Promise.resolve("not-viewing"); }
  setClosing(): void { return undefined; }
  publishPreferenceChanged(): void { return undefined; }
  close(): void { return undefined; }
}

class ControllerClock implements BrowserNotificationClock {
  now(): number { return 0; }
  setTimeout(): number { return 1; }
  clearTimeout(): void { return undefined; }
}

class ControllerDocument implements BrowserNotificationDocument {
  readonly visibilityState = "visible" as const;
  hasFocus(): boolean { return true; }
  addEventListener(): void { return undefined; }
  removeEventListener(): void { return undefined; }
}

class ControllerPageEvents implements BrowserNotificationPageEvents {
  addEventListener(): void { return undefined; }
  removeEventListener(): void { return undefined; }
}

function controllerNotification(): BrowserNotificationApi {
  return {
    permission: () => "granted",
    requestPermission: () => Promise.resolve("granted"),
    create: () => ({ onclick: null, onclose: null, onerror: null, close: () => undefined } satisfies BrowserNotificationHandle),
  };
}
