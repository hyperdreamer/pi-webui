import { parseSessionUnreadEvent } from "../api/parsers";
import type { SessionUnreadCapabilityState } from "../sessionUnread";
import {
  browserCompletionIdentity,
  createBrowserNotificationCandidate,
  evaluateBrowserNotificationTime,
  type BrowserAlertSessionIdentity,
  type BrowserCompletionCandidate,
  type BrowserNotificationAlertEpoch,
  type BrowserNotificationCandidate,
  BrowserNotificationCandidates,
} from "./completionCandidates";
import {
  type BrowserNotificationClaimGateResult,
  type BrowserNotificationClaimRecord,
  type BrowserNotificationClaimResult,
  type BrowserNotificationClaimStore,
  type BrowserNotificationCoordinationFailure,
  type BrowserNotificationCoordinationState,
} from "./claimStore";
import {
  BROWSER_NOTIFICATION_PREFERENCE_KEY,
  type BrowserNotificationPreference,
  type BrowserNotificationPreferenceFailure,
  type BrowserNotificationPreferenceResult,
  type BrowserNotificationPreferenceStore,
} from "./preferences";
import {
  type BrowserNotificationClock,
  type BrowserNotificationViewerChannel,
  type BrowserNotificationViewerResult,
} from "./viewerQueryChannel";
import {
  formatBrowserNotificationPayload,
  type BrowserNotificationNames,
} from "./payload";

export interface BrowserNotificationHandle {
  onclick: ((event: Event) => void) | null;
  onclose: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export interface BrowserNotificationApi {
  permission(): NotificationPermission | undefined;
  requestPermission(): Promise<NotificationPermission>;
  create(title: string, options: {
    body: string;
    tag: string;
    renotify: false;
  }): BrowserNotificationHandle;
}

export interface BrowserNotificationDocument {
  readonly visibilityState: DocumentVisibilityState;
  hasFocus(): boolean;
  addEventListener(type: "visibilitychange", listener: EventListener): void;
  removeEventListener(type: "visibilitychange", listener: EventListener): void;
}

export interface BrowserNotificationPageEvents {
  addEventListener(
    type: "storage" | "pageshow" | "pagehide" | "beforeunload",
    listener: EventListener,
  ): void;
  removeEventListener(
    type: "storage" | "pageshow" | "pagehide" | "beforeunload",
    listener: EventListener,
  ): void;
}

export interface BrowserNotificationAvailability {
  readonly notificationApi: "supported" | "unsupported";
  readonly secureContext: boolean;
  readonly permission: NotificationPermission | null;
  readonly preferenceStorage:
    | { readonly state: "available" }
    | { readonly state: "unavailable"; readonly reason: BrowserNotificationPreferenceFailure };
  readonly coordination: BrowserNotificationCoordinationState;
  readonly viewerSuppression: "available" | "unavailable";
  readonly operationError:
    | null
    | "permission-request-failed"
    | "notification-failed"
    | "navigation-failed";
}

export interface BrowserNotificationControllerSnapshot {
  readonly preference: BrowserNotificationPreference;
  readonly availability: BrowserNotificationAvailability;
  readonly enabling: boolean;
  readonly testing: boolean;
  readonly testResult: "idle" | "constructed" | "blocked" | "failed";
}

export type BrowserNotificationTestResult = "constructed" | "blocked" | "failed";

export interface BrowserNotificationControllerPort {
  readonly snapshot: BrowserNotificationControllerSnapshot;
  connect(): void;
  receiveSocketEvent(machineId: string, event: unknown): void;
  acceptSnapshot(epoch: BrowserNotificationAlertEpoch): void;
  setCapability(machineId: string, capability: SessionUnreadCapabilityState): void;
  retainMachines(machineIds: ReadonlySet<string>): void;
  setEnabled(enabled: boolean): Promise<void>;
  refreshAvailability(): Promise<void>;
  sendTestNotification(): Promise<BrowserNotificationTestResult>;
  dispose(): void;
}

export interface BrowserNotificationControllerOptions {
  readonly preferences: BrowserNotificationPreferenceStore;
  readonly candidates: BrowserNotificationCandidates;
  readonly claims: BrowserNotificationClaimStore;
  readonly createViewerChannel: (
    isViewing: (identity: BrowserAlertSessionIdentity) => boolean,
    onPreferenceChanged: () => void,
  ) => BrowserNotificationViewerChannel;
  readonly notification: BrowserNotificationApi | undefined;
  readonly isSecureContext: () => boolean;
  readonly document: BrowserNotificationDocument;
  readonly pageEvents: BrowserNotificationPageEvents;
  readonly clock: BrowserNotificationClock;
  readonly isActiveChat: (identity: BrowserAlertSessionIdentity) => boolean;
  readonly resolveNames: (identity: BrowserAlertSessionIdentity) => BrowserNotificationNames;
  readonly focusWindow: () => void;
  readonly navigate: (identity: BrowserAlertSessionIdentity) => Promise<void>;
  readonly onChange: (snapshot: BrowserNotificationControllerSnapshot) => void;
}

interface DeliveryWork {
  readonly identity: string;
  readonly candidate: BrowserCompletionCandidate;
  readonly generation: number;
  readonly machineGeneration: number;
  abortController: AbortController | undefined;
}

interface OwnedHandle {
  readonly handle: BrowserNotificationHandle;
  readonly test: boolean;
  readonly candidate: BrowserCompletionCandidate | undefined;
  readonly claim: BrowserNotificationClaimRecord | undefined;
  readonly work: DeliveryWork | undefined;
}

export class BrowserNotificationController implements BrowserNotificationControllerPort {
  private connected = false;
  private disposed = false;
  private closing = false;
  private generation = 0;
  private readonly machineGenerations = new Map<string, number>();
  private retainedMachineIds: ReadonlySet<string> | undefined;
  private viewerChannel: BrowserNotificationViewerChannel | undefined;
  private expiryTimer: number | undefined;
  private readonly queued = new Map<string, BrowserCompletionCandidate>();
  private readonly coordinationPending = new Map<string, BrowserCompletionCandidate>();
  private readonly work = new Map<string, DeliveryWork>();
  private readonly ownedHandles = new Set<OwnedHandle>();
  private readonly claimOperations = new Set<Promise<void>>();
  private preference: BrowserNotificationPreference = { version: 1, enabled: false };
  private preferenceStorage: BrowserNotificationAvailability["preferenceStorage"] = { state: "available" };
  private preferenceReadable = false;
  private failedPreferenceWrite = false;
  private coordination: BrowserNotificationCoordinationState = { state: "checking" };
  private notificationPermission: NotificationPermission | null = null;
  private notificationApi: "supported" | "unsupported";
  private secureContext = false;
  private viewerSuppression: "available" | "unavailable" = "unavailable";
  private operationError: BrowserNotificationAvailability["operationError"] = null;
  private enabling = false;
  private testing = false;
  private testResult: BrowserNotificationControllerSnapshot["testResult"] = "idle";

