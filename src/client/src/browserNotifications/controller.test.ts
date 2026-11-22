import { describe, expect, it, vi } from "vitest";
import type { SessionUnreadEvent } from "../../../shared/apiTypes";
import {
  ALERT_DELIVERY_HORIZON_MS,
  browserCompletionIdentity,
  evaluateBrowserNotificationTime,
  type BrowserCompletionCandidate,
  type BrowserCompletionIdentity,
  type BrowserNotificationAlertEpoch,
  BrowserNotificationCandidates,
} from "./completionCandidates";
import {
  BrowserNotificationController,
  type BrowserNotificationApi,
  type BrowserNotificationDocument,
  type BrowserNotificationHandle,
  type BrowserNotificationPageEvents,
} from "./controller";
import {
  createBrowserNotificationViewerChannel,
  type BrowserNotificationBroadcastChannel,
  type BrowserNotificationChannelMessage,
  type BrowserNotificationClock,
} from "./viewerQueryChannel";
import { CLAIM_RETENTION_MS } from "./claimStore";
import type {
  BrowserNotificationClaimGateResult,
  BrowserNotificationClaimResult,
  BrowserNotificationClaimStore,
  BrowserNotificationCoordinationState,
  BrowserNotificationCoordinationFailure,
  BrowserNotificationBlockedResult,
  BrowserNotificationPruneResult,
} from "./claimStore";
import type {
  BrowserNotificationPreference,
  BrowserNotificationPreferenceResult,
  BrowserNotificationPreferenceStore,
} from "./preferences";
import type {
  BrowserNotificationViewerChannel,
  BrowserNotificationViewerResult,
} from "./viewerQueryChannel";

const NOW = Date.parse("2026-11-21T12:00:00.000Z");
const EPOCH: BrowserNotificationAlertEpoch = {
  machineId: "local",
  catalogId: "catalog-a",
  catalogRevision: 1,
};

class TestClock implements BrowserNotificationClock {
  nowValue = NOW;
  private nextTimer = 1;
  readonly timers = new Map<number, { callback: () => void; due: number }>();

  now(): number {
    return this.nowValue;
  }

  setTimeout(callback: () => void, delayMs: number): number {
    const handle = this.nextTimer++;
    this.timers.set(handle, { callback, due: this.nowValue + delayMs });
    return handle;
  }

  clearTimeout = vi.fn((handle: number): void => {
    this.timers.delete(handle);
  });

  advance(milliseconds: number): void {
    this.nowValue += milliseconds;
    for (const [handle, timer] of [...this.timers]) {
      if (timer.due > this.nowValue) continue;
      this.timers.delete(handle);
      timer.callback();
    }
  }
}

class TestDocument implements BrowserNotificationDocument {
  visibilityState: DocumentVisibilityState = "visible";
  hasFocus = vi.fn(() => true);
  readonly listeners = new Map<string, EventListener>();

  addEventListener(type: "visibilitychange", listener: EventListener): void {
    this.listeners.set(type, listener);
  }

  removeEventListener(type: "visibilitychange", listener: EventListener): void {
    if (this.listeners.get(type) === listener) this.listeners.delete(type);
  }

  dispatch(type: "visibilitychange"): void {
    this.listeners.get(type)?.(new Event(type));
  }
}

class TestPageEvents implements BrowserNotificationPageEvents {
  readonly listeners = new Map<string, EventListener>();

  addEventListener(type: "storage" | "pageshow" | "pagehide" | "beforeunload", listener: EventListener): void {
    this.listeners.set(type, listener);
  }

  removeEventListener(type: "storage" | "pageshow" | "pagehide" | "beforeunload", listener: EventListener): void {
    if (this.listeners.get(type) === listener) this.listeners.delete(type);
  }

  dispatch(type: "storage" | "pageshow" | "pagehide" | "beforeunload", event: Event = new Event(type)): void {
    this.listeners.get(type)?.(event);
  }
}

class TestPreferences implements BrowserNotificationPreferenceStore {
  preference: BrowserNotificationPreference = { version: 1, enabled: true };
  failedWrites = false;
  readonly reads: number[] = [];
  readonly writes: boolean[] = [];

  read(): BrowserNotificationPreferenceResult {
    this.reads.push(1);
    return { ok: true, preference: this.preference };
  }

  write(enabled: boolean): BrowserNotificationPreferenceResult {
    this.writes.push(enabled);
    if (this.failedWrites) {
      return { ok: false, reason: "write-failed", preference: { version: 1, enabled: false } };
    }
    this.preference = { version: 1, enabled };
    return { ok: true, preference: this.preference };
  }
}

class TestClaims implements BrowserNotificationClaimStore {
  coordination: BrowserNotificationCoordinationState = { state: "available" };
  readonly records = new Map<string, { disposition: "displayed" | "suppressed" | "blocked"; claimedAt: number; machineId: string; completionOrder: number }>();
  readonly tryClaimCalls: BrowserCompletionCandidate[] = [];
  readonly dispositions: ("displayed" | "suppressed")[] = [];
  claimFailure: BrowserNotificationCoordinationFailure | undefined;
  blockedFailure: BrowserNotificationCoordinationFailure | undefined;
  delayClaim = false;
  commitBeforeResolve = false;
  private pendingClaim: {
    candidate: BrowserCompletionCandidate;
    disposition: "displayed" | "suppressed";
    gate: () => BrowserNotificationClaimGateResult;
    resolve: (result: BrowserNotificationClaimResult) => void;
  } | undefined;
  pruneResult: BrowserNotificationPruneResult = { ok: true, removed: 0 };
  deferOpen = false;
  deferPrune = false;
  deferBlocked = false;
  private pendingBlockedResolve: ((result: BrowserNotificationBlockedResult) => void) | undefined;
  private pendingOpenResolve: ((state: BrowserNotificationCoordinationState) => void) | undefined;
  private pendingPruneResolve: ((result: BrowserNotificationPruneResult) => void) | undefined;
  now = () => NOW;
  blockedCalls: { identity: string; claimedAt: number }[] = [];

  open(): Promise<typeof this.coordination> {
    if (!this.deferOpen) return Promise.resolve(this.coordination);
    return new Promise((resolve) => { this.pendingOpenResolve = resolve; });
  }

  releaseOpen(state: BrowserNotificationCoordinationState = this.coordination): void {
    this.deferOpen = false;
    const resolve = this.pendingOpenResolve;
    this.pendingOpenResolve = undefined;
    resolve?.(state);
  }

