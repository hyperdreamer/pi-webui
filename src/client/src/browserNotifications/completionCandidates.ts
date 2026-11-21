import type { SessionUnreadEvent, SessionUnreadSummary } from "../../../shared/apiTypes";
import type { SessionUnreadCapabilityState } from "../sessionUnread";

export const ALERT_DELIVERY_HORIZON_MS = 86_400_000;
export const MAX_CLOCK_SKEW_MS = 300_000;
export const MAX_QUEUED_CANDIDATES_PER_MACHINE = 32;
export const CANDIDATE_LIFETIME_MS = 30_000;

export interface BrowserAlertSessionIdentity {
  readonly machineId: string;
  readonly sessionId: string;
  readonly workspacePath: string;
}

export interface BrowserCompletionIdentity extends BrowserAlertSessionIdentity {
  readonly catalogId: string;
  readonly completionOrder: number;
}

export interface BrowserNotificationAlertEpoch {
  readonly machineId: string;
  readonly catalogId: string;
  readonly catalogRevision: number;
}

export interface BrowserNotificationCandidateBase extends BrowserAlertSessionIdentity {
  readonly catalogId: string;
  readonly catalogRevision: number;
  readonly receivedAt: number;
  readonly expiresAt: number;
}

export interface BrowserCompletionCandidate extends BrowserNotificationCandidateBase {
  readonly kind: "completion";
  readonly completionOrder: number;
  readonly unread: Readonly<SessionUnreadSummary>;
  readonly completedAtMs: number;
}

export interface BrowserRemovalCandidate extends BrowserNotificationCandidateBase {
  readonly kind: "removal";
  readonly completionOrder: null;
  readonly unread: null;
  readonly completedAtMs: null;
}

export type BrowserNotificationCandidate = BrowserCompletionCandidate | BrowserRemovalCandidate;

export type BrowserNotificationTimeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "older-than-horizon" | "future-clock-skew" };

export type BrowserNotificationCandidateAdmission =
  | { readonly kind: "ready"; readonly candidate: BrowserCompletionCandidate }
  | { readonly kind: "queued"; readonly evicted: BrowserCompletionCandidate | null }
  | { readonly kind: "discarded"; readonly reason: "unsupported" | "expired" };

interface MachineCandidateState {
  capability: SessionUnreadCapabilityState;
  epoch: BrowserNotificationAlertEpoch | undefined;
  readonly queue: BrowserCompletionCandidate[];
}

export function browserCompletionIdentity(identity: BrowserCompletionIdentity): string {
  return JSON.stringify([
    identity.machineId,
    identity.catalogId,
    identity.sessionId,
    identity.workspacePath,
    identity.completionOrder,
  ]);
}

export function browserAlertSessionIdentity(identity: BrowserAlertSessionIdentity): string {
  return JSON.stringify([identity.machineId, identity.sessionId, identity.workspacePath]);
}

export function createBrowserNotificationCandidate(
  machineId: string,
  event: SessionUnreadEvent,
  receivedAt: number,
): BrowserNotificationCandidate {
  const base: BrowserNotificationCandidateBase = {
    machineId,
    sessionId: event.sessionId,
    workspacePath: event.cwd,
    catalogId: event.catalogId,
    catalogRevision: event.catalogRevision,
    receivedAt,
    expiresAt: receivedAt + CANDIDATE_LIFETIME_MS,
  };
  if (event.unread === null) {
    return {
      ...base,
      kind: "removal",
      completionOrder: null,
      unread: null,
      completedAtMs: null,
    };
  }

  const unread: Readonly<SessionUnreadSummary> = {
    sessionId: event.unread.sessionId,
    cwd: event.unread.cwd,
    completionOrder: event.unread.completionOrder,
    completedAt: event.unread.completedAt,
  };
  const parsedCompletedAt = Date.parse(unread.completedAt);
  const completedAtMs = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : receivedAt;
  return {
    ...base,
    kind: "completion",
    unread,
    completionOrder: unread.completionOrder,
    completedAtMs,
  };
}