  private readonly onVisibilityChange = (): void => {
    void this.refreshAvailabilitySafely();
  };

  private readonly onStorage = (event: Event): void => {
    const key = "key" in event && (typeof event.key === "string" || event.key === null) ? event.key : null;
    if (key !== null && key !== BROWSER_NOTIFICATION_PREFERENCE_KEY) return;
    void this.refreshAvailabilitySafely();
  };

  private readonly onPageHide = (): void => {
    if (this.disposed) return;
    this.closing = true;
    this.viewerChannel?.setClosing(true);
    this.viewerChannel?.close();
    this.viewerChannel = undefined;
    this.generation += 1;
    this.invalidatePendingQueries();
    this.emitChange();
  };

  private readonly onBeforeUnload = (): void => {
    if (this.disposed) return;
    this.closing = true;
    this.viewerChannel?.setClosing(true);
    this.generation += 1;
    this.invalidatePendingQueries();
    this.emitChange();
  };

  private readonly onPageShow = (event: Event): void => {
    if (this.disposed) return;
    const persisted = "persisted" in event && event.persisted === true;
    if (persisted) {
      this.closing = false;
      this.createViewerChannel();
    }
    this.expireQueues();
    void this.refreshAvailabilitySafely();
  };

  constructor(private readonly options: BrowserNotificationControllerOptions) {
    this.notificationApi = options.notification === undefined ? "unsupported" : "supported";
  }

  get snapshot(): BrowserNotificationControllerSnapshot {
    return {
      preference: this.preference,
      availability: {
        notificationApi: this.notificationApi,
        secureContext: this.secureContext,
        permission: this.notificationPermission,
        preferenceStorage: this.preferenceStorage,
        coordination: this.coordination,
        viewerSuppression: this.viewerSuppression,
        operationError: this.operationError,
      },
      enabling: this.enabling,
      testing: this.testing,
      testResult: this.testResult,
    };
  }