  tryClaim(
    candidate: BrowserCompletionCandidate,
    disposition: "displayed" | "suppressed",
    gate: () => BrowserNotificationClaimGateResult,
  ): Promise<BrowserNotificationClaimResult> {
    this.tryClaimCalls.push(candidate);
    this.dispositions.push(disposition);
    if (this.claimFailure !== undefined) return Promise.resolve({ kind: "unavailable", reason: this.claimFailure });
    const identity = browserCompletionIdentity(candidate);
    const existing = this.records.get(identity);
    if (existing !== undefined) return Promise.resolve({ kind: "existing", record: existing });
    if (this.delayClaim || this.commitBeforeResolve) {
      if (this.commitBeforeResolve) {
        const result = this.commit(candidate, disposition, gate);
        if (result.kind !== "claimed") return Promise.resolve(result);
      }
      return new Promise((resolve) => {
        this.pendingClaim = { candidate, disposition, gate, resolve };
      });
    }
    return Promise.resolve(this.commit(candidate, disposition, gate));
  }

  releaseClaim(): void {
    const pending = this.pendingClaim;
    this.pendingClaim = undefined;
    if (pending === undefined) return;
    const identity = browserCompletionIdentity(pending.candidate);
    const existing = this.records.get(identity);
    if (existing !== undefined) {
      pending.resolve({ kind: "claimed", record: existing });
      return;
    }
    pending.resolve(this.commit(pending.candidate, pending.disposition, pending.gate));
  }

  markBlocked(identity: string, claimedAt: number): Promise<BrowserNotificationBlockedResult> {
    this.blockedCalls.push({ identity, claimedAt });
    if (this.blockedFailure !== undefined) {
      this.coordination = { state: "unavailable", reason: this.blockedFailure };
      return Promise.resolve({ kind: "unavailable", reason: this.blockedFailure });
    }
    const record = this.records.get(identity);
    if (record?.claimedAt !== claimedAt) return Promise.resolve({ kind: "absent" });
    record.disposition = "blocked";
    if (this.deferBlocked) {
      return new Promise((resolve) => { this.pendingBlockedResolve = resolve; });
    }
    return Promise.resolve({ kind: "blocked" });
  }

  releaseBlocked(): void {
    this.deferBlocked = false;
    const resolve = this.pendingBlockedResolve;
    this.pendingBlockedResolve = undefined;
    resolve?.({ kind: "blocked" });
  }

  prune(): Promise<BrowserNotificationPruneResult> {
    if (this.deferPrune) {
      return new Promise((resolve) => { this.pendingPruneResolve = resolve; });
    }
    return Promise.resolve(this.pruneStoredRecords());
  }

  releasePrune(result: BrowserNotificationPruneResult = this.pruneStoredRecords()): void {
    this.deferPrune = false;
    const resolve = this.pendingPruneResolve;
    this.pendingPruneResolve = undefined;
    resolve?.(result);
  }

  close = vi.fn((): void => undefined);

  private pruneStoredRecords(): BrowserNotificationPruneResult {
    if (!this.pruneResult.ok) return this.pruneResult;
    const cutoff = this.now() - CLAIM_RETENTION_MS;
    let removed = 0;
    for (const [identity, record] of this.records) {
      if (record.claimedAt >= cutoff) continue;
      this.records.delete(identity);
      removed += 1;
    }
    return { ok: true, removed };
  }

  private commit(
    candidate: BrowserCompletionCandidate,
    disposition: "displayed" | "suppressed",
    gate: () => BrowserNotificationClaimGateResult,
  ): BrowserNotificationClaimResult {
    const gateResult = gate();
    if (!gateResult.ok) return { kind: "rejected", reason: gateResult.reason };
    const timeResult = evaluateBrowserNotificationTime(candidate, this.now());
    if (!timeResult.ok) return { kind: "rejected", reason: timeResult.reason };
    const record = {
      disposition,
      claimedAt: this.now(),
      machineId: candidate.machineId,
      completionOrder: candidate.completionOrder,
    };
    this.records.set(browserCompletionIdentity(candidate), record);
    return { kind: "claimed", record };
  }
}

class TestViewer implements BrowserNotificationViewerChannel {
  availability: "available" | "unavailable" = "available";
  result: BrowserNotificationViewerResult = "not-viewing";
  private isViewing: ((identity: BrowserCompletionIdentity) => boolean) | undefined;
  pending = false;
  readonly queryCalls: BrowserCompletionIdentity[] = [];
  readonly closingStates: boolean[] = [];
  private readonly pendingResolvers: ((result: BrowserNotificationViewerResult) => void)[] = [];

  setViewing(predicate: (identity: BrowserCompletionIdentity) => boolean): void {
    this.isViewing = predicate;
  }

  query(identity: BrowserCompletionIdentity, signal: AbortSignal): Promise<BrowserNotificationViewerResult> {
    signal.addEventListener("abort", () => undefined, { once: true });
    this.queryCalls.push(identity);
    if (this.isViewing?.(identity) === true) return Promise.resolve("viewing");
    if (!this.pending) return Promise.resolve(this.result);
    return new Promise((resolve) => { this.pendingResolvers.push(resolve); });
  }

  resolve(result: BrowserNotificationViewerResult): void {
    this.pendingResolvers.shift()?.(result);
  }

  setClosing(closing: boolean): void { this.closingStates.push(closing); }
  publishPreferenceChanged(): void { return undefined; }
  close(): void { return undefined; }
}

class TestBroadcastChannel implements BrowserNotificationBroadcastChannel {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  readonly posted: unknown[] = [];
  close = vi.fn((): void => undefined);

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  receive(message: BrowserNotificationChannelMessage): void {
    this.onmessage?.(new MessageEvent<unknown>("message", { data: message }));
  }
}

function notificationApi(create: (title: string, options: { body: string; tag: string; renotify: false }) => BrowserNotificationHandle): BrowserNotificationApi {
  return {
    permission: () => "granted",
    requestPermission: () => Promise.resolve("granted"),
    create,
  };
}

function handle(): BrowserNotificationHandle {
  return { onclick: null, onclose: null, onerror: null, close: vi.fn() };
}

function unreadEvent(overrides: Partial<SessionUnreadEvent> = {}): SessionUnreadEvent {
  return {
    type: "sessions.unread",
    catalogId: "catalog-a",
    catalogRevision: 1,
    sessionId: "session-1",
    cwd: "/repo",
    unread: {
      sessionId: "session-1",
      cwd: "/repo",
      completionOrder: 1,
      completedAt: new Date(NOW).toISOString(),
    },
    ...overrides,
  };
}

