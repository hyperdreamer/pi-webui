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
import { BUILD_U, HEADING_WITH_ONE_RAIL, SOURCE_STRING } from "../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport.js";
import { createCachedGraphResolver } from "../../../../pi-webui-plugins/session-graph/graphResolver.js";
import type { SelectedFeatureTarget } from "./types";
import {
  createSessionGraphAvailabilityController,
  graphLinkSetKey,
  type SessionGraphAvailabilityControllerDependencies,
} from "./sessionGraphAvailabilityController";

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

function completeSourceStringArtifact(candidate: PluginSessionLink): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return {
    ok: true,
    link: candidate,
    text: SOURCE_STRING,
    size: new TextEncoder().encode(SOURCE_STRING).byteLength,
    sha256: "b".repeat(64),
    fetchedAt: "now",
  };
}

const HYDRATION_TARGET = "/tmp/availability-hydration-build-u.txt";
const HYDRATION_DIGEST = "98e401e9d400853bc4fe8d71523e9f0c9bed3acbaf5a3cd4c520784f6828b84b";
const HYDRATION_MODIFIED_AT = "2026-12-27T00:00:00.000Z";
const HYDRATION_BYTES = 77;
const expectedHydrationCacheKey = JSON.stringify([
  HYDRATION_TARGET,
  HYDRATION_DIGEST,
  HYDRATION_BYTES,
  HYDRATION_MODIFIED_AT,
]);

type SuccessfulHydrationArtifact = Extract<PluginSessionArtifactResult, { readonly ok: true }>;

function hydrationArtifact(candidate: PluginSessionLink): SuccessfulHydrationArtifact {
  return {
    ok: true,
    link: candidate,
    text: BUILD_U,
    size: HYDRATION_BYTES,
    sha256: HYDRATION_DIGEST,
    modifiedAt: HYDRATION_MODIFIED_AT,
    fetchedAt: "now",
  };
}

function hydrationReadFailure(candidate: PluginSessionLink): PluginSessionArtifactResult {
  return { ok: false, link: candidate, error: { code: "unavailable", message: "hydration read failed" } };
}

function primaryWithoutArtifact(hydrationLink: PluginSessionLink): PluginSessionGraphResolution {
  return {
    status: "ready",
    link: hydrationLink,
    title: "latest readable graph",
    newerUnreadable: { target: "/tmp/newer-unreadable.txt", code: "denied" },
  };
}

interface HydrationResolverState {
  primaryCalls: number;
  cachedCalls: number;
  cachedResolverInstance: ReturnType<typeof createCachedGraphResolver> | undefined;
  cachedResolverCache: Map<string, { readonly text: string; readonly ready: boolean }> | undefined;
}