  connect(): void {
    if (this.disposed || this.connected) return;
    this.connected = true;
    this.closing = false;
    this.readPreference();
    this.readBrowserAvailability();
    this.createViewerChannel();
    this.installListeners();
    this.emitChange();
    void this.refreshAvailabilitySafely();
  }

  receiveSocketEvent(machineId: string, event: unknown): void {
    if (!this.connected || this.disposed || this.closing) return;

    let unreadEvent: ReturnType<typeof parseSessionUnreadEvent>;
    try {
      unreadEvent = parseSessionUnreadEvent(event);
    } catch {
      return;
    }

    if (!this.readPreferenceGate()) return;
    this.readBrowserAvailability();
    this.expireQueues();
    if (!this.browserDeliveryAvailabilityReady()
      || this.coordination.state === "unavailable"
      || !this.machineCanReceive(machineId)) return;

    let candidate: BrowserNotificationCandidate;
    try {
      candidate = createBrowserNotificationCandidate(machineId, unreadEvent, this.options.clock.now());
    } catch {
      return;
    }
    if (candidate.kind === "removal") return;

    const identity = browserCompletionIdentity(candidate);
    if (this.queued.has(identity)
      || this.coordinationPending.has(identity)
      || this.work.has(identity)) return;

    const admission = this.options.candidates.admit(candidate, this.options.clock.now());
    if (admission.kind === "discarded") return;
    if (admission.kind === "queued" && admission.evicted !== null) {
      this.queued.delete(browserCompletionIdentity(admission.evicted));
    }

    if (admission.kind === "queued") {
      this.queued.set(identity, candidate);
      this.scheduleExpiry();
      return;
    }

    if (this.coordination.state === "checking") {
      this.coordinationPending.set(identity, candidate);
      this.scheduleExpiry();
      return;
    }
    if (!this.deliveryAvailabilityReady()) return;
    this.startWork(candidate);
  }

  acceptSnapshot(epoch: BrowserNotificationAlertEpoch): void {
    if (this.disposed) return;
    this.expireQueues();
    this.options.candidates.acceptSnapshot(epoch);
    this.drainReady(epoch.machineId);
  }

  setCapability(machineId: string, capability: SessionUnreadCapabilityState): void {
    if (this.disposed) return;
    this.options.candidates.setCapability(machineId, capability);
    if (capability === "unsupported") {
      this.invalidateMachine(machineId, true);
      return;
    }
    if (capability === "supported") this.drainReady(machineId);
  }

  retainMachines(machineIds: ReadonlySet<string>): void {
    if (this.disposed) return;
    const previous = this.retainedMachineIds;
    this.retainedMachineIds = new Set(machineIds);
    this.options.candidates.retainMachines(this.retainedMachineIds);
    if (previous !== undefined) {
      for (const machineId of previous) {
        if (!this.retainedMachineIds.has(machineId)) this.invalidateMachine(machineId, true);
      }
    }
    for (const [machineId] of this.machineGenerations) {
      if (!this.retainedMachineIds.has(machineId)) this.invalidateMachine(machineId, true);
    }
    for (const candidate of this.queued.values()) {
      if (!this.retainedMachineIds.has(candidate.machineId)) this.invalidateMachine(candidate.machineId, true);
    }
    for (const candidate of this.coordinationPending.values()) {
      if (!this.retainedMachineIds.has(candidate.machineId)) this.invalidateMachine(candidate.machineId, true);
    }
    for (const work of this.work.values()) {
      if (!this.retainedMachineIds.has(work.candidate.machineId)) this.invalidateMachine(work.candidate.machineId, true);
    }
    this.scheduleExpiry();
  }

  setEnabled(enabled: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (!enabled) {
      this.invalidateDelivery(true);
      this.enabling = false;
      const preferenceWrite = this.writePreference(false, true);
      if (preferenceWrite.ok) this.viewerChannel?.publishPreferenceChanged(false);
      this.emitChange();
      return Promise.resolve();
    }

    this.invalidateDelivery(true);
    this.enabling = true;
    this.operationError = null;
    const actionGeneration = ++this.generation;
    this.readPreference();
    this.readBrowserAvailability();

    if (!this.canAttemptEnable()) {
      this.enabling = false;
      this.writePreference(false, true);
      this.emitChange();
      return Promise.resolve();
    }

    const notification = this.options.notification;
    if (notification === undefined) {
      this.enabling = false;
      this.writePreference(false, true);
      this.emitChange();
      return Promise.resolve();
    }

    const permission = this.notificationPermission;
    if (!isPermission(permission)) {
      this.enabling = false;
      this.writePreference(false, true);
      this.emitChange();
      return Promise.resolve();
    }
    let permissionResult: NotificationPermission | Promise<NotificationPermission>;
    try {
      permissionResult = permission === "default"
        ? notification.requestPermission()
        : permission;
    } catch {
      this.enabling = false;
      this.operationError = "permission-request-failed";
      this.writePreference(false, true);
      this.emitChange();
      return Promise.resolve();
    }

    if (permissionResult instanceof Promise) {
      return permissionResult.then(
        (permission) => this.finishEnable(actionGeneration, permission),
        () => {
          if (this.disposed || this.generation !== actionGeneration) return;
          this.enabling = false;
          this.operationError = "permission-request-failed";
          this.writePreference(false, true);
          this.emitChange();
        },
      ).then(() => undefined);
    }
    return this.finishEnable(actionGeneration, permissionResult);
  }