function createController(overrides: Partial<ConstructorParameters<typeof BrowserNotificationController>[0]> = {}) {
  const clock = new TestClock();
  const preferences = new TestPreferences();
  const claims = new TestClaims();
  const candidates = new BrowserNotificationCandidates();
  const document = new TestDocument();
  const pageEvents = new TestPageEvents();
  const viewer = new TestViewer();
  const created: BrowserNotificationHandle[] = [];
  const payloads: { title: string; options: { body: string; tag: string; renotify: false } }[] = [];
  const controller = new BrowserNotificationController({
    preferences,
    candidates,
    claims,
    createViewerChannel: (isViewing) => {
      viewer.setViewing(isViewing);
      return viewer;
    },
    notification: notificationApi((title, options) => {
      const next = handle();
      created.push(next);
      payloads.push({ title, options });
      return next;
    }),
    isSecureContext: () => true,
    document,
    pageEvents,
    clock,
    isActiveChat: () => false,
    resolveNames: () => ({ sessionName: "Session name", projectName: "Project name" }),
    focusWindow: () => undefined,
    navigate: () => Promise.resolve(),
    onChange: () => undefined,
    ...overrides,
  });
  claims.now = () => clock.now();
  return { controller, clock, preferences, claims, candidates, document, pageEvents, viewer, created, payloads };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

async function prepare(harness: ReturnType<typeof createController>): Promise<void> {
  harness.controller.connect();
  harness.controller.setCapability("local", "supported");
  harness.controller.acceptSnapshot(EPOCH);
  await harness.controller.refreshAvailability();
}

describe("BrowserNotificationController", () => {
  it("live_completion_is_captured_before_projection_application", async () => {
    const harness = createController();
    harness.controller.connect();
    harness.controller.setCapability("local", "supported");
    harness.controller.acceptSnapshot(EPOCH);
    await harness.controller.refreshAvailability();

    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();

    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.claims.tryClaimCalls[0]?.unread).toEqual({
      sessionId: "session-1",
      cwd: "/repo",
      completionOrder: 1,
      completedAt: new Date(NOW).toISOString(),
    });
    expect(harness.created).toHaveLength(1);
  });

  it("permission_is_requested_only_on_explicit_enable", async () => {
    let permission: NotificationPermission = "default";
    let resolvePermission: ((value: NotificationPermission) => void) | undefined;
    const requestPermission = vi.fn(() => new Promise<NotificationPermission>((resolve) => {
      resolvePermission = resolve;
    }));
    const harness = createController({
      notification: {
        permission: () => permission,
        requestPermission,
        create: () => handle(),
      },
    });
    harness.preferences.preference = { version: 1, enabled: false };
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent());
    expect(await harness.controller.sendTestNotification()).toBe("blocked");
    expect(requestPermission).not.toHaveBeenCalled();

    const enabling = harness.controller.setEnabled(true);
    expect(requestPermission).toHaveBeenCalledOnce();
    permission = "granted";
    resolvePermission?.("granted");
    await enabling;
    expect(harness.preferences.preference).toEqual({ version: 1, enabled: true });
  });

  it("denied_default_unsupported_and_insecure_states_are_silent", async () => {
    for (const permission of ["denied", "default"] as const) {
      const requestPermission = vi.fn(() => Promise.resolve(permission));
      const harness = createController({
        notification: {
          permission: () => permission,
          requestPermission,
          create: () => handle(),
        },
      });
      harness.preferences.preference = { version: 1, enabled: false };
      await prepare(harness);
      await harness.controller.setEnabled(true);
      expect(harness.controller.snapshot.preference.enabled).toBe(false);
      if (permission === "denied") expect(requestPermission).not.toHaveBeenCalled();
      else expect(requestPermission).toHaveBeenCalledOnce();
      harness.controller.receiveSocketEvent("local", unreadEvent());
      await flush();
      expect(harness.created).toHaveLength(0);
    }

    const unsupported = createController({ notification: undefined });
    unsupported.preferences.preference = { version: 1, enabled: false };
    await prepare(unsupported);
    await unsupported.controller.setEnabled(true);
    unsupported.controller.receiveSocketEvent("local", unreadEvent());
    expect(unsupported.controller.snapshot.availability.notificationApi).toBe("unsupported");
    expect(unsupported.created).toHaveLength(0);

    const insecure = createController({ isSecureContext: () => false });
    insecure.preferences.preference = { version: 1, enabled: false };
    await prepare(insecure);
    await insecure.controller.setEnabled(true);
    insecure.controller.receiveSocketEvent("local", unreadEvent());
    expect(insecure.controller.snapshot.availability.secureContext).toBe(false);
    expect(insecure.created).toHaveLength(0);
  });

  it("permission_result_cannot_reenable_after_disable", async () => {
    let resolvePermission: ((value: NotificationPermission) => void) | undefined;
    const harness = createController({
      notification: {
        permission: () => "default",
        requestPermission: () => new Promise<NotificationPermission>((resolve) => { resolvePermission = resolve; }),
        create: () => handle(),
      },
    });
    harness.preferences.preference = { version: 1, enabled: false };
    await prepare(harness);
    const enabling = harness.controller.setEnabled(true);
    await harness.controller.setEnabled(false);
    resolvePermission?.("granted");
    await enabling;
    expect(harness.controller.snapshot.preference.enabled).toBe(false);
    expect(harness.controller.snapshot.enabling).toBe(false);
    expect(harness.created).toHaveLength(0);
  });

  it("snapshot_reload_reconnect_and_already_idle_are_silent", async () => {
    const harness = createController();
    await prepare(harness);
    harness.controller.acceptSnapshot(EPOCH);
    await harness.controller.refreshAvailability();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("live_completion_waits_for_coordination_and_resumes_after_pruning", async () => {
    const harness = createController();
    harness.claims.deferOpen = true;
    harness.claims.deferPrune = true;
    harness.controller.connect();
    harness.controller.setCapability("local", "supported");
    harness.controller.acceptSnapshot(EPOCH);
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();

    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);

    harness.claims.releaseOpen();
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);

    harness.claims.releasePrune({ ok: true, removed: 0 });
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.created).toHaveLength(1);
  });

  it("pending_prune_failure_suppresses_delivery", async () => {
    const harness = createController();
    harness.claims.deferOpen = true;
    harness.claims.deferPrune = true;
    harness.controller.connect();
    harness.controller.setCapability("local", "supported");
    harness.controller.acceptSnapshot(EPOCH);
    harness.claims.releaseOpen();
    await flush();
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "checking" });

    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);

    harness.claims.releasePrune({ ok: false, reason: "write-failed" });
    await flush();
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "unavailable", reason: "write-failed" });
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("completion_during_capability_renegotiation_is_admitted", async () => {
    const harness = createController();
    await prepare(harness);
    harness.controller.setCapability("local", "unknown");
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.created).toHaveLength(1);
  });

  it("capability_unsupported_discards_queued_candidates", async () => {
    const harness = createController();
    harness.controller.connect();
    harness.controller.setCapability("local", "unknown");
    harness.controller.receiveSocketEvent("local", unreadEvent());
    harness.controller.setCapability("local", "unsupported");
    harness.controller.acceptSnapshot(EPOCH);
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("queued_completion_alerts_when_initial_epoch_lands", async () => {
    const harness = createController();
    harness.controller.connect();
    harness.controller.setCapability("local", "unknown");
    await harness.controller.refreshAvailability();
    harness.controller.receiveSocketEvent("local", unreadEvent());
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    harness.controller.acceptSnapshot(EPOCH);
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.created).toHaveLength(1);
  });

  it("expired_candidate_and_removed_machine_are_discarded", async () => {
    const queued = createController();
    queued.controller.connect();
    queued.controller.setCapability("local", "unknown");
    await queued.controller.refreshAvailability();
    queued.controller.receiveSocketEvent("local", unreadEvent());
    queued.clock.advance(30_000);
    queued.controller.acceptSnapshot(EPOCH);
    await flush();
    expect(queued.created).toHaveLength(0);

    const removed = createController();
    removed.controller.connect();
    removed.controller.setCapability("local", "supported");
    removed.controller.acceptSnapshot(EPOCH);
    await removed.controller.refreshAvailability();
    removed.viewer.pending = true;
    removed.controller.receiveSocketEvent("local", unreadEvent());
    removed.controller.retainMachines(new Set());
    removed.viewer.resolve("not-viewing");
    await flush();
    expect(removed.claims.tryClaimCalls).toHaveLength(0);
    expect(removed.created).toHaveLength(0);
  });

  it("queue_overflow_evicts_oldest_and_alerts_newest", async () => {
    const harness = createController();
    harness.controller.connect();
    harness.controller.setCapability("local", "unknown");
    await harness.controller.refreshAvailability();
    for (let order = 1; order <= 33; order += 1) {
      harness.controller.receiveSocketEvent("local", unreadEvent({
        catalogRevision: order,
        sessionId: `session-${String(order)}`,
        unread: {
          sessionId: `session-${String(order)}`,
          cwd: "/repo",
          completionOrder: order,
          completedAt: new Date(NOW).toISOString(),
        },
      }));
    }
    harness.controller.acceptSnapshot(EPOCH);
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(32);
    expect(harness.claims.tryClaimCalls[0]?.completionOrder).toBe(2);
    expect(harness.claims.tryClaimCalls.at(-1)?.completionOrder).toBe(33);
  });

  it("gapped_live_event_uses_snapshot_epoch_independently_of_projection", async () => {
    const harness = createController();
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent({ catalogRevision: 99 }));
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.created).toHaveLength(1);
  });

  it("superseded_epoch_event_stays_silent", async () => {
    const harness = createController();
    harness.controller.connect();
    harness.controller.setCapability("local", "unknown");
    await harness.controller.refreshAvailability();
    harness.controller.receiveSocketEvent("local", unreadEvent());
    harness.controller.acceptSnapshot({ ...EPOCH, catalogId: "catalog-b" });
    harness.clock.advance(30_000);
    harness.controller.acceptSnapshot({ ...EPOCH, catalogId: "catalog-b" });
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("epoch_is_rechecked_after_async_delay", async () => {
    const harness = createController();
    await prepare(harness);
    harness.viewer.pending = true;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    harness.controller.acceptSnapshot({ ...EPOCH, catalogId: "catalog-b" });
    harness.viewer.resolve("not-viewing");
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("null_and_removal_events_are_silent", async () => {
    const harness = createController();
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent({ unread: null }));
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("candidate_older_than_horizon_is_rejected", async () => {
    const harness = createController();
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent({
      unread: {
        sessionId: "session-1",
        cwd: "/repo",
        completionOrder: 1,
        completedAt: new Date(NOW - ALERT_DELIVERY_HORIZON_MS - 1).toISOString(),
      },
    }));
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("local_viewer_suppression_is_durable", async () => {
    let active = true;
    const harness = createController({ isActiveChat: () => active });
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.claims.dispositions).toEqual(["suppressed"]);
    expect(harness.created).toHaveLength(0);
    active = false;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.claims.dispositions).toEqual(["suppressed", "displayed"]);
    expect(harness.created).toHaveLength(0);
  });

  it("remote_viewer_suppression_survives_viewer_closure", async () => {
    const sharedClaims = new TestClaims();
    const first = createController({ claims: sharedClaims });
    first.viewer.result = "viewing";
    await prepare(first);
    first.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(sharedClaims.dispositions).toEqual(["suppressed"]);
    first.controller.dispose();

    const replay = createController({ claims: sharedClaims });
    await prepare(replay);
    replay.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(replay.created).toHaveLength(0);
    expect(sharedClaims.records.get(JSON.stringify(["local", "catalog-a", "session-1", "/repo", 1]))?.disposition).toBe("suppressed");
  });

  it("suppression_write_failure_never_falls_through_to_display", async () => {
    const harness = createController();
    harness.viewer.result = "viewing";
    harness.claims.claimFailure = "write-failed";
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.claims.dispositions).toEqual(["suppressed"]);
    expect(harness.created).toHaveLength(0);
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "unavailable", reason: "write-failed" });
  });

  it("hidden_unfocused_and_other_session_windows_do_not_suppress", async () => {
    const cases: ((harness: ReturnType<typeof createController>) => void)[] = [
      (harness) => { harness.document.visibilityState = "hidden"; },
      (harness) => { harness.document.hasFocus.mockReturnValue(false); },
      () => undefined,
    ];
    for (const configure of cases) {
      const harness = createController({ isActiveChat: () => false });
      configure(harness);
      await prepare(harness);
      harness.controller.receiveSocketEvent("local", unreadEvent());
      await flush();
      expect(harness.claims.dispositions).toEqual(["displayed"]);
      expect(harness.created).toHaveLength(1);
    }
  });

  it("pagehide_closes_viewer_channel_and_persisted_pageshow_recreates_it", async () => {
    const channels: TestBroadcastChannel[] = [];
    const clock = new TestClock();
    const harness = createController({
      clock,
      isActiveChat: () => true,
      createViewerChannel: (isViewing, onPreferenceChanged) => createBrowserNotificationViewerChannel({
        origin: "https://pi.example",
        createBroadcastChannel: () => {
          const channel = new TestBroadcastChannel();
          channels.push(channel);
          return channel;
        },
        clock,
        createQueryId: () => "local-query",
        isViewing,
        onPreferenceChanged,
      }),
    });
    await prepare(harness);
    const first = channels[0];
    if (first === undefined) throw new Error("Initial viewer channel was not created");
    const messageHandler = first.onmessage;
    expect(messageHandler).toBeTypeOf("function");
    harness.pageEvents.dispatch("pagehide");
    expect(first.close).toHaveBeenCalledOnce();
    expect(first.onmessage).toBeNull();
    first.receive({ kind: "viewer-query", queryId: "hidden", identity: '["local","catalog-a","session-1","/repo",1]' });
    messageHandler?.(new MessageEvent<unknown>("message", {
      data: { kind: "viewer-query", queryId: "already-queued", identity: '["local","catalog-a","session-1","/repo",1]' },
    }));
    expect(first.posted).toEqual([]);
    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    harness.pageEvents.dispatch("pageshow", restored);
    expect(channels).toHaveLength(2);
    const second = channels[1];
    if (second === undefined) throw new Error("Restored viewer channel was not created");
    expect(second).not.toBe(first);
    second.receive({ kind: "viewer-query", queryId: "restored", identity: '["local","catalog-a","session-1","/repo",1]' });
    expect(second.posted).toEqual([{ kind: "viewer-reply", queryId: "restored", viewing: true }]);
    harness.controller.dispose();
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
    expect(second.onmessage).toBeNull();
    await flush();
  });

  it("closing_and_bfcache_viewer_lifecycle_is_current", async () => {
    const channel = new TestBroadcastChannel();
    const clock = new TestClock();
    const harness = createController({
      clock,
      isActiveChat: (identity) => identity.machineId === "local" && identity.sessionId === "session-1" && identity.workspacePath === "/repo",
      createViewerChannel: (isViewing, onPreferenceChanged) => createBrowserNotificationViewerChannel({
        origin: "https://pi.example",
        createBroadcastChannel: () => channel,
        clock,
        createQueryId: () => "local-query",
        isViewing,
        onPreferenceChanged,
      }),
    });
    await prepare(harness);
    const identity = '["local","catalog-a","session-1","/repo",1]';

    harness.pageEvents.dispatch("pagehide");
    channel.receive({ kind: "viewer-query", queryId: "hidden-page", identity });
    expect(channel.posted).toEqual([]);

    harness.preferences.preference = { version: 1, enabled: false };
    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    harness.pageEvents.dispatch("pageshow", restored);
    channel.receive({ kind: "viewer-query", queryId: "disabled-on-resume", identity });
    expect(channel.posted).toEqual([]);
    expect(harness.controller.snapshot.preference.enabled).toBe(false);

    // Change storage without an event so the restored responder must read it on the query.
    harness.preferences.preference = { version: 1, enabled: true };
    const readsBeforeQuery = harness.preferences.reads.length;
    channel.receive({ kind: "viewer-query", queryId: "restored-page", identity });
    expect(harness.preferences.reads).toHaveLength(readsBeforeQuery + 1);
    expect(channel.posted).toEqual([{ kind: "viewer-reply", queryId: "restored-page", viewing: true }]);

    channel.posted.length = 0;
    harness.pageEvents.dispatch("beforeunload");
    channel.receive({ kind: "viewer-query", queryId: "unloading-page", identity });
    expect(channel.posted).toEqual([]);
    harness.controller.dispose();
    await flush();
  });

  it("two_background_tabs_construct_once", async () => {
    const sharedClaims = new TestClaims();
    const first = createController({ claims: sharedClaims });
    const second = createController({ claims: sharedClaims });
    await prepare(first);
    await prepare(second);
    first.controller.receiveSocketEvent("local", unreadEvent());
    second.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(first.created.length + second.created.length).toBe(1);
    expect(sharedClaims.records.size).toBe(1);
  });

  it("missing_channel_keeps_cross_tab_duplicate_prevention", async () => {
    const sharedClaims = new TestClaims();
    const first = createController({ claims: sharedClaims });
    const second = createController({ claims: sharedClaims });
    first.viewer.availability = "unavailable";
    second.viewer.availability = "unavailable";
    await prepare(first);
    await prepare(second);
    first.controller.receiveSocketEvent("local", unreadEvent());
    second.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(first.controller.snapshot.availability.viewerSuppression).toBe("unavailable");
    expect(second.controller.snapshot.availability.viewerSuppression).toBe("unavailable");
    expect(first.created.length + second.created.length).toBe(1);
  });

  it("independent_sessions_alert_when_claims_commit_in_reverse_order", async () => {
    const sharedClaims = new TestClaims();
    const first = createController({ claims: sharedClaims });
    const second = createController({ claims: sharedClaims });
    await prepare(first);
    await prepare(second);
    sharedClaims.delayClaim = true;
    second.controller.receiveSocketEvent("local", unreadEvent({
      sessionId: "session-b",
      catalogRevision: 10,
      unread: { sessionId: "session-b", cwd: "/repo", completionOrder: 10, completedAt: new Date(NOW).toISOString() },
    }));
    await flush();
    expect(sharedClaims.tryClaimCalls.map((candidate) => candidate.sessionId)).toEqual(["session-b"]);
    expect(sharedClaims.records.size).toBe(0);
    expect(second.created).toHaveLength(0);

    sharedClaims.delayClaim = false;
    first.controller.receiveSocketEvent("local", unreadEvent({
      sessionId: "session-a",
      catalogRevision: 20,
      unread: { sessionId: "session-a", cwd: "/repo", completionOrder: 20, completedAt: new Date(NOW).toISOString() },
    }));
    await flush();
    const firstIdentity = '["local","catalog-a","session-a","/repo",20]';
    const secondIdentity = '["local","catalog-a","session-b","/repo",10]';
    expect([...sharedClaims.records.keys()]).toEqual([firstIdentity]);
    expect(first.created).toHaveLength(1);
    expect(second.created).toHaveLength(0);

    sharedClaims.releaseClaim();
    await flush();
    expect(sharedClaims.tryClaimCalls.map((candidate) => candidate.sessionId)).toEqual(["session-b", "session-a"]);
    expect([...sharedClaims.records]).toEqual([
      [firstIdentity, { disposition: "displayed", claimedAt: NOW, machineId: "local", completionOrder: 20 }],
      [secondIdentity, { disposition: "displayed", claimedAt: NOW, machineId: "local", completionOrder: 10 }],
    ]);
    expect(first.created).toHaveLength(1);
    expect(second.created).toHaveLength(1);
    expect(first.payloads[0]?.options.tag).toBe(`pi-webui:browser-notifications:${firstIdentity}`);
    expect(second.payloads[0]?.options.tag).toBe(`pi-webui:browser-notifications:${secondIdentity}`);
    first.controller.dispose();
    second.controller.dispose();
    await flush();
  });

  it("later_completion_of_same_session_alerts_again", async () => {
    const harness = createController();
    await prepare(harness);
    for (const order of [1, 2]) {
      harness.controller.receiveSocketEvent("local", unreadEvent({
        catalogRevision: order,
        unread: { sessionId: "session-1", cwd: "/repo", completionOrder: order, completedAt: new Date(NOW).toISOString() },
      }));
      await flush();
    }
    expect(harness.created).toHaveLength(2);
    expect(new Set(harness.payloads.map(({ options }) => options.tag)).size).toBe(2);
  });

  it("metadata_lookup_failure_uses_fallbacks", async () => {
    const harness = createController({ resolveNames: () => { throw new Error("metadata unavailable"); } });
    await prepare(harness);
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.created).toHaveLength(1);
    expect(harness.payloads[0]).toMatchObject({ title: "Session session- — repo", options: { body: "Session is idle" } });
  });

  it("tab_closure_after_claim_does_not_release_identity", async () => {
    const sharedClaims = new TestClaims();
    const first = createController({ claims: sharedClaims });
    await prepare(first);
    first.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    first.controller.dispose();
    const replay = createController({ claims: sharedClaims });
    await prepare(replay);
    replay.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(first.created).toHaveLength(1);
    expect(replay.created).toHaveLength(0);
  });

  it("disable_during_viewer_query_abandons_without_claim", async () => {
    const harness = createController();
    await prepare(harness);
    harness.viewer.pending = true;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await harness.controller.setEnabled(false);
    harness.preferences.preference = { version: 1, enabled: true };
    await harness.controller.setEnabled(true);
    harness.viewer.resolve("not-viewing");
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  });

  it("preference_updates_across_tabs_without_channel", async () => {
    const sharedPreferences = new TestPreferences();
    const first = createController({ preferences: sharedPreferences });
    const second = createController({ preferences: sharedPreferences });
    await prepare(first);
    await prepare(second);
    await first.controller.setEnabled(false);
    second.pageEvents.dispatch("storage", new Event("storage"));
    await flush();
    expect(second.controller.snapshot.preference.enabled).toBe(false);
    expect(second.created).toHaveLength(0);
  });

  it("preference_resume_and_visibility_refresh_are_fresh", async () => {
    const harness = createController();
    await prepare(harness);
    harness.preferences.preference = { version: 1, enabled: false };
    harness.document.dispatch("visibilitychange");
    harness.pageEvents.dispatch("pageshow");
    await flush();
    expect(harness.controller.snapshot.preference.enabled).toBe(false);
    expect(harness.candidates.takeReady("local", NOW)).toEqual([]);
  });

  it("coordination_failures_are_separate_from_permission", async () => {
    const harness = createController();
    harness.claims.coordination = { state: "unavailable", reason: "quota-exceeded" };
    harness.controller.connect();
    await harness.controller.refreshAvailability();
    expect(harness.controller.snapshot.availability.permission).toBe("granted");
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "unavailable", reason: "quota-exceeded" });
    harness.controller.receiveSocketEvent("local", unreadEvent());
    expect(harness.created).toHaveLength(0);
  });

  it("post_commit_rewrite_failure_reports_coordination_unavailable", async () => {
    const harness = createController();
    await prepare(harness);
    harness.claims.commitBeforeResolve = true;
    harness.claims.blockedFailure = "quota-exceeded";
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    const identity = '["local","catalog-a","session-1","/repo",1]';
    expect(harness.claims.records.get(identity)).toEqual({
      disposition: "displayed",
      claimedAt: NOW,
      machineId: "local",
      completionOrder: 1,
    });

    harness.clock.advance(ALERT_DELIVERY_HORIZON_MS + 1);
    harness.claims.releaseClaim();
    await flush();

    expect(harness.claims.blockedCalls).toEqual([{ identity, claimedAt: NOW }]);
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "unavailable", reason: "quota-exceeded" });
    expect(harness.controller.snapshot.availability.permission).toBe("granted");
    expect(harness.claims.records.get(identity)).toEqual({
      disposition: "displayed",
      claimedAt: NOW,
      machineId: "local",
      completionOrder: 1,
    });
    expect(harness.created).toHaveLength(0);
    harness.controller.receiveSocketEvent("local", unreadEvent({
      catalogRevision: 2,
      unread: { sessionId: "session-1", cwd: "/repo", completionOrder: 2, completedAt: new Date(harness.clock.now()).toISOString() },
    }));
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.created).toHaveLength(0);
    harness.controller.dispose();
  });

  it("test_notification_rechecks_passive_coordination_failure", async () => {
    const onChange = vi.fn();
    const harness = createController({ onChange });
    await prepare(harness);
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "available" });
    harness.claims.coordination = { state: "unavailable", reason: "open-failed" };

    expect(await harness.controller.sendTestNotification()).toBe("blocked");
    expect(harness.created).toHaveLength(0);
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
    expect(harness.controller.snapshot.testResult).toBe("blocked");
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "unavailable", reason: "open-failed" });
    expect(harness.controller.snapshot.availability.permission).toBe("granted");
    expect(onChange).toHaveBeenLastCalledWith(harness.controller.snapshot);

    harness.claims.coordination = { state: "available" };
    harness.claims.deferPrune = true;
    const refreshing = harness.controller.refreshAvailability();
    await flush();
    expect(harness.controller.snapshot.availability.coordination).toEqual({ state: "checking" });
    expect(await harness.controller.sendTestNotification()).toBe("blocked");
    expect(harness.created).toHaveLength(0);
    harness.claims.releasePrune();
    await refreshing;
    expect(await harness.controller.sendTestNotification()).toBe("constructed");
    expect(harness.created).toHaveLength(1);
    harness.controller.dispose();
  });

  it("notification_errors_are_contained_and_recorded", async () => {
    const throwing = createController({
      notification: {
        permission: () => "granted",
        requestPermission: () => Promise.resolve("granted"),
        create: () => { throw new Error("constructor failed"); },
      },
    });
    await prepare(throwing);
    throwing.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(throwing.controller.snapshot.availability.operationError).toBe("notification-failed");
    expect(throwing.claims.blockedCalls).toHaveLength(1);
    expect(throwing.created).toHaveLength(0);

    const erroredHandle = handle();
    const errored = createController({ notification: {
      permission: () => "granted",
      requestPermission: () => Promise.resolve("granted"),
      create: () => erroredHandle,
    } });
    await prepare(errored);
    errored.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    erroredHandle.onerror?.(new Event("error"));
    await flush();
    expect(errored.controller.snapshot.availability.operationError).toBe("notification-failed");
  });

  it("test_notification_is_explicit_and_content_limited", async () => {
    const focused = vi.fn();
    const closed = vi.fn();
    const testHandle: BrowserNotificationHandle = { onclick: null, onclose: null, onerror: null, close: closed };
    const create = vi.fn(() => testHandle);
    const harness = createController({ focusWindow: focused, notification: {
      permission: () => "granted",
      requestPermission: () => Promise.resolve("granted"),
      create,
    } });
    await prepare(harness);
    expect(await harness.controller.sendTestNotification()).toBe("constructed");
    expect(create).toHaveBeenCalledWith("Test session — PI WEBUI", {
      body: "Session is idle",
      tag: "pi-webui:browser-notifications:test",
      renotify: false,
    });
    testHandle.onclick?.(new Event("click"));
    expect(focused).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
    expect(harness.claims.tryClaimCalls).toHaveLength(0);
  });

  it("inbox_and_transcript_content_never_enters_browser_alerts", async () => {
    const harness = createController();
    await prepare(harness);
    for (const unrelated of [
      { type: "notifications.inbox", message: "severity transcript" },
      { type: "notifications.summary", message: "extension text" },
      { type: "prompt", message: "prompt marker" },
      { type: "assistant.delta", message: "assistant response" },
      { type: "tool.end", output: "tool output" },
      { type: "command.output", output: "command output" },
      { type: "session.extensionEntry", text: "extension text" },
    ]) harness.controller.receiveSocketEvent("local", unrelated);
    harness.controller.receiveSocketEvent("local", { ...unreadEvent(), extra: "forbidden marker" });
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    expect(harness.payloads[0]?.title).toBe("Session name — Project name");
    expect(harness.payloads[0]?.options.body).toBe("Session is idle");
    expect(JSON.stringify(harness.payloads)).not.toContain("forbidden marker");
  });

  it("dispose_cancels_pending_work_and_removes_listeners", async () => {
    const channel = new TestBroadcastChannel();
    const clock = new TestClock();
    let queryId = 0;
    const harness = createController({
      clock,
      createViewerChannel: (isViewing, onPreferenceChanged) => createBrowserNotificationViewerChannel({
        origin: "https://pi.example",
        createBroadcastChannel: () => channel,
        clock,
        createQueryId: () => `query-${String(++queryId)}`,
        isViewing,
        onPreferenceChanged,
      }),
    });
    harness.claims.now = () => clock.now();
    const addDocumentListener = vi.spyOn(harness.document, "addEventListener");
    const removeDocumentListener = vi.spyOn(harness.document, "removeEventListener");
    const addPageListener = vi.spyOn(harness.pageEvents, "addEventListener");
    const removePageListener = vi.spyOn(harness.pageEvents, "removeEventListener");
    await prepare(harness);
    harness.controller.connect();
    expect(harness.document.listeners.size).toBe(1);
    expect(harness.pageEvents.listeners.size).toBe(4);

    harness.controller.receiveSocketEvent("local", unreadEvent());
    clock.advance(250);
    await flush();
    expect(harness.created).toHaveLength(1);
    const ownedHandle = harness.created[0];
    if (ownedHandle === undefined) throw new Error("Expected an owned notification handle");
    const closeOwnedHandle = vi.spyOn(ownedHandle, "close");
    expect(ownedHandle.onclick).toBeTypeOf("function");
    expect(ownedHandle.onclose).toBeTypeOf("function");
    expect(ownedHandle.onerror).toBeTypeOf("function");

    harness.claims.commitBeforeResolve = true;
    harness.claims.deferBlocked = true;
    harness.controller.receiveSocketEvent("local", unreadEvent({
      catalogRevision: 2,
      unread: { sessionId: "session-1", cwd: "/repo", completionOrder: 2, completedAt: new Date(NOW).toISOString() },
    }));
    clock.advance(250);
    await flush();
    const lateIdentity = '["local","catalog-a","session-1","/repo",2]';
    const lateRecord = { disposition: "displayed", claimedAt: NOW + 500, machineId: "local", completionOrder: 2 };
    expect(harness.claims.records.get(lateIdentity)).toEqual(lateRecord);
    expect(harness.created).toHaveLength(1);

    harness.controller.receiveSocketEvent("local", unreadEvent({
      sessionId: "pending-viewer",
      catalogRevision: 3,
      unread: { sessionId: "pending-viewer", cwd: "/repo", completionOrder: 3, completedAt: new Date(NOW).toISOString() },
    }));
    harness.controller.receiveSocketEvent("local", unreadEvent({ catalogId: "catalog-b" }));
    const activeTimers = [...clock.timers.keys()];
    const clearsBeforeDispose = clock.clearTimeout.mock.calls.length;
    expect(activeTimers).toHaveLength(2);
    expect(harness.claims.tryClaimCalls).toHaveLength(2);

    harness.controller.dispose();
    harness.controller.dispose();
    expect(harness.document.listeners.size).toBe(0);
    expect(harness.pageEvents.listeners.size).toBe(0);
    expect(removeDocumentListener.mock.calls).toEqual(addDocumentListener.mock.calls);
    expect(removeDocumentListener).toHaveBeenCalledOnce();
    expect(removePageListener.mock.calls).toEqual(addPageListener.mock.calls);
    expect(removePageListener).toHaveBeenCalledTimes(4);
    expect(clock.timers.size).toBe(0);
    expect(clock.clearTimeout.mock.calls.slice(clearsBeforeDispose).map(([timer]) => timer).sort()).toEqual(activeTimers.sort());
    expect(channel.close).toHaveBeenCalledOnce();
    expect(channel.onmessage).toBeNull();
    expect(ownedHandle.onclick).toBeNull();
    expect(ownedHandle.onclose).toBeNull();
    expect(ownedHandle.onerror).toBeNull();
    expect(closeOwnedHandle).toHaveBeenCalledOnce();
    expect(harness.claims.close).not.toHaveBeenCalled();
    harness.candidates.acceptSnapshot({ ...EPOCH, catalogId: "catalog-b" });
    expect(harness.candidates.takeReady("local", clock.now())).toEqual([]);

    channel.receive({ kind: "viewer-reply", queryId: "query-3", viewing: true });
    clock.advance(30_000);
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(2);
    expect(harness.created).toHaveLength(1);
    expect(harness.claims.records.has('["local","catalog-a","pending-viewer","/repo",3]')).toBe(false);

    harness.claims.releaseClaim();
    await flush();
    expect(harness.claims.blockedCalls).toEqual([{ identity: lateIdentity, claimedAt: NOW + 500 }]);
    expect(harness.claims.records.get(lateIdentity)).toEqual({ ...lateRecord, disposition: "blocked" });
    expect(harness.claims.close).not.toHaveBeenCalled();
    harness.claims.releaseBlocked();
    await flush();
    expect(harness.claims.close).toHaveBeenCalledOnce();
    expect(harness.claims.records.size).toBe(2);
    expect(harness.created).toHaveLength(1);
  });

  it("disable_before_claim_commit_retains_blocked_record", async () => {
    const harness = createController();
    await prepare(harness);
    harness.claims.commitBeforeResolve = true;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    const identity = browserCompletionIdentity({
      machineId: "local",
      catalogId: "catalog-a",
      sessionId: "session-1",
      workspacePath: "/repo",
      completionOrder: 1,
    });
    expect(harness.claims.records.get(identity)?.disposition).toBe("displayed");
    await harness.controller.setEnabled(false);
    harness.claims.releaseClaim();
    await flush();
    expect(harness.created).toHaveLength(0);
    expect(harness.claims.records.get(identity)?.disposition).toBe("blocked");
    harness.preferences.preference = { version: 1, enabled: true };
    await harness.controller.setEnabled(true);
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.created).toHaveLength(0);
  });

  it("fresh_gate_read_blocks_even_before_storage_event", async () => {
    const admission = createController();
    await prepare(admission);
    admission.preferences.preference = { version: 1, enabled: false };
    admission.controller.receiveSocketEvent("local", unreadEvent());
    expect(admission.claims.tryClaimCalls).toHaveLength(0);

    const validation = createController();
    validation.controller.connect();
    validation.controller.setCapability("local", "unknown");
    await validation.controller.refreshAvailability();
    validation.controller.receiveSocketEvent("local", unreadEvent());
    validation.preferences.preference = { version: 1, enabled: false };
    validation.controller.acceptSnapshot(EPOCH);
    await flush();
    expect(validation.claims.tryClaimCalls).toHaveLength(0);

    const preclaim = createController();
    await prepare(preclaim);
    preclaim.viewer.pending = true;
    preclaim.controller.receiveSocketEvent("local", unreadEvent());
    preclaim.preferences.preference = { version: 1, enabled: false };
    preclaim.viewer.resolve("not-viewing");
    await flush();
    expect(preclaim.claims.tryClaimCalls).toHaveLength(0);

    const postcommit = createController();
    await prepare(postcommit);
    postcommit.claims.commitBeforeResolve = true;
    postcommit.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    postcommit.preferences.preference = { version: 1, enabled: false };
    postcommit.claims.releaseClaim();
    await flush();
    const identity = browserCompletionIdentity({
      machineId: "local",
      catalogId: "catalog-a",
      sessionId: "session-1",
      workspacePath: "/repo",
      completionOrder: 1,
    });
    expect(postcommit.created).toHaveLength(0);
    expect(postcommit.claims.records.get(identity)?.disposition).toBe("blocked");
  });

  it("suspension_between_validation_and_transaction", async () => {
    const harness = createController();
    await prepare(harness);
    harness.claims.delayClaim = true;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    expect(harness.claims.tryClaimCalls).toHaveLength(1);
    harness.clock.advance(ALERT_DELIVERY_HORIZON_MS + 1);
    harness.claims.releaseClaim();
    await flush();
    expect(harness.created).toHaveLength(0);
    expect(harness.claims.records.size).toBe(0);
  });

  it("suspension_between_commit_and_construction", async () => {
    const harness = createController();
    await prepare(harness);
    harness.claims.commitBeforeResolve = true;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    harness.clock.advance(ALERT_DELIVERY_HORIZON_MS + 1);
    harness.claims.releaseClaim();
    await flush();
    const identity = browserCompletionIdentity({
      machineId: "local",
      catalogId: "catalog-a",
      sessionId: "session-1",
      workspacePath: "/repo",
      completionOrder: 1,
    });
    expect(harness.created).toHaveLength(0);
    expect(harness.claims.records.get(identity)?.disposition).toBe("blocked");
    expect(harness.claims.records.get(identity)?.claimedAt).toBe(NOW);
  });

  it("suspension_across_pruning_and_resume", async () => {
    const harness = createController();
    await prepare(harness);
    harness.claims.delayClaim = true;
    harness.controller.receiveSocketEvent("local", unreadEvent());
    await flush();
    const identity = browserCompletionIdentity({
      machineId: "local",
      catalogId: "catalog-a",
      sessionId: "session-1",
      workspacePath: "/repo",
      completionOrder: 1,
    });
    harness.claims.records.set(identity, {
      disposition: "displayed",
      claimedAt: NOW,
      machineId: "local",
      completionOrder: 1,
    });
    harness.clock.advance(CLAIM_RETENTION_MS + 1);
    expect(await harness.claims.prune()).toEqual({ ok: true, removed: 1 });
    expect(harness.claims.records.has(identity)).toBe(false);
    harness.claims.releaseClaim();
    await flush();
    expect(harness.created).toHaveLength(0);
    expect(harness.claims.records.has(identity)).toBe(false);
  });
  it("daemon_clock_boundaries_are_exact", async () => {
    const harness = createController();
    await prepare(harness);
    const cases = [
      [ALERT_DELIVERY_HORIZON_MS, true],
      [ALERT_DELIVERY_HORIZON_MS + 1, false],
      [-300_000, true],
      [-300_001, false],
    ] as const;
    for (const [offset, eligible] of cases) {
      const order = harness.claims.tryClaimCalls.length + 1;
      harness.controller.receiveSocketEvent("local", unreadEvent({
        catalogRevision: order,
        unread: {
          sessionId: "session-1",
          cwd: "/repo",
          completionOrder: order,
          completedAt: new Date(NOW - offset).toISOString(),
        },
      }));
      await flush();
      expect(harness.created).toHaveLength(eligible ? order : order - 1);
    }
  });
});
