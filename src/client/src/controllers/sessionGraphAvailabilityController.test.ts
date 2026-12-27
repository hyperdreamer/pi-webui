/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-unsafe-assignment */
import { describe, expect, it, vi } from "vitest";
import type {
  PluginSessionArtifactResult,
  PluginSessionGraphAvailability,
  PluginSessionGraphResolution,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
  PluginSessionProbeOptions,
  PluginSessionProbeResult,
} from "@hyperdreamer/pi-webui/plugin-api";
import { BUILD_U } from "../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport.js";
import { createCachedGraphResolver } from "../../../../pi-webui-plugins/session-graph/graphResolver.js";
import type { SelectedFeatureTarget } from "./types";
import { createSessionGraphAvailabilityController, graphLinkSetKey } from "./sessionGraphAvailabilityController";

const target: SelectedFeatureTarget = {
  machineId: "local",
  projectId: "project-1",
  workspaceId: "workspace-1",
  workspacePath: "/repo",
  sessionId: "session-1",
  archived: false,
};

function link(overrides: Partial<PluginSessionLink> = {}): PluginSessionLink {
  return {
    id: "file\u0000/tmp/graph.txt",
    target: "/tmp/graph.txt",
    kind: "file",
    occurrences: 1,
    firstOrdinal: { message: 1, part: 0, match: 0 },
    lastOrdinal: { message: 1, part: 0, match: 0 },
    sessionId: "session-1",
    branchEpoch: 1,
    source: { kind: "assistant" },
    ...overrides,
  };
}

function snapshot(overrides: Partial<PluginSessionLinkSnapshot> = {}): PluginSessionLinkSnapshot {
  return {
    status: "ready",
    machineId: "local",
    sessionId: "session-1",
    sessionCwd: "/repo",
    messageCount: 2,
    branchEpoch: 1,
    revision: 1,
    links: [link()],
    truncated: false,
    ...overrides,
  };
}

function completeBuildArtifact(candidate: PluginSessionLink): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return {
    ok: true,
    link: candidate,
    text: BUILD_U,
    size: new TextEncoder().encode(BUILD_U).byteLength,
    sha256: "a".repeat(64),
    fetchedAt: "now",
  };
}

function completeBuildProbe(candidate: PluginSessionLink): PluginSessionProbeResult {
  return {
    ok: true,
    link: candidate,
    text: BUILD_U,
    bytes: new TextEncoder().encode(BUILD_U).byteLength,
    truncated: false,
  };
}