  async refreshAvailability(): Promise<void> {
    if (this.disposed) return;
    this.readPreference();
    this.readBrowserAvailability();

    if (this.preference.enabled && this.notificationPermission !== "granted") {
      this.writePreference(false, false);
      this.invalidateDelivery(true);
    } else if (!this.preference.enabled) {
      this.options.candidates.clearPending();
      this.clearQueued();
    }

    this.expireQueues();
    const refreshGeneration = this.generation;
    let opened: BrowserNotificationCoordinationState;
    try {
      opened = await this.options.claims.open();
    } catch {
      opened = { state: "unavailable", reason: "open-failed" };
    }
    if (this.generation !== refreshGeneration) return;
    if (opened.state !== "available") {
      this.coordination = opened;
      this.emitChange();
      return;
    }

    this.coordination = { state: "checking" };
    this.emitChange();

    let pruned: Awaited<ReturnType<BrowserNotificationClaimStore["prune"]>>;
    try {
      pruned = await this.options.claims.prune();
    } catch {
      pruned = { ok: false, reason: "write-failed" };
    }
    if (this.generation !== refreshGeneration) return;
    if (pruned.ok) {
      this.coordination = { state: "available" };
      this.drainAllReady();
    } else {
      this.coordination = { state: "unavailable", reason: pruned.reason };
    }
    this.emitChange();
  }

