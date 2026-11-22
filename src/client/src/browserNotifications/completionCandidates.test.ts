import { describe, expect, it } from "vitest";
import type { SessionUnreadEvent, SessionUnreadSummary } from "../../../shared/apiTypes";
import {
  ALERT_DELIVERY_HORIZON_MS,
  BrowserNotificationCandidates,
  CANDIDATE_LIFETIME_MS,
  MAX_QUEUED_CANDIDATES_PER_MACHINE,
  MAX_CLOCK_SKEW_MS,
  browserAlertSessionIdentity,
  browserCompletionIdentity,
  createBrowserNotificationCandidate,
  evaluateBrowserNotificationTime,
  type BrowserCompletionCandidate,
  type BrowserCompletionIdentity,
} from "./completionCandidates";

const NOW = 1_800_000_000_000;
const MACHINE = "machine-a";
const EPOCH_A = { machineId: MACHINE, catalogId: "catalog-a", catalogRevision: 4 };

describe("browser notification completion candidates", () => {
  it("structured_identity_is_machine_and_workspace_scoped", () => {
    const a: BrowserCompletionIdentity = {
      machineId: "a",
      catalogId: "catalog",
      sessionId: "s",
      workspacePath: "/one",
      completionOrder: 1,
    };
    const b = { ...a, machineId: "b" };
    const c = { ...a, workspacePath: "/two" };

    expect(browserCompletionIdentity(a)).toBe(JSON.stringify(["a", "catalog", "s", "/one", 1]));
    expect(new Set([a, b, c].map(browserCompletionIdentity)).size).toBe(3);
    expect(browserAlertSessionIdentity(a)).toBe(JSON.stringify(["a", "s", "/one"]));
    expect(new Set([a, b, c].map(browserAlertSessionIdentity)).size).toBe(3);
  });

  it("pipe_and_quote_bearing_paths_are_unambiguous", () => {
    const first = {
      machineId: "m",
      catalogId: "catalog",
      sessionId: "s|x",
      workspacePath: "/a\\|b:c/\"d\"/雪",
      completionOrder: 7,
    } satisfies BrowserCompletionIdentity;
    const second = { ...first, sessionId: "s", workspacePath: "x|/a\\|b:c/\"d\"/雪" };
    const encoded = browserCompletionIdentity(first);
    const decoded: unknown = JSON.parse(encoded);

    expect([
      first.machineId,
      first.catalogId,
      first.sessionId,
      first.workspacePath,
      String(first.completionOrder),
    ].join("|")).toBe([
      second.machineId,
      second.catalogId,
      second.sessionId,
      second.workspacePath,
      String(second.completionOrder),
    ].join("|"));
    expect(decoded).toEqual([first.machineId, first.catalogId, first.sessionId, first.workspacePath, first.completionOrder]);
    expect(browserCompletionIdentity(second)).not.toBe(encoded);
    expect(JSON.parse(browserAlertSessionIdentity(first))).toEqual([first.machineId, first.sessionId, first.workspacePath]);
    expect(browserAlertSessionIdentity(second)).not.toBe(browserAlertSessionIdentity(first));
  });

  it("candidate_uses_receipt_time_for_unparsable_timestamp", () => {
    const candidate = completion({ completedAt: "unparsable" }, NOW);

    expect(candidate.completedAtMs).toBe(NOW);
    expect(candidate.receivedAt).toBe(NOW);
    expect(candidate.expiresAt).toBe(NOW + CANDIDATE_LIFETIME_MS);
    expect(evaluateBrowserNotificationTime(candidate, NOW + 1_000)).toEqual({ ok: true });
    expect(candidate.completedAtMs).toBe(NOW);
  });

  it("candidate_time_boundaries_are_exact", () => {
    const atHorizon = completion({ completedAt: new Date(NOW - ALERT_DELIVERY_HORIZON_MS).toISOString() });
    const beyondHorizon = completion({ completedAt: new Date(NOW - ALERT_DELIVERY_HORIZON_MS - 1).toISOString() });
    const atFutureSkew = completion({ completedAt: new Date(NOW + MAX_CLOCK_SKEW_MS).toISOString() });
    const beyondFutureSkew = completion({ completedAt: new Date(NOW + MAX_CLOCK_SKEW_MS + 1).toISOString() });

    expect(evaluateBrowserNotificationTime(atHorizon, NOW)).toEqual({ ok: true });
    expect(evaluateBrowserNotificationTime(beyondHorizon, NOW)).toEqual({ ok: false, reason: "older-than-horizon" });
    expect(evaluateBrowserNotificationTime(atFutureSkew, NOW)).toEqual({ ok: true });
    expect(evaluateBrowserNotificationTime(beyondFutureSkew, NOW)).toEqual({ ok: false, reason: "future-clock-skew" });
  });

  it("candidate_waits_for_matching_snapshot_epoch", () => {
    const candidates = new BrowserNotificationCandidates();
    const original = completion();

    expect(candidates.admit(original, NOW)).toEqual({ kind: "queued", evicted: null });
    candidates.acceptSnapshot({ ...EPOCH_A, catalogId: "catalog-b" });
    expect(candidates.takeReady(MACHINE, NOW)).toEqual([]);
    candidates.acceptSnapshot({ ...EPOCH_A, catalogRevision: 3 });
    expect(candidates.takeReady(MACHINE, NOW)).toEqual([original]);
    expect(candidates.takeReady(MACHINE, NOW)).toEqual([]);
  });

  it("queued_candidate_expires_at_thirty_seconds", () => {
    const early = new BrowserNotificationCandidates();
    const earlyCandidate = completion();
    early.admit(earlyCandidate, NOW);
    early.acceptSnapshot(EPOCH_A);
    expect(early.takeReady(MACHINE, NOW + CANDIDATE_LIFETIME_MS - 1)).toEqual([earlyCandidate]);

    const exact = new BrowserNotificationCandidates();
    exact.admit(completion(), NOW);
    exact.acceptSnapshot(EPOCH_A);
    expect(exact.takeReady(MACHINE, NOW + CANDIDATE_LIFETIME_MS)).toEqual([]);
  });

  it("queue_capacity_constant_is_exactly_thirty_two", () => {
    expect(MAX_QUEUED_CANDIDATES_PER_MACHINE).toBe(32);
  });

  it("queue_is_fifo_bounded_to_thirty_two", () => {
    const candidates = new BrowserNotificationCandidates();
    const queued = Array.from({ length: 33 }, (_, index) => (
      completion({ sessionId: `session-${String(index + 1)}`, completionOrder: index + 1 }, NOW + index)
    ));

    for (const candidate of queued.slice(0, -1)) {
      expect(candidates.admit(candidate, NOW)).toEqual({ kind: "queued", evicted: null });
    }
    const lastCandidate = queued[queued.length - 1];
    if (lastCandidate === undefined) throw new Error("Expected the 33rd candidate");
    expect(candidates.admit(lastCandidate, NOW)).toEqual({ kind: "queued", evicted: queued[0] });
    candidates.acceptSnapshot(EPOCH_A);
    const retained = candidates.takeReady(MACHINE, NOW);
    expect(retained).toHaveLength(32);
    expect(retained).not.toContain(queued[0]);
    expect(retained).toEqual(queued.slice(1));
  });

  it("admission_expires_queued_candidates_before_capacity_eviction", () => {
    const candidates = new BrowserNotificationCandidates();
    const live = completion({ sessionId: "still-live" }, NOW + 1_000);
    expect(candidates.admit(live, NOW + 1_000)).toEqual({ kind: "queued", evicted: null });

    // The clock moves back after the first insertion, so later entries expire first.
    for (let index = 0; index < MAX_QUEUED_CANDIDATES_PER_MACHINE - 1; index += 1) {
      const candidate = completion({ sessionId: `expired-${String(index)}` }, NOW);
      expect(candidates.admit(candidate, NOW)).toEqual({ kind: "queued", evicted: null });
    }

    const admissionTime = NOW + CANDIDATE_LIFETIME_MS;
    const newest = completion({ sessionId: "newest" }, admissionTime);
    const admission = candidates.admit(newest, admissionTime);
    candidates.acceptSnapshot(EPOCH_A);
    const ready = candidates.takeReady(MACHINE, admissionTime);

    expect(ready).toEqual([live, newest]);
    expect(ready[0]).toBe(live);
    expect(ready[1]).toBe(newest);
    expect(admission).toEqual({ kind: "queued", evicted: null });
    expect(candidates.takeReady(MACHINE, admissionTime)).toEqual([]);
  });

  it("unknown_retains_epoch_and_supported_does_not_create_one", () => {
    const candidates = new BrowserNotificationCandidates();
    candidates.acceptSnapshot(EPOCH_A);
    candidates.setCapability(MACHINE, "unknown");
    const original = completion();
    expect(candidates.admit(original, NOW)).toEqual({ kind: "ready", candidate: original });

    candidates.setCapability("machine-b", "supported");
    expect(candidates.epoch(MACHINE)).toEqual(EPOCH_A);
    expect(candidates.epoch("machine-b")).toBeUndefined();
  });

  it("removed_machine_ignores_late_snapshots", () => {
    const candidates = new BrowserNotificationCandidates();
    candidates.retainMachines(new Set([MACHINE]));
    candidates.acceptSnapshot(EPOCH_A);
    const queued = { ...completion(), catalogId: "catalog-late" };
    expect(candidates.admit(queued, NOW)).toEqual({ kind: "queued", evicted: null });

    candidates.retainMachines(new Set());
    expect(candidates.epoch(MACHINE)).toBeUndefined();
    const lateEpoch = { ...EPOCH_A, catalogId: "catalog-late" };
    candidates.acceptSnapshot(lateEpoch);

    expect(candidates.epoch(MACHINE)).toBeUndefined();
    expect(candidates.takeReady(MACHINE, NOW)).toEqual([]);
    candidates.retainMachines(new Set(["machine-b"]));
    candidates.acceptSnapshot(lateEpoch);
    expect(candidates.epoch(MACHINE)).toBeUndefined();
  });

  it("removed_machine_rejects_late_candidates_before_same_id_readdition", () => {
    const candidates = new BrowserNotificationCandidates();
    candidates.retainMachines(new Set([MACHINE, "machine-b"]));
    candidates.acceptSnapshot(EPOCH_A);
    const queued = { ...completion(), catalogId: "catalog-late" };
    expect(candidates.admit(queued, NOW)).toEqual({ kind: "queued", evicted: null });

    candidates.retainMachines(new Set(["machine-b"]));
    const late = { ...completion({ sessionId: "late-session" }, NOW + 1), catalogId: "catalog-late" };
    const lateAdmission = candidates.admit(late, NOW + 1);
    const lateEpoch = { ...EPOCH_A, catalogId: "catalog-late" };
    candidates.acceptSnapshot(lateEpoch);

    candidates.retainMachines(new Set([MACHINE, "machine-b"]));
    expect(candidates.capability(MACHINE)).toBe("unknown");
    expect(candidates.epoch(MACHINE)).toBeUndefined();
    candidates.acceptSnapshot(lateEpoch);
    expect(candidates.takeReady(MACHINE, NOW + 2)).toEqual([]);
    expect(lateAdmission).toEqual({ kind: "discarded", reason: "unsupported" });

    const fresh = { ...completion({ sessionId: "fresh-session" }, NOW + 2), catalogId: "catalog-late" };
    expect(candidates.admit(fresh, NOW + 2)).toEqual({ kind: "ready", candidate: fresh });
    expect(candidates.takeReady(MACHINE, NOW + 2)).toEqual([]);
  });

  it.each(["supported", "unsupported"] as const)(
    "removed_machine_ignores_late_%s_capability_before_same_id_readdition",
    (capability) => {
      const candidates = new BrowserNotificationCandidates();
      candidates.retainMachines(new Set([MACHINE]));
      candidates.acceptSnapshot(EPOCH_A);
      const queued = { ...completion(), catalogId: "catalog-readded" };
      expect(candidates.admit(queued, NOW)).toEqual({ kind: "queued", evicted: null });

      candidates.retainMachines(new Set());
      candidates.setCapability(MACHINE, capability);
      candidates.retainMachines(new Set([MACHINE]));

      expect(candidates.capability(MACHINE)).toBe("unknown");
      expect(candidates.epoch(MACHINE)).toBeUndefined();
      const readdedEpoch = { ...EPOCH_A, catalogId: "catalog-readded" };
      candidates.acceptSnapshot(readdedEpoch);
      expect(candidates.epoch(MACHINE)).toEqual(readdedEpoch);
      expect(candidates.takeReady(MACHINE, NOW)).toEqual([]);
      const fresh = { ...completion({ sessionId: "fresh-session" }), catalogId: "catalog-readded" };
      expect(candidates.admit(fresh, NOW)).toEqual({ kind: "ready", candidate: fresh });
      candidates.setCapability(MACHINE, "supported");
      expect(candidates.capability(MACHINE)).toBe("supported");
    },
  );

  it("newly_retained_and_readded_machines_accept_snapshots", () => {
    const candidates = new BrowserNotificationCandidates();
    candidates.retainMachines(new Set());
    candidates.retainMachines(new Set([MACHINE]));
    expect(candidates.capability(MACHINE)).toBe("unknown");
    candidates.acceptSnapshot(EPOCH_A);
    expect(candidates.epoch(MACHINE)).toEqual(EPOCH_A);
    const original = completion();
    expect(candidates.admit(original, NOW)).toEqual({ kind: "ready", candidate: original });
    const queued = { ...completion(), catalogId: "catalog-readded" };
    candidates.admit(queued, NOW);

    candidates.retainMachines(new Set());
    candidates.retainMachines(new Set([MACHINE]));
    expect(candidates.capability(MACHINE)).toBe("unknown");
    expect(candidates.epoch(MACHINE)).toBeUndefined();
    const readdedEpoch = { ...EPOCH_A, catalogId: "catalog-readded" };
    candidates.acceptSnapshot(readdedEpoch);
    expect(candidates.epoch(MACHINE)).toEqual(readdedEpoch);
    expect(candidates.takeReady(MACHINE, NOW)).toEqual([]);
    candidates.setCapability(MACHINE, "supported");
    expect(candidates.admit(queued, NOW)).toEqual({ kind: "ready", candidate: queued });
  });

  it("unsupported_and_removed_machines_clear_state", () => {
    const candidates = new BrowserNotificationCandidates();
    const machineB = { machineId: "machine-b", catalogId: "catalog-b", catalogRevision: 1 };
    candidates.acceptSnapshot({ ...EPOCH_A, catalogId: "catalog-old" });
    candidates.acceptSnapshot({ ...machineB, machineId: "machine-b" });
    candidates.admit(completion(), NOW);
    candidates.admit(completion({}, NOW, "machine-b"), NOW);

    candidates.setCapability(MACHINE, "unsupported");
    candidates.retainMachines(new Set([MACHINE]));

    expect(candidates.epoch(MACHINE)).toBeUndefined();
    expect(candidates.epoch("machine-b")).toBeUndefined();
    expect(candidates.takeReady(MACHINE, NOW)).toEqual([]);
    expect(candidates.takeReady("machine-b", NOW)).toEqual([]);
    expect(candidates.admit(completion(), NOW)).toEqual({ kind: "discarded", reason: "unsupported" });
  });
});

function completion(
  summaryPatch: Partial<SessionUnreadSummary> = {},
  receivedAt = NOW,
  machineId = MACHINE,
): BrowserCompletionCandidate {
  const unread: SessionUnreadSummary = {
    sessionId: summaryPatch.sessionId ?? "session-1",
    cwd: summaryPatch.cwd ?? "/repo",
    completionOrder: summaryPatch.completionOrder ?? 4,
    completedAt: summaryPatch.completedAt ?? new Date(NOW).toISOString(),
  };
  const event: SessionUnreadEvent = {
    type: "sessions.unread",
    catalogId: "catalog-a",
    catalogRevision: 4,
    sessionId: unread.sessionId,
    cwd: unread.cwd,
    unread,
  };
  const candidate = createBrowserNotificationCandidate(machineId, event, receivedAt);
  if (candidate.kind !== "completion") throw new Error("Expected completion candidate");
  return candidate;
}