function resolution(status: PluginSessionGraphResolution["status"] = "ready"): PluginSessionGraphResolution {
  if (status !== "ready") return { status };
  const candidate = link();
  return { status, link: candidate, text: BUILD_U, artifact: completeBuildArtifact(candidate) };
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolvePromise: (value: T) => void = () => { throw new Error("Deferred promise resolved before initialization."); };
  let rejectPromise: (error: unknown) => void = () => { throw new Error("Deferred promise rejected before initialization."); };
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

class FakeClock {
  private time = 0;
  private nextId = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now = (): number => this.time;

  setTimeout = (callback: () => void, delayMs: number): ReturnType<typeof globalThis.setTimeout> => {
    const id = ++this.nextId;
    this.timers.set(id, { at: this.time + delayMs, callback });
    return id as unknown as ReturnType<typeof globalThis.setTimeout>;
  };

  clearTimeout = (timer: ReturnType<typeof globalThis.setTimeout>): void => {
    this.timers.delete(timer as unknown as number);
  };

  advance(milliseconds: number): void {
    const destination = this.time + milliseconds;
    let nextId: number | undefined;
    let nextTimer: { at: number; callback: () => void } | undefined;
    do {
      nextId = undefined;
      nextTimer = undefined;
      for (const [id, timer] of this.timers) {
        if (timer.at > destination || (nextTimer !== undefined && timer.at >= nextTimer.at)) continue;
        nextId = id;
        nextTimer = timer;
      }
      if (nextId !== undefined && nextTimer !== undefined) {
        this.timers.delete(nextId);
        this.time = nextTimer.at;
        nextTimer.callback();
      }
    } while (nextId !== undefined);
    this.time = destination;
  }

  count(): number {
    return this.timers.size;
  }
}

interface TestLinks extends PluginSessionLinks {
  readonly probeCalls: { link: PluginSessionLink; options: PluginSessionProbeOptions | undefined }[];
  readonly readCalls: { link: PluginSessionLink; options: PluginSessionProbeOptions | undefined }[];
  publish(value: PluginSessionLinkSnapshot): void;
}

function createLinks(initial: PluginSessionLinkSnapshot = snapshot()): TestLinks {
  let current = initial;
  const listeners = new Set<() => void>();
  const probeCalls: TestLinks["probeCalls"] = [];
  const readCalls: TestLinks["readCalls"] = [];
  return {
    probeCalls,
    readCalls,
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: () => Promise.resolve(),
    probe: (candidate, options) => {
      probeCalls.push({ link: candidate, options });
      return Promise.resolve(completeBuildProbe(candidate));
    },
    read: (candidate, options) => {
      readCalls.push({ link: candidate, options });
      return Promise.resolve(completeBuildArtifact(candidate));
    },
    publish: (value) => {
      current = value;
      for (const listener of listeners) listener();
    },
  };
}

function activeOwners(overrides: Partial<{
  railVisible: boolean;
  dialogVisible: boolean;
  documentVisible: boolean;
}> = {}): {
  readonly railVisible: boolean;
  readonly dialogVisible: boolean;
  readonly documentVisible: boolean;
} {
  return { railVisible: true, dialogVisible: false, documentVisible: true, ...overrides };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("graphLinkSetKey", () => {
  it("uses the ordered graph identity and excludes revision and message count", () => {
    const base = snapshot();
    const ordered = [link(), link({ id: "second", target: "/tmp/second.txt" })];

    expect(graphLinkSetKey(snapshot({ revision: 99, messageCount: 90 }))).toBe(graphLinkSetKey(base));
    const changedValues = [
      snapshot({ machineId: "remote-1" }),
      snapshot({ sessionId: "session-2" }),
      snapshot({ branchEpoch: 2 }),
      snapshot({ links: [link({ id: "other-id" })] }),
      snapshot({ links: [link({ target: "/tmp/other.txt" })] }),
      snapshot({ links: [link({ kind: "url" })] }),
      snapshot({ links: [link({ firstOrdinal: { message: 2, part: 0, match: 0 } })] }),
      snapshot({ links: [link({ lastOrdinal: { message: 2, part: 0, match: 0 } })] }),
    ];
    for (const changed of changedValues) expect(graphLinkSetKey(changed)).not.toBe(graphLinkSetKey(base));
    expect(graphLinkSetKey(snapshot({ links: ordered }))).not.toBe(graphLinkSetKey(snapshot({ links: [...ordered].reverse() })));
  });
});

describe("SessionGraphAvailabilityController", () => {
  it.each(["ready", "incomplete"] as const)("resolves initial %s snapshots and retains exact incomplete metadata", async (status) => {
    const source = status === "incomplete"
      ? snapshot({ status, incompleteReason: "scan-budget" })
      : snapshot({ status });
    const links = createLinks(source);
    const resolver = vi.fn(() => Promise.resolve(resolution()));
    const createResolver = vi.fn(() => resolver);
    const controller = createSessionGraphAvailabilityController({ createResolver });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    expect(createResolver).toHaveBeenCalledOnce();
    expect(resolver).toHaveBeenCalledOnce();
    expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready" } });
    if (status === "incomplete") {
      expect(controller.snapshot().sourceSnapshot).toEqual({ status: "incomplete", incompleteReason: "scan-budget" });
    }
    controller.dispose();
  });

  it.each(["scan-budget", "journal-overflow"] as const)("publishes a ready result with its admitted %s source reason", async (reason) => {
    const source = snapshot({ status: "incomplete", incompleteReason: reason });
    const links = createLinks(source);
    const controller = createSessionGraphAvailabilityController({ createResolver: () => () => Promise.resolve(resolution()) });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    expect(controller.snapshot()).toMatchObject({ status: "ready", sourceSnapshot: { status: "incomplete", incompleteReason: reason } });
    controller.dispose();
  });

  it.each([
    ["idle", "idle"],
    ["loading", "loading"],
    ["error", "error"],
  ] as const)("does not resolve an absent-badge %s source state", async (sourceStatus, expected) => {
    const links = createLinks(snapshot({ status: sourceStatus }));
    const resolver = vi.fn(() => Promise.resolve(resolution()));
    const controller = createSessionGraphAvailabilityController({ createResolver: () => resolver });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    expect(resolver).not.toHaveBeenCalled();
    expect(controller.snapshot().status).toBe(expected);
    expect(controller.snapshot().resolution?.status).not.toBe("ready");
    controller.dispose();
  });

  it.each(["empty", "error", "incomplete"] as const)("keeps the badge absent for a %s resolver result", async (status) => {
    const links = createLinks();
    const controller = createSessionGraphAvailabilityController({ createResolver: () => () => Promise.resolve(resolution(status)) });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    expect(controller.snapshot().status).toBe(status);
    expect(controller.snapshot().resolution?.status).toBe(status);
    controller.dispose();
  });

  it("uses the existing graph resolver and service probe/read boundaries", async () => {
    const links = createLinks();
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready" } });
    expect(links.probeCalls[0]?.options).toMatchObject({ maxBytes: 8_192, bypassCache: false, signal: expect.any(AbortSignal) });
    expect(links.readCalls[0]?.options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });
    controller.dispose();
  });

  it("uses the actual resolver cache and fences stale completion writes", async () => {
    const links = createLinks();
    const pending = deferred<Extract<PluginSessionArtifactResult, { readonly ok: true }>>();
    links.read = (candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      return pending.promise;
    };
    let capturedCache: Map<string, { readonly text: string; readonly ready: boolean }> | undefined;
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => {
        capturedCache = options.cache;
        return createCachedGraphResolver(options);
      },
    });

    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    expect(capturedCache).toBeInstanceOf(Map);
    expect(links.readCalls).toHaveLength(1);

    controller.setTarget(undefined, undefined);
    pending.resolve(completeBuildArtifact(link()));
    await flushMicrotasks();

    expect(capturedCache?.size).toBe(0);
    controller.dispose();
  });
  it("restarts for status changes, ignores message-only revisions, and aborts retired work", async () => {
    const first = deferred<PluginSessionGraphResolution>();
    const links = createLinks();
    let calls = 0;
    const controller = createSessionGraphAvailabilityController({
      createResolver: () => () => {
        calls += 1;
        return calls === 1 ? first.promise : Promise.resolve(resolution());
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    links.publish(snapshot({ revision: 2, messageCount: 3 }));
    await flushMicrotasks();
    expect(calls).toBe(1);

    links.publish(snapshot({ status: "incomplete", revision: 3, incompleteReason: "journal-overflow" }));
    await flushMicrotasks();
    expect(calls).toBe(2);
    first.resolve(resolution());
    await flushMicrotasks();
    expect(controller.snapshot()).toMatchObject({ status: "ready", sourceSnapshot: { status: "incomplete", incompleteReason: "journal-overflow" } });
    controller.dispose();
  });

  it("retains old source metadata while a replacement snapshot resolves", async () => {
    const clock = new FakeClock();
    const scheduled = deferred<PluginSessionGraphResolution>();
    const replacement = deferred<PluginSessionGraphResolution>();
    const links = createLinks(snapshot({ status: "incomplete", incompleteReason: "scan-budget" }));
    let calls = 0;
    const controller = createSessionGraphAvailabilityController({
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      createResolver: () => () => {
        calls += 1;
        if (calls === 1) return Promise.resolve(resolution());
        return calls === 2 ? scheduled.promise : replacement.promise;
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    expect(controller.snapshot().sourceSnapshot).toEqual({ status: "incomplete", incompleteReason: "scan-budget" });
    clock.advance(30_000);
    await flushMicrotasks();

    links.publish(snapshot({ status: "incomplete", revision: 2, incompleteReason: "journal-overflow", links: [link({ target: "/tmp/new.txt" })] }));
    scheduled.resolve(resolution());
    await flushMicrotasks();
    expect(controller.snapshot().sourceSnapshot).toEqual({ status: "incomplete", incompleteReason: "scan-budget" });
    replacement.resolve(resolution());
    await flushMicrotasks();
    expect(controller.snapshot().sourceSnapshot).toEqual({ status: "incomplete", incompleteReason: "journal-overflow" });
    controller.dispose();
  });

  it("retires operations on target and service changes and ignores stale completion", async () => {
    const stale = deferred<PluginSessionGraphResolution>();
    const links = createLinks();
    const replacementService = createLinks(snapshot({ revision: 8, sessionCwd: "/other" }));
    let calls = 0;
    const controller = createSessionGraphAvailabilityController({
      createResolver: () => () => (++calls === 1 ? stale.promise : Promise.resolve(resolution())),
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    const changedTarget = { ...target, workspacePath: "/other" };
    controller.setTarget(changedTarget, links);
    links.publish(snapshot({ sessionCwd: "/other", links: [link({ target: "/tmp/other.txt" })] }));
    await flushMicrotasks();
    stale.resolve(resolution());
    await flushMicrotasks();
    expect(controller.snapshot()).toMatchObject({ status: "ready", snapshotRevision: 1 });

    controller.setTarget(changedTarget, replacementService);
    await flushMicrotasks();
    expect(calls).toBe(3);
    replacementService.publish(snapshot({ revision: 9, sessionCwd: "/other", links: [link({ target: "/tmp/newer.txt" })] }));
    await flushMicrotasks();
    expect(calls).toBe(4);
    controller.dispose();
  });

  it("admits a changed snapshot while a manual-refresh resolution is pending", async () => {
    const links = createLinks();
    const manualResolution = deferred<PluginSessionGraphResolution>();
    const resolverCalls: { revision: number; bypassCache: boolean }[] = [];
    links.refresh = vi.fn(() => {
      links.publish(snapshot({ revision: 2, links: [link({ target: "/tmp/manual.txt" })] }));
      return Promise.resolve();
    });
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => async (source, probe) => {
        resolverCalls.push({ revision: source.revision, bypassCache: options.bypassCache === true });
        if (source.revision === 2) {
          const candidate = source.links[0];
          if (candidate !== undefined) await probe(candidate);
          return manualResolution.promise;
        }
        return resolution();
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    const refresh = controller.refresh();
    await flushMicrotasks();
    expect(resolverCalls).toEqual([
      { revision: 1, bypassCache: false },
      { revision: 2, bypassCache: true },
    ]);

    links.publish(snapshot({ revision: 3, links: [link({ target: "/tmp/newer.txt" })] }));
    await flushMicrotasks();

    expect(resolverCalls).toEqual([
      { revision: 1, bypassCache: false },
      { revision: 2, bypassCache: true },
      { revision: 3, bypassCache: false },
    ]);
    expect(links.probeCalls[0]?.options?.signal?.aborted).toBe(true);
    expect(controller.snapshot()).toMatchObject({ status: "ready", snapshotRevision: 3 });

    manualResolution.resolve(resolution());
    await refresh;
    controller.dispose();
  });

  it("refreshes links before bypass resolution and lets the newest manual refresh publish", async () => {
    const events: string[] = [];
    const oldRefresh = deferred<undefined>();
    const newRefresh = deferred<undefined>();
    let refreshCalls = 0;
    const links = createLinks();
    links.refresh = vi.fn(() => {
      events.push(`refresh-${String(++refreshCalls)}`);
      return refreshCalls === 1 ? oldRefresh.promise : newRefresh.promise;
    });
    const bypassModes: boolean[] = [];
    const resolver = vi.fn((source: PluginSessionLinkSnapshot) => {
      events.push(`resolve-${String(source.revision)}`);
      return Promise.resolve(resolution());
    });
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => {
        bypassModes.push(options.bypassCache === true);
        return resolver;
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    events.length = 0;

    const oldRequest = controller.refresh();
    const newRequest = controller.refresh();
    expect(events).toEqual(["refresh-1", "refresh-2"]);
    links.publish(snapshot({ revision: 4, links: [link({ target: "/tmp/daemon.txt" })] }));
    events.push("merged-4");
    newRefresh.resolve(undefined);
    await newRequest;
    oldRefresh.resolve(undefined);
    await oldRequest;
    await flushMicrotasks();

    expect(events.slice(0, 4)).toEqual(["refresh-1", "refresh-2", "merged-4", "resolve-4"]);
    expect(bypassModes).toEqual([false, true]);
    expect(resolver).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 4 }), expect.any(Function), expect.any(Function));
    expect(controller.snapshot()).toMatchObject({ status: "ready", snapshotRevision: 4 });
    controller.dispose();
  });

  it("uses a 30-second post-settlement delay and bypasses service caches on scheduled passes", async () => {
    const clock = new FakeClock();
    const links = createLinks();
    const resolverModes: boolean[] = [];
    const controller = createSessionGraphAvailabilityController({
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      createResolver: (options) => {
        resolverModes.push(options.bypassCache === true);
        return async (source, probe, read) => {
          const candidate = source.links[0];
          if (candidate !== undefined) {
            await probe(candidate, { maxBytes: 8_192 });
            await read(candidate);
          }
          return resolution();
        };
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    expect(clock.count()).toBe(1);
    expect(links.probeCalls[0]?.options).toMatchObject({ maxBytes: 8_192, bypassCache: false, signal: expect.any(AbortSignal) });
    expect(links.readCalls[0]?.options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });

    clock.advance(29_999);
    expect(resolverModes).toEqual([false]);
    clock.advance(1);
    await flushMicrotasks();
    expect(resolverModes).toEqual([false, true]);
    expect(links.probeCalls[1]?.options).toMatchObject({ maxBytes: 8_192, bypassCache: true, signal: expect.any(AbortSignal) });
    expect(links.readCalls[1]?.options).toMatchObject({ bypassCache: true, signal: expect.any(AbortSignal) });
    controller.dispose();
    expect(clock.count()).toBe(0);
  });

  it("aborts at the 30-second total deadline and rejects a late ready result", async () => {
    const clock = new FakeClock();
    const links = createLinks();
    const pending = deferred<PluginSessionGraphResolution>();
    let calls = 0;
    const controller = createSessionGraphAvailabilityController({
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      createResolver: () => async (source, probe) => {
        const candidate = source.links[0];
        if (candidate !== undefined) await probe(candidate);
        calls += 1;
        return calls === 1 ? resolution() : pending.promise;
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    clock.advance(30_000);
    await flushMicrotasks();
    expect(calls).toBe(2);
    expect(links.probeCalls[1]?.options?.signal?.aborted).toBe(false);

    clock.advance(30_000);
    await flushMicrotasks();
    expect(links.probeCalls[1]?.options?.signal?.aborted).toBe(true);
    expect(controller.snapshot()).toMatchObject({ status: "error", resolution: { status: "error", error: { code: "unavailable" } } });
    pending.resolve(resolution());
    await flushMicrotasks();
    expect(controller.snapshot().status).toBe("error");
    controller.dispose();
    expect(clock.count()).toBe(0);
  });

  it("stops hidden work and keeps a visible dialog active after the rail closes", async () => {
    const clock = new FakeClock();
    const links = createLinks();
    const pending = deferred<PluginSessionGraphResolution>();
    let calls = 0;
    const controller = createSessionGraphAvailabilityController({
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      createResolver: () => () => (++calls === 1 ? pending.promise : Promise.resolve(resolution())),
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners({ railVisible: true, dialogVisible: true }));
    controller.setOwners(activeOwners({ railVisible: false, dialogVisible: true }));
    await flushMicrotasks();
    expect(calls).toBe(1);
    expect(clock.count()).toBe(1);

    controller.setOwners(activeOwners({ railVisible: false, dialogVisible: true, documentVisible: false }));
    expect(clock.count()).toBe(0);
    pending.resolve(resolution());
    await flushMicrotasks();
    expect(controller.snapshot().status).not.toBe("ready");

    controller.setOwners(activeOwners({ railVisible: false, dialogVisible: true, documentVisible: true }));
    await flushMicrotasks();
    expect(calls).toBe(2);
    controller.setOwners(activeOwners({ railVisible: false, dialogVisible: false, documentVisible: true }));
    expect(clock.count()).toBe(0);
    controller.dispose();
  });

  it("publishes one resolution object shared by the rail and dialog", async () => {
    const changes: PluginSessionGraphAvailability[] = [];
    const links = createLinks();
    const value = resolution();
    const controller = createSessionGraphAvailabilityController({
      createResolver: () => () => Promise.resolve(value),
      onChange: (projection) => { changes.push(projection); },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners({ railVisible: true, dialogVisible: true }));
    await flushMicrotasks();

    expect(controller.snapshot().resolution).toBe(value);
    expect(changes.at(-1)?.resolution).toBe(controller.snapshot().resolution);
    controller.dispose();
  });
});