  async sendTestNotification(): Promise<BrowserNotificationTestResult> {
    await Promise.resolve();
    if (this.disposed || this.testing) return "blocked";
    this.testing = true;
    this.testResult = "idle";
    this.readPreference();
    this.readBrowserAvailability();
    const coordination = this.options.claims.coordination;
    if (coordination.state !== "available") this.coordination = coordination;
    if (!this.preference.enabled || !this.deliveryAvailabilityReady()) {
      this.testing = false;
      this.testResult = "blocked";
      this.emitChange();
      return "blocked";
    }

    const notification = this.options.notification;
    if (notification === undefined) {
      this.testing = false;
      this.testResult = "blocked";
      this.emitChange();
      return "blocked";
    }

    const payload = {
      body: "Session is idle",
      tag: "pi-webui:browser-notifications:test",
      renotify: false as const,
    };
    try {
      const handle = notification.create("Test session — PI WEBUI", payload);
      this.testing = false;
      this.testResult = "constructed";
      this.ownHandle({ handle, test: true, candidate: undefined, claim: undefined, work: undefined });
      this.emitChange();
      return "constructed";
    } catch {
      this.testing = false;
      this.testResult = "failed";
      this.operationError = "notification-failed";
      this.emitChange();
      return "failed";
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.connected = false;
    this.closing = true;
    this.generation += 1;
    this.options.candidates.clearPending();
    this.clearQueued();
    this.cancelAllQueries();
    this.clearExpiryTimer();
    this.removeListeners();
    this.viewerChannel?.setClosing(true);
    this.viewerChannel?.close();
    this.viewerChannel = undefined;
    for (const owned of [...this.ownedHandles]) {
      owned.handle.onclick = null;
      owned.handle.onclose = null;
      owned.handle.onerror = null;
      try { owned.handle.close(); } catch { /* A disposed alert cannot affect the controller. */ }
      this.ownedHandles.delete(owned);
    }
    this.closeStoreWhenSettled();
  }

  private finishEnable(actionGeneration: number, permission: NotificationPermission): Promise<void> {
    if (this.disposed || this.generation !== actionGeneration) return Promise.resolve();
    this.notificationPermission = isPermission(permission) ? permission : null;
    if (permission !== "granted") {
      this.enabling = false;
      this.writePreference(false, true);
      this.emitChange();
      return Promise.resolve();
    }
    this.enabling = false;
    const preferenceWrite = this.writePreference(true, true);
    if (preferenceWrite.ok) this.viewerChannel?.publishPreferenceChanged(true);
    this.emitChange();
    return this.refreshAvailability();
  }

  private canAttemptEnable(): boolean {
    return this.options.notification !== undefined
      && this.secureContext
      && this.notificationPermission !== null
      && this.preferenceReadable;
  }

  private createViewerChannel(): void {
    try {
      const channel = this.options.createViewerChannel(
        (identity) => this.isViewing(identity),
        () => { void this.refreshAvailabilitySafely(); },
      );
      this.viewerChannel = channel;
      this.viewerSuppression = channel.availability;
    } catch {
      this.viewerChannel = undefined;
      this.viewerSuppression = "unavailable";
    }
  }

  private installListeners(): void {
    this.options.document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.options.pageEvents.addEventListener("storage", this.onStorage);
    this.options.pageEvents.addEventListener("pageshow", this.onPageShow);
    this.options.pageEvents.addEventListener("pagehide", this.onPageHide);
    this.options.pageEvents.addEventListener("beforeunload", this.onBeforeUnload);
  }

  private removeListeners(): void {
    this.options.document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.options.pageEvents.removeEventListener("storage", this.onStorage);
    this.options.pageEvents.removeEventListener("pageshow", this.onPageShow);
    this.options.pageEvents.removeEventListener("pagehide", this.onPageHide);
    this.options.pageEvents.removeEventListener("beforeunload", this.onBeforeUnload);
  }

  private readPreference(): BrowserNotificationPreferenceResult {
    let result: BrowserNotificationPreferenceResult;
    try {
      result = this.options.preferences.read();
    } catch {
      result = {
        ok: false,
        reason: "read-failed",
        preference: { version: 1, enabled: false },
      };
    }
    const previousEnabled = this.preference.enabled;
    this.preferenceReadable = result.ok;
    if (result.ok) {
      this.preferenceStorage = this.failedPreferenceWrite
        ? { state: "unavailable", reason: "write-failed" }
        : { state: "available" };
      this.preference = this.failedPreferenceWrite
        ? { version: 1, enabled: false }
        : result.preference;
    } else {
      this.preferenceReadable = false;
      this.preferenceStorage = { state: "unavailable", reason: result.reason };
      this.preference = { version: 1, enabled: false };
    }
    if (previousEnabled && !this.preference.enabled) this.invalidateDelivery(true);
    this.emitChange();
    return result;
  }

  private readPreferenceGate(): boolean {
    this.readPreference();
    return this.preference.enabled;
  }

  private writePreference(enabled: boolean, explicit: boolean): BrowserNotificationPreferenceResult {
    let result: BrowserNotificationPreferenceResult;
    try {
      result = this.options.preferences.write(enabled);
    } catch {
      result = {
        ok: false,
        reason: "write-failed",
        preference: { version: 1, enabled: false },
      };
    }
    if (result.ok) {
      if (explicit) this.failedPreferenceWrite = false;
      this.preferenceStorage = { state: "available" };
      this.preference = result.preference;
    } else {
      this.failedPreferenceWrite = true;
      this.preferenceStorage = { state: "unavailable", reason: result.reason };
      this.preference = { version: 1, enabled: false };
    }
    if (!enabled) this.preference = { version: 1, enabled: false };
    this.emitChange();
    return result;
  }

  private readBrowserAvailability(): void {
    this.notificationApi = this.options.notification === undefined ? "unsupported" : "supported";
    try {
      this.secureContext = this.options.isSecureContext();
    } catch {
      this.secureContext = false;
    }
    this.notificationPermission = this.readPermission();
    if (this.viewerChannel !== undefined) this.viewerSuppression = this.viewerChannel.availability;
    this.emitChange();
  }

  private readPermission(): NotificationPermission | null {
    const notification = this.options.notification;
    if (notification === undefined) return null;
    try {
      const permission = notification.permission();
      return isPermission(permission) ? permission : null;
    } catch {
      return null;
    }
  }

  private browserDeliveryAvailabilityReady(): boolean {
    return this.notificationApi === "supported"
      && this.secureContext
      && this.notificationPermission === "granted"
      && this.preferenceStorage.state === "available"
      && this.preferenceReadable;
  }

  private deliveryAvailabilityReady(): boolean {
    return this.browserDeliveryAvailabilityReady()
      && this.coordination.state === "available";
  }

  private machineCanReceive(machineId: string): boolean {
    return (this.retainedMachineIds === undefined || this.retainedMachineIds.has(machineId))
      && this.options.candidates.capability(machineId) !== "unsupported";
  }

  private isViewing(identity: BrowserAlertSessionIdentity): boolean {
    if (this.disposed || !this.connected || this.closing) return false;
    if (!this.readPreferenceGate()) return false;
    try {
      if (this.options.document.visibilityState !== "visible") return false;
      if (!this.options.document.hasFocus()) return false;
      return this.options.isActiveChat(identity);
    } catch {
      return false;
    }
  }

  private drainReady(machineId: string): void {
    this.expireQueues();
    if (!this.deliveryAvailabilityReady()) return;
    const ready = this.options.candidates.takeReady(machineId, this.options.clock.now());
    for (const candidate of ready) {
      const identity = browserCompletionIdentity(candidate);
      this.queued.delete(identity);
      if (!this.work.has(identity)) this.startWork(candidate);
    }
    this.scheduleExpiry();
  }

  private drainAllReady(): void {
    if (!this.deliveryAvailabilityReady()) return;
    const machineIds = new Set<string>();
    for (const candidate of this.queued.values()) machineIds.add(candidate.machineId);
    for (const machineId of machineIds) this.drainReady(machineId);
    this.drainCoordinationPending();
  }

  private drainCoordinationPending(): void {
    const now = this.options.clock.now();
    for (const [identity, candidate] of this.coordinationPending) {
      if (now >= candidate.expiresAt) {
        this.coordinationPending.delete(identity);
        continue;
      }
      this.coordinationPending.delete(identity);
      if (!this.work.has(identity)) this.startWork(candidate);
    }
    this.scheduleExpiry();
  }

  private startWork(candidate: BrowserCompletionCandidate): void {
    const identity = browserCompletionIdentity(candidate);
    const work: DeliveryWork = {
      identity,
      candidate,
      generation: this.generation,
      machineGeneration: this.machineGeneration(candidate.machineId),
      abortController: undefined,
    };
    this.work.set(identity, work);
    const operation = this.processWork(work).catch(() => {
      this.finishWork(work);
    });
    this.claimOperations.add(operation);
    void operation.then(() => {
      this.claimOperations.delete(operation);
      this.closeStoreWhenSettled();
    });
  }

  private async processWork(work: DeliveryWork): Promise<void> {
    if (!this.validateWork(work)) {
      this.finishWork(work);
      return;
    }

    const abortController = new AbortController();
    work.abortController = abortController;
    let viewerResult: BrowserNotificationViewerResult;
    try {
      viewerResult = this.viewerChannel === undefined
        ? "not-viewing"
        : await this.viewerChannel.query(work.candidate, abortController.signal);
    } catch {
      viewerResult = "not-viewing";
    }
    work.abortController = undefined;
    if (this.viewerChannel !== undefined) this.viewerSuppression = this.viewerChannel.availability;
    if (viewerResult === "cancelled" || !this.validateWork(work)) {
      this.finishWork(work);
      return;
    }
    if (!this.readPreferenceGate() || !this.timeIsValid(work.candidate)) {
      this.finishWork(work);
      return;
    }

    const disposition = viewerResult === "viewing" ? "suppressed" : "displayed";
    if (!this.claimGateAvailable(work)) {
      this.finishWork(work);
      return;
    }
    const claim = await this.tryClaim(work, disposition);
    if (claim.kind === "unavailable") this.reportCoordinationFailure(claim.reason);
    if (claim.kind !== "claimed") {
      this.finishWork(work);
      return;
    }
    if (disposition === "suppressed") {
      this.finishWork(work);
      return;
    }

    let names: BrowserNotificationNames;
    try {
      names = this.options.resolveNames(work.candidate);
    } catch {
      names = { sessionName: undefined, projectName: undefined };
    }
    if (!this.canConstruct(work)) {
      await this.markBlocked(work, claim.record);
      this.finishWork(work);
      return;
    }

    const payload = formatBrowserNotificationPayload(work.candidate, names);
    try {
      const notification = this.options.notification;
      if (notification === undefined) throw new Error("Notification unavailable");
      const handle = notification.create(payload.title, {
        body: payload.body,
        tag: payload.tag,
        renotify: payload.renotify,
      });
      this.ownHandle({ handle, test: false, candidate: work.candidate, claim: claim.record, work });
    } catch {
      this.operationError = "notification-failed";
      this.emitChange();
      await this.markBlocked(work, claim.record);
    }
    this.finishWork(work);
  }

  private validateWork(work: DeliveryWork): boolean {
    return this.isWorkCurrent(work)
      && this.readPreferenceGate()
      && this.timeIsValid(work.candidate)
      && this.machineCanReceive(work.candidate.machineId)
      && this.epochMatches(work.candidate);
  }

  private claimGateAvailable(work: DeliveryWork): boolean {
    return this.validateWork(work) && this.coordination.state === "available";
  }

  private transactionGate(work: DeliveryWork): BrowserNotificationClaimGateResult {
    if (!this.isWorkCurrent(work)) return { ok: false, reason: "cancelled" };
    const beforeReadGeneration = this.generation;
    if (!this.readPreferenceGate()) return { ok: false, reason: "disabled" };
    if (this.generation !== beforeReadGeneration || !this.isWorkCurrent(work)) {
      return { ok: false, reason: "cancelled" };
    }
    if (!this.machineCanReceive(work.candidate.machineId)) {
      return { ok: false, reason: this.retainedMachineIds?.has(work.candidate.machineId) === false ? "machine-removed" : "unsupported" };
    }
    if (!this.epochMatches(work.candidate)) return { ok: false, reason: "epoch-mismatch" };
    return { ok: true };
  }

  private async tryClaim(
    work: DeliveryWork,
    disposition: "displayed" | "suppressed",
  ): Promise<BrowserNotificationClaimResult> {
    try {
      const claimPromise = this.options.claims.tryClaim(
        work.candidate,
        disposition,
        () => this.transactionGate(work),
      );
      return await this.trackClaimOperation(claimPromise);
    } catch {
      return { kind: "unavailable", reason: "write-failed" };
    }
  }

  private async markBlocked(work: DeliveryWork, record: BrowserNotificationClaimRecord): Promise<void> {
    try {
      const result = await this.trackClaimOperation(
        this.options.claims.markBlocked(work.identity, record.claimedAt),
      );
      if (result.kind === "unavailable") this.reportCoordinationFailure(result.reason);
    } catch {
      this.reportCoordinationFailure("write-failed");
    }
  }

  private canConstruct(work: DeliveryWork): boolean {
    if (!this.isWorkCurrent(work)) return false;
    if (!this.readPreferenceGate()) return false;
    this.readBrowserAvailability();
    return this.deliveryAvailabilityReady()
      && this.epochMatches(work.candidate)
      && this.timeIsValid(work.candidate);
  }

  private ownHandle(owned: OwnedHandle): void {
    const { handle } = owned;
    this.ownedHandles.add(owned);
    handle.onclick = owned.test
      ? (event) => { this.handleTestClick(handle, event); }
      : (event) => { void this.handleNotificationClick(owned, event); };
    handle.onclose = () => {
      handle.onclick = null;
      handle.onclose = null;
      handle.onerror = null;
      this.ownedHandles.delete(owned);
    };
    handle.onerror = () => {
      if (owned.test) this.testResult = "failed";
      this.operationError = "notification-failed";
      this.emitChange();
      const work = owned.work;
      if (work !== undefined && owned.claim !== undefined) {
        void this.markBlocked(work, owned.claim).catch(() => undefined);
      }
    };
  }

  private handleTestClick(handle: BrowserNotificationHandle, event: Event): void {
    try { event.preventDefault(); } catch { /* Browser event boundary can be incomplete in tests. */ }
    try { this.options.focusWindow(); } catch { this.operationError = "navigation-failed"; }
    try { handle.close(); } catch { this.operationError = "navigation-failed"; }
    this.emitChange();
  }

  private async handleNotificationClick(owned: OwnedHandle, event: Event): Promise<void> {
    const identity = owned.candidate;
    if (identity === undefined) return;
    try { event.preventDefault(); } catch { this.operationError = "navigation-failed"; }
    try { this.options.focusWindow(); } catch { this.operationError = "navigation-failed"; }
    try { owned.handle.close(); } catch { this.operationError = "navigation-failed"; }
    try {
      await this.options.navigate({
        machineId: identity.machineId,
        sessionId: identity.sessionId,
        workspacePath: identity.workspacePath,
      });
    } catch {
      this.operationError = "navigation-failed";
    }
    try { owned.handle.close(); } catch { this.operationError = "navigation-failed"; }
    this.emitChange();
  }

  private isWorkCurrent(work: DeliveryWork): boolean {
    return !this.disposed
      && this.connected
      && !this.closing
      && this.work.get(work.identity) === work
      && this.generation === work.generation
      && this.machineGeneration(work.candidate.machineId) === work.machineGeneration;
  }

  private epochMatches(candidate: BrowserCompletionCandidate): boolean {
    const epoch = this.options.candidates.epoch(candidate.machineId);
    return epoch?.machineId === candidate.machineId && epoch.catalogId === candidate.catalogId;
  }

  private timeIsValid(candidate: BrowserCompletionCandidate): boolean {
    return evaluateBrowserNotificationTime(candidate, this.options.clock.now()).ok;
  }

  private machineGeneration(machineId: string): number {
    return this.machineGenerations.get(machineId) ?? 0;
  }

  private invalidateMachine(machineId: string, clearQueue: boolean): void {
    this.machineGenerations.set(machineId, this.machineGeneration(machineId) + 1);
    for (const [identity, work] of this.work) {
      if (work.candidate.machineId !== machineId) continue;
      work.abortController?.abort();
      this.work.delete(identity);
    }
    if (clearQueue) {
      for (const [identity, candidate] of this.queued) {
        if (candidate.machineId === machineId) this.queued.delete(identity);
      }
      for (const [identity, candidate] of this.coordinationPending) {
        if (candidate.machineId === machineId) this.coordinationPending.delete(identity);
      }
    }
    this.scheduleExpiry();
  }

  private invalidateDelivery(clearQueue: boolean): void {
    this.generation += 1;
    for (const [identity, work] of this.work) {
      work.abortController?.abort();
      this.work.delete(identity);
    }
    if (clearQueue) {
      this.options.candidates.clearPending();
      this.clearQueued();
    }
  }

  private invalidatePendingQueries(): void {
    for (const [identity, work] of this.work) {
      work.abortController?.abort();
      this.work.delete(identity);
    }
  }

  private cancelAllQueries(): void {
    this.invalidatePendingQueries();
  }

  private clearQueued(): void {
    this.queued.clear();
    this.coordinationPending.clear();
    this.clearExpiryTimer();
  }

  private expireQueues(): void {
    const now = this.options.clock.now();
    this.options.candidates.expire(now);
    for (const [identity, candidate] of this.queued) {
      if (now >= candidate.expiresAt) this.queued.delete(identity);
    }
    for (const [identity, candidate] of this.coordinationPending) {
      if (now >= candidate.expiresAt) this.coordinationPending.delete(identity);
    }
    this.scheduleExpiry();
  }

  private scheduleExpiry(): void {
    this.clearExpiryTimer();
    let earliest: number | undefined;
    for (const candidate of this.queued.values()) {
      earliest = earliest === undefined ? candidate.expiresAt : Math.min(earliest, candidate.expiresAt);
    }
    for (const candidate of this.coordinationPending.values()) {
      earliest = earliest === undefined ? candidate.expiresAt : Math.min(earliest, candidate.expiresAt);
    }
    if (earliest === undefined || this.disposed) return;
    const delay = Math.max(0, earliest - this.options.clock.now());
    this.expiryTimer = this.options.clock.setTimeout(() => {
      this.expiryTimer = undefined;
      this.expireQueues();
    }, delay);
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer === undefined) return;
    this.options.clock.clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
  }

  private reportCoordinationFailure(reason: BrowserNotificationCoordinationFailure): void {
    this.coordination = { state: "unavailable", reason };
    this.emitChange();
  }

  private async trackClaimOperation<T>(operation: Promise<T>): Promise<T> {
    const completion = operation.then(() => undefined, () => undefined);
    this.claimOperations.add(completion);
    void completion.then(() => {
      this.claimOperations.delete(completion);
      this.closeStoreWhenSettled();
    });
    return operation;
  }

  private closeStoreWhenSettled(): void {
    if (!this.disposed || this.claimOperations.size !== 0) return;
    try { this.options.claims.close(); } catch { /* Disposal is terminal at this boundary. */ }
  }

  private refreshAvailabilitySafely(): Promise<void> {
    return this.refreshAvailability().catch(() => undefined);
  }

  private finishWork(work: DeliveryWork): void {
    if (this.work.get(work.identity) === work) this.work.delete(work.identity);
  }

  private emitChange(): void {
    try { this.options.onChange(this.snapshot); } catch { /* Observer failures cannot affect delivery. */ }
  }
}

function isPermission(value: unknown): value is NotificationPermission {
  return value === "default" || value === "granted" || value === "denied";
}