export function evaluateBrowserNotificationTime(
  candidate: BrowserCompletionCandidate,
  now: number,
): BrowserNotificationTimeResult {
  if (now - candidate.completedAtMs > ALERT_DELIVERY_HORIZON_MS) {
    return { ok: false, reason: "older-than-horizon" };
  }
  if (candidate.completedAtMs - now > MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: "future-clock-skew" };
  }
  return { ok: true };
}

export class BrowserNotificationCandidates {
  private readonly machines = new Map<string, MachineCandidateState>();
  private retainedMachineIds: ReadonlySet<string> | undefined;

  capability(machineId: string): SessionUnreadCapabilityState {
    return this.machines.get(machineId)?.capability ?? "unknown";
  }

  setCapability(machineId: string, capability: SessionUnreadCapabilityState): void {
    if (this.retainedMachineIds !== undefined && !this.retainedMachineIds.has(machineId)) return;
    const state = this.machine(machineId);
    state.capability = capability;
    if (capability === "unsupported") {
      state.epoch = undefined;
      state.queue.length = 0;
    }
  }

  retainMachines(machineIds: ReadonlySet<string>): void {
    this.retainedMachineIds = new Set(machineIds);
    for (const machineId of this.machines.keys()) {
      if (!machineIds.has(machineId)) this.machines.delete(machineId);
    }
  }

  acceptSnapshot(epoch: BrowserNotificationAlertEpoch): void {
    if (this.retainedMachineIds !== undefined && !this.retainedMachineIds.has(epoch.machineId)) return;
    const state = this.machine(epoch.machineId);
    if (state.capability === "unsupported") return;
    state.epoch = { ...epoch };
  }

  epoch(machineId: string): BrowserNotificationAlertEpoch | undefined {
    const epoch = this.machines.get(machineId)?.epoch;
    return epoch === undefined ? undefined : { ...epoch };
  }

  admit(candidate: BrowserCompletionCandidate, now: number): BrowserNotificationCandidateAdmission {
    if (this.retainedMachineIds !== undefined && !this.retainedMachineIds.has(candidate.machineId)) {
      return { kind: "discarded", reason: "unsupported" };
    }
    const state = this.machine(candidate.machineId);
    if (state.capability === "unsupported") return { kind: "discarded", reason: "unsupported" };
    if (now >= candidate.expiresAt) return { kind: "discarded", reason: "expired" };
    if (matchesEpoch(state.epoch, candidate)) return { kind: "ready", candidate };

    this.expire(now);
    const evicted = state.queue.length >= MAX_QUEUED_CANDIDATES_PER_MACHINE
      ? state.queue.shift() ?? null
      : null;
    state.queue.push(candidate);
    return { kind: "queued", evicted };
  }

  takeReady(machineId: string, now: number): readonly BrowserCompletionCandidate[] {
    const state = this.machines.get(machineId);
    if (state === undefined || state.capability === "unsupported" || state.epoch === undefined) return [];

    const ready: BrowserCompletionCandidate[] = [];
    const pending: BrowserCompletionCandidate[] = [];
    for (const candidate of state.queue) {
      if (now >= candidate.expiresAt) continue;
      if (matchesEpoch(state.epoch, candidate)) ready.push(candidate);
      else pending.push(candidate);
    }
    state.queue.splice(0, state.queue.length, ...pending);
    return ready;
  }

  expire(now: number): void {
    for (const state of this.machines.values()) {
      for (let index = state.queue.length - 1; index >= 0; index -= 1) {
        const candidate = state.queue[index];
        if (candidate !== undefined && now >= candidate.expiresAt) state.queue.splice(index, 1);
      }
    }
  }

  clearPending(): void {
    for (const state of this.machines.values()) state.queue.length = 0;
  }

  private machine(machineId: string): MachineCandidateState {
    let state = this.machines.get(machineId);
    if (state === undefined) {
      state = { capability: "unknown", epoch: undefined, queue: [] };
      this.machines.set(machineId, state);
    }
    return state;
  }
}

function matchesEpoch(
  epoch: BrowserNotificationAlertEpoch | undefined,
  candidate: BrowserCompletionCandidate,
): boolean {
  return epoch?.machineId === candidate.machineId
    && epoch.catalogId === candidate.catalogId;
}