function resolverWithHydrationPrimary(
  options: Parameters<NonNullable<SessionGraphAvailabilityControllerDependencies["createResolver"]>>[0],
  hydrationLink: PluginSessionLink,
  state: HydrationResolverState,
): ReturnType<typeof createCachedGraphResolver> {
  const cachedResolverInstance = createCachedGraphResolver(options);
  state.cachedResolverInstance = cachedResolverInstance;
  state.cachedResolverCache = options.cache;
  return async (source, probe, read) => {
    if (state.primaryCalls === 0) {
      state.primaryCalls += 1;
      return primaryWithoutArtifact(hydrationLink);
    }
    state.cachedCalls += 1;
    return cachedResolverInstance(source, probe, read);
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
    expect(controller.snapshot().sourceSnapshot).toEqual(status === "incomplete"
      ? { status: "incomplete", incompleteReason: "scan-budget" }
      : { status: "ready" });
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
    let probeResult: PluginSessionProbeResult | undefined;
    let artifactResult: SuccessfulHydrationArtifact | undefined;
    links.probe = (candidate, options) => {
      links.probeCalls.push({ link: candidate, options });
      probeResult = completeBuildProbe(candidate);
      return Promise.resolve(probeResult);
    };
    links.read = (candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      artifactResult = completeBuildArtifact(candidate);
      return Promise.resolve(artifactResult);
    };
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    const expectedBytes = new TextEncoder().encode(BUILD_U).byteLength;
    expect(expectedBytes).toBe(77);
    expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready", text: BUILD_U } });
    expect(links.probeCalls[0]?.options).toMatchObject({ maxBytes: 8_192, bypassCache: false, signal: expect.any(AbortSignal) });
    expect(links.readCalls[0]?.options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });
    expect(links.probeCalls[0]?.link).toBe(links.readCalls[0]?.link);
    expect(probeResult?.text).toBe(BUILD_U);
    expect(probeResult?.bytes).toBe(expectedBytes);
    expect(artifactResult?.text).toBe(BUILD_U);
    expect(artifactResult?.size).toBe(expectedBytes);
    expect(controller.snapshot().resolution?.text).toBe(BUILD_U);
    controller.dispose();
  });

  it("classifies a heading with one rail as empty through the production resolver", async () => {
    const links = createLinks();
    links.read = (candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      return Promise.resolve({
        ok: true,
        link: candidate,
        text: HEADING_WITH_ONE_RAIL,
        size: new TextEncoder().encode(HEADING_WITH_ONE_RAIL).byteLength,
        sha256: "c".repeat(64),
        fetchedAt: "now",
      });
    };
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();

    expect(controller.snapshot().status).toBe("empty");
    expect(controller.snapshot().resolution?.status).toBe("empty");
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

  it("hydrates a ready result through the production cached resolver and controller-owned map", async () => {
    const hydrationLink = link({ target: HYDRATION_TARGET });
    const links = createLinks(snapshot({ links: [hydrationLink] }));
    const resolverState: HydrationResolverState = {
      primaryCalls: 0,
      cachedCalls: 0,
      cachedResolverInstance: undefined,
      cachedResolverCache: undefined,
    };
    const controllerCacheRef: { value: Map<string, { readonly text: string; readonly ready: boolean }> | undefined } = { value: undefined };
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => {
        controllerCacheRef.value = options.cache;
        expect(options.bypassCache).toBe(false);
        return resolverWithHydrationPrimary(options, hydrationLink, resolverState);
      },
    });
    links.read = vi.fn<PluginSessionLinks["read"]>((candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      expect(candidate).toBe(hydrationLink);
      expect(options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });
      return Promise.resolve(hydrationArtifact(candidate));
    });
    expect(new TextEncoder().encode(BUILD_U).byteLength).toBe(HYDRATION_BYTES);
    controller.setTarget(target, links);
    controller.setOwners(activeOwners({ dialogVisible: true }));
    await flushMicrotasks();
    const controllerCache = controllerCacheRef.value;
    if (controllerCache === undefined) throw new Error("Controller did not provide its cache map");
    expect(resolverState.primaryCalls).toBe(1);
    expect(resolverState.cachedCalls).toBe(1);
    expect(resolverState.cachedResolverInstance).toBeDefined();
    expect(resolverState.cachedResolverCache).toBe(controllerCache);
    expect(links.probeCalls[0]?.options).toMatchObject({ maxBytes: 8_192, bypassCache: false, signal: expect.any(AbortSignal) });
    expect(links.readCalls[0]?.options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });
    expect(controller.snapshot()).toMatchObject({
      status: "ready",
      resolution: {
        status: "ready",
        text: BUILD_U,
        title: "latest readable graph",
        newerUnreadable: { target: "/tmp/newer-unreadable.txt", code: "denied" },
      },
    });
    expect(controllerCache.size).toBe(1);
    expect(controllerCache.get(expectedHydrationCacheKey)).toEqual({ text: BUILD_U, ready: true });
    controller.dispose();
  });

  it("retires an in-flight hydration without publishing or changing the existing map", async () => {
    const hydrationLink = link({ target: HYDRATION_TARGET });
    const pending = deferred<PluginSessionArtifactResult>();
    const resolverState: HydrationResolverState = {
      primaryCalls: 0,
      cachedCalls: 0,
      cachedResolverInstance: undefined,
      cachedResolverCache: undefined,
    };
    const existingEntry: { readonly text: string; readonly ready: boolean } = { text: SOURCE_STRING, ready: false };
    const controllerCacheRef: { value: Map<string, { readonly text: string; readonly ready: boolean }> | undefined } = { value: undefined };
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => {
        controllerCacheRef.value = options.cache;
        options.cache.set(expectedHydrationCacheKey, existingEntry);
        return resolverWithHydrationPrimary(options, hydrationLink, resolverState);
      },
    });
    const links = createLinks(snapshot({ links: [hydrationLink] }));
    links.read = vi.fn<PluginSessionLinks["read"]>((candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      return pending.promise;
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners({ dialogVisible: true }));
    await flushMicrotasks();
    const controllerCache = controllerCacheRef.value;
    if (controllerCache === undefined) throw new Error("Controller did not provide its cache map");
    expect(links.readCalls).toHaveLength(1);
    const before = Buffer.from(JSON.stringify([...controllerCache.entries()]));
    const projectionBeforeRetirement = controller.snapshot();
    const signal = links.readCalls[0]?.options?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    controller.dispose();
    const idleProjection = controller.snapshot();
    pending.resolve(hydrationArtifact(hydrationLink));
    await flushMicrotasks();
    expect(signal?.aborted).toBe(true);
    expect(Buffer.from(JSON.stringify([...controllerCache.entries()]))).toEqual(before);
    expect(controllerCache.get(expectedHydrationCacheKey)).toBe(existingEntry);
    expect(resolverState.primaryCalls).toBe(1);
    expect(resolverState.cachedCalls).toBe(0);
    expect(controller.snapshot()).toEqual(idleProjection);
    expect(projectionBeforeRetirement.status).toBe("loading");
  });

  it("publishes a hydration read failure using the existing error result", async () => {
    const hydrationLink = link({ target: HYDRATION_TARGET });
    const resolverState: HydrationResolverState = {
      primaryCalls: 0,
      cachedCalls: 0,
      cachedResolverInstance: undefined,
      cachedResolverCache: undefined,
    };
    const links = createLinks(snapshot({ links: [hydrationLink] }));
    links.read = vi.fn<PluginSessionLinks["read"]>((candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      return Promise.resolve(hydrationReadFailure(candidate));
    });
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => resolverWithHydrationPrimary(options, hydrationLink, resolverState),
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    expect(controller.snapshot()).toMatchObject({
      status: "error",
      resolution: { status: "error", link: hydrationLink, error: { code: "unavailable", message: "hydration read failed" } },
    });
    expect(resolverState.cachedCalls).toBe(0);
    controller.dispose();
  });

  it("keeps a manual-refresh hydration bypass out of the preexisting controller cache", async () => {
    const hydrationLink = link({ target: HYDRATION_TARGET });
    const resolverState: HydrationResolverState = {
      primaryCalls: 0,
      cachedCalls: 0,
      cachedResolverInstance: undefined,
      cachedResolverCache: undefined,
    };
    const factoryBypassModes: boolean[] = [];
    const controllerCacheRef: { value: Map<string, { readonly text: string; readonly ready: boolean }> | undefined } = { value: undefined };
    const links = createLinks(snapshot({ links: [hydrationLink] }));
    links.read = vi.fn<PluginSessionLinks["read"]>((candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      return Promise.resolve(hydrationArtifact(candidate));
    });
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => {
        controllerCacheRef.value = options.cache;
        factoryBypassModes.push(options.bypassCache === true);
        return options.bypassCache === true
          ? resolverWithHydrationPrimary(options, hydrationLink, resolverState)
          : createCachedGraphResolver(options);
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    const controllerCache = controllerCacheRef.value;
    if (controllerCache === undefined) throw new Error("Controller did not provide its cache map");
    expect(controllerCache.get(expectedHydrationCacheKey)).toEqual({ text: BUILD_U, ready: true });
    controllerCache.set(expectedHydrationCacheKey, { text: SOURCE_STRING, ready: false });
    const before = Buffer.from(JSON.stringify([...controllerCache.entries()]));

    await controller.refresh();
    await flushMicrotasks();
    expect(factoryBypassModes).toEqual([false, true]);
    expect(links.probeCalls.at(-1)?.options).toMatchObject({ maxBytes: 8_192, bypassCache: true, signal: expect.any(AbortSignal) });
    expect(links.readCalls.at(-1)?.options).toMatchObject({ bypassCache: true, signal: expect.any(AbortSignal) });
    expect(resolverState.primaryCalls).toBe(1);
    expect(resolverState.cachedCalls).toBe(1);
    expect(resolverState.cachedResolverCache).toBe(controllerCache);
    expect(Buffer.from(JSON.stringify([...controllerCache.entries()]))).toEqual(before);
    expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready", text: BUILD_U } });
    controller.dispose();
  });

  it.each([
    "target replacement",
    "service replacement",
    "branch-epoch change",
    "link-set change",
    "source-status change",
    "document hiding",
    "owner hiding",
    "dispose",
  ] as const)("does not publish or cache a completion retired by %s", async (retirement) => {
    const links = createLinks();
    const replacementService = createLinks(snapshot({ revision: 8 }));
    const pending = deferred<Extract<PluginSessionArtifactResult, { readonly ok: true }>>();
    let readCount = 0;
    links.read = (candidate, options) => {
      links.readCalls.push({ link: candidate, options });
      readCount += 1;
      return readCount === 1 ? pending.promise : Promise.resolve(completeBuildArtifact(candidate));
    };
    const caches: Map<string, { readonly text: string; readonly ready: boolean }>[] = [];
    const controller = createSessionGraphAvailabilityController({
      createResolver: (options) => {
        caches.push(options.cache);
        return createCachedGraphResolver(options);
      },
    });
    controller.setTarget(target, links);
    controller.setOwners(activeOwners());
    await flushMicrotasks();
    expect(caches).toHaveLength(1);
    expect(links.readCalls).toHaveLength(1);
    const retiredCache = caches[0];
    if (retiredCache === undefined) throw new Error("Controller did not provide a cache map");
    const retiredSignal = links.readCalls[0]?.options?.signal;

    let expectedResolverCount = 1;
    switch (retirement) {
      case "target replacement":
        controller.setTarget({ ...target, workspacePath: "/other" }, links);
        break;
      case "service replacement":
        expectedResolverCount = 2;
        controller.setTarget(target, replacementService);
        break;
      case "branch-epoch change":
        expectedResolverCount = 2;
        links.publish(snapshot({ branchEpoch: 2 }));
        break;
      case "link-set change":
        expectedResolverCount = 2;
        links.publish(snapshot({ links: [link({ id: "replacement", target: "/tmp/replacement.txt" })] }));
        break;
      case "source-status change":
        expectedResolverCount = 2;
        links.publish(snapshot({ status: "incomplete", incompleteReason: "scan-budget" }));
        break;
      case "document hiding":
        controller.setOwners(activeOwners({ documentVisible: false }));
        break;
      case "owner hiding":
        controller.setOwners(activeOwners({ railVisible: false }));
        break;
      case "dispose":
        controller.dispose();
        break;
    }
    await flushMicrotasks();
    expect(caches).toHaveLength(expectedResolverCount);
    expect(retiredSignal?.aborted).toBe(true);
    const projectionAfterRetirement = controller.snapshot();
    const cacheAfterRetirement = Buffer.from(JSON.stringify([...retiredCache.entries()]));
    pending.resolve(completeSourceStringArtifact(link()));
    await flushMicrotasks();

    expect(Buffer.from(JSON.stringify([...retiredCache.entries()]))).toEqual(cacheAfterRetirement);
    expect(controller.snapshot()).toEqual(projectionAfterRetirement);
    if (retirement !== "dispose") controller.dispose();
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
