import {
  createCachedGraphResolver,
  resolveLatestGraph,
  type GraphResolution,
} from "../../../../pi-webui-plugins/session-graph/graphResolver";
import type {
  PluginSessionGraphAvailability,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
} from "../plugins/types";
import { selectedFeatureTargetKey, type SelectedFeatureTarget } from "./types";

const REVALIDATION_DELAY_MS = 30_000;
const OPERATION_DEADLINE_MS = 30_000;

type Timer = ReturnType<typeof globalThis.setTimeout>;
type GraphResolver = typeof resolveLatestGraph;

interface Owners {
  readonly railVisible: boolean;
  readonly dialogVisible: boolean;
  readonly documentVisible: boolean;
}

interface Operation {
  readonly token: number;
  readonly targetKey: string;
  readonly service: PluginSessionLinks;
  readonly sourceSnapshot: PluginSessionLinkSnapshot;
  readonly linkSetKey: string;
  readonly controller: AbortController;
  readonly startedAt: number;
  expired: boolean;
}

interface SourceProjection {
  readonly status: "ready" | "incomplete";
  readonly incompleteReason?: "scan-budget" | "journal-overflow";
}

export interface SessionGraphAvailabilityControllerDependencies {
  resolveLatestGraph?: typeof resolveLatestGraph;
  createResolver?: typeof createCachedGraphResolver;
  now?: () => number;
  setTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof globalThis.setTimeout>;
  clearTimeout?: (timer: ReturnType<typeof globalThis.setTimeout>) => void;
  onChange?: (value: PluginSessionGraphAvailability) => void;
}

export interface SessionGraphAvailabilityController {
  setTarget(target: SelectedFeatureTarget | undefined, links: PluginSessionLinks | undefined): void;
  setOwners(owners: Owners): void;
  refresh(): Promise<void>;
  snapshot(): PluginSessionGraphAvailability;
  dispose(): void;
}

export function graphLinkSetKey(snapshot: PluginSessionLinkSnapshot): string {
  return JSON.stringify([
    snapshot.machineId,
    snapshot.sessionId,
    snapshot.branchEpoch,
    ...snapshot.links.map((link) => [
      link.id,
      link.target,
      link.kind,
      link.firstOrdinal,
      link.lastOrdinal,
    ]),
  ]);
}

/** Owns one shared graph resolution for the Activity Rail and graph dialog. */
export function createSessionGraphAvailabilityController(
  dependencies: SessionGraphAvailabilityControllerDependencies = {},
): SessionGraphAvailabilityController {
  const now = dependencies.now ?? Date.now;
  const schedule = dependencies.setTimeout ?? ((callback, delayMs) => globalThis.setTimeout(callback, delayMs));
  const cancel = dependencies.clearTimeout ?? ((timer) => { globalThis.clearTimeout(timer); });
  const onChange = dependencies.onChange;
  const customResolver = dependencies.resolveLatestGraph;
  const customFactory = dependencies.createResolver;

  let target: SelectedFeatureTarget | undefined;
  let targetKey: string | undefined;
  let service: PluginSessionLinks | undefined;
  let unsubscribe: (() => void) | undefined;
  let sourceSnapshot: PluginSessionLinkSnapshot | undefined;
  let owners: Owners = { railVisible: false, dialogVisible: false, documentVisible: true };
  let projection: PluginSessionGraphAvailability = { status: "idle" };
  let operation: Operation | undefined;
  let nextOperationToken = 0;
  let refreshToken = 0;
  let refreshInFlight = false;
  let revalidationTimer: Timer | undefined;
  let deadlineTimer: Timer | undefined;
  let disposed = false;
  let classificationCache = new Map<string, { readonly text: string; readonly ready: boolean }>();

  function isActive(): boolean {
    return !disposed
      && (owners.railVisible || owners.dialogVisible)
      && owners.documentVisible
      && target !== undefined
      && service !== undefined;
  }

  function publish(next: PluginSessionGraphAvailability): void {
    projection = next;
    onChange?.(next);
  }

  function publishSourceStatus(snapshot: PluginSessionLinkSnapshot): void {
    const retained = {
      ...(projection.resolution === undefined ? {} : { resolution: projection.resolution }),
      ...(projection.sourceSnapshot === undefined ? {} : { sourceSnapshot: projection.sourceSnapshot }),
    };
    if (snapshot.status === "idle") {
      publish({ status: "idle", snapshotRevision: snapshot.revision, ...retained });
      return;
    }
    if (snapshot.status === "loading") {
      publish({ status: "loading", snapshotRevision: snapshot.revision, ...retained });
      return;
    }
    publish({ status: "error", snapshotRevision: snapshot.revision, ...retained });
  }

  function sourceProjection(snapshot: PluginSessionLinkSnapshot): SourceProjection {
    if (snapshot.status === "ready") return { status: "ready" };
    return {
      status: "incomplete",
      ...(snapshot.incompleteReason === "scan-budget" || snapshot.incompleteReason === "journal-overflow"
        ? { incompleteReason: snapshot.incompleteReason }
        : {}),
    };
  }

  function operationMatchesCurrent(candidate: Operation): boolean {
    const currentTarget = target;
    const current = service?.snapshot();
    if (currentTarget === undefined || current === undefined) return false;
    return isActive()
      && operation === candidate
      && candidate.token === nextOperationToken
      && !candidate.controller.signal.aborted
      && targetKey === candidate.targetKey
      && service === candidate.service
      && current.machineId === currentTarget.machineId
      && current.sessionId === currentTarget.sessionId
      && current.sessionCwd === currentTarget.workspacePath
      && current.machineId === candidate.sourceSnapshot.machineId
      && current.sessionId === candidate.sourceSnapshot.sessionId
      && current.branchEpoch === candidate.sourceSnapshot.branchEpoch
      && current.status === candidate.sourceSnapshot.status
      && current.incompleteReason === candidate.sourceSnapshot.incompleteReason
      && graphLinkSetKey(current) === candidate.linkSetKey;
  }

  function clearDeadline(): void {
    if (deadlineTimer === undefined) return;
    cancel(deadlineTimer);
    deadlineTimer = undefined;
  }

  function clearRevalidationTimer(): void {
    if (revalidationTimer === undefined) return;
    cancel(revalidationTimer);
    revalidationTimer = undefined;
  }

  function retireOperation(): void {
    nextOperationToken += 1;
    const current = operation;
    operation = undefined;
    clearDeadline();
    if (current !== undefined) current.controller.abort();
  }

  function scheduleRevalidation(): void {
    if (!isActive() || operation !== undefined || refreshInFlight || revalidationTimer !== undefined) return;
    revalidationTimer = schedule(() => {
      revalidationTimer = undefined;
      const current = sourceSnapshot;
      if (!isActive() || current === undefined) return;
      if (current.status === "ready" || current.status === "incomplete") {
        void startResolution(current, true);
      } else {
        publishSourceStatus(current);
      }
    }, REVALIDATION_DELAY_MS);
  }

  function finishOperation(candidate: Operation): void {
    if (operation !== candidate) return;
    operation = undefined;
    clearDeadline();
  }

  function resolverFor(options: Parameters<typeof createCachedGraphResolver>[0]): GraphResolver {
    if (customFactory !== undefined) return customFactory(options);
    if (customResolver !== undefined) return customResolver;
    return createCachedGraphResolver(options);
  }

  function retainWhileLoading(snapshot: PluginSessionLinkSnapshot): PluginSessionGraphAvailability {
    return {
      status: "loading",
      snapshotRevision: snapshot.revision,
      ...(projection.resolution === undefined ? {} : { resolution: projection.resolution }),
      ...(projection.sourceSnapshot === undefined ? {} : { sourceSnapshot: projection.sourceSnapshot }),
    };
  }

  function expireOperation(candidate: Operation, rejectDeadline: (error: unknown) => void): void {
    if (operation !== candidate || candidate.expired) return;
    candidate.expired = true;
    const error = new Error("Session graph resolution exceeded its deadline.");
    candidate.controller.abort(error);
    rejectDeadline(error);
  }

  async function resolveWithHydration(
    resolver: GraphResolver,
    candidate: Operation,
    sourceSnapshot: PluginSessionLinkSnapshot,
    probe: PluginSessionLinks["probe"],
    read: PluginSessionLinks["read"],
  ): Promise<GraphResolution> {
    const primary = await resolver(sourceSnapshot, probe, read);
    if (primary.status !== "ready" || primary.artifact !== undefined || primary.link === undefined) return primary;
    if (!operationMatchesCurrent(candidate)) return primary;

    const hydrationLink = primary.link;
    const artifact = await read(hydrationLink);
    if (!artifact.ok) return { status: "error", link: hydrationLink, error: artifact.error };
    if (!operationMatchesCurrent(candidate)) return primary;

    const hydratedSnapshot: PluginSessionLinkSnapshot = { ...sourceSnapshot, links: [hydrationLink] };
    const hydratedRead: PluginSessionLinks["read"] = () => Promise.resolve(artifact);
    const checked = await resolver(hydratedSnapshot, probe, hydratedRead);
    if (!operationMatchesCurrent(candidate)) return primary;
    return checked.status === "ready"
      ? {
        ...checked,
        ...(primary.title === undefined ? {} : { title: primary.title }),
        ...(primary.newerUnreadable === undefined ? {} : { newerUnreadable: primary.newerUnreadable }),
      }
      : checked;
  }

  async function startResolution(snapshot: PluginSessionLinkSnapshot, bypassCache: boolean): Promise<void> {
    if (!isActive() || service === undefined || targetKey === undefined) return;
    if (snapshot.status !== "ready" && snapshot.status !== "incomplete") return;

    retireOperation();
    clearRevalidationTimer();
    const currentService = service;
    const candidate: Operation = {
      token: ++nextOperationToken,
      targetKey,
      service: currentService,
      sourceSnapshot: snapshot,
      linkSetKey: graphLinkSetKey(snapshot),
      controller: new AbortController(),
      startedAt: now(),
      expired: false,
    };
    operation = candidate;
    publish(retainWhileLoading(snapshot));

    const resolver = resolverFor({
      cache: classificationCache,
      bypassCache,
      isCurrent: () => operationMatchesCurrent(candidate),
    });
    const probe: PluginSessionLinks["probe"] = (link, options) => currentService.probe(link, {
      ...options,
      bypassCache,
      signal: candidate.controller.signal,
    });
    const read: PluginSessionLinks["read"] = (link, options) => currentService.read(link, {
      ...options,
      bypassCache,
      signal: candidate.controller.signal,
    });

    let rejectDeadline!: (error: unknown) => void;
    const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
    deadlineTimer = schedule(() => { expireOperation(candidate, rejectDeadline); }, OPERATION_DEADLINE_MS);

    const resolutionPromise = resolveWithHydration(resolver, candidate, snapshot, probe, read);
    void resolutionPromise.catch(() => undefined);
    try {
      const result = await Promise.race([resolutionPromise, deadline]);
      if (now() - candidate.startedAt >= OPERATION_DEADLINE_MS) expireOperation(candidate, rejectDeadline);
      if (candidate.expired) throw new Error("Session graph resolution exceeded its deadline.");
      if (!operationMatchesCurrent(candidate)) return;
      finishOperation(candidate);
      if (result.status === "error" && result.error?.code === "stale") {
        scheduleRevalidation();
        return;
      }
      publish({
        status: result.status,
        resolution: result,
        snapshotRevision: snapshot.revision,
        sourceSnapshot: sourceProjection(snapshot),
      });
      scheduleRevalidation();
    } catch (error) {
      if (operation !== candidate) return;
      finishOperation(candidate);
      if (candidate.expired) {
        publish({
          status: "error",
          resolution: {
            status: "error",
            error: { code: "unavailable", message: "Session graph resolution exceeded its deadline." },
          },
          snapshotRevision: snapshot.revision,
          sourceSnapshot: sourceProjection(snapshot),
        });
        scheduleRevalidation();
        return;
      }
      if (!isActive() || candidate.controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      publish({
        status: "error",
        resolution: { status: "error", error: { code: "unavailable", message } },
        snapshotRevision: snapshot.revision,
        sourceSnapshot: sourceProjection(snapshot),
      });
      scheduleRevalidation();
    }
  }

  function snapshotMatchesTarget(snapshot: PluginSessionLinkSnapshot): boolean {
    const currentTarget = target ?? { machineId: "", sessionId: "", workspacePath: "" };
    return snapshot.machineId === currentTarget.machineId
      && snapshot.sessionId === currentTarget.sessionId
      && snapshot.sessionCwd === currentTarget.workspacePath;
  }

  function handleSnapshot(next: PluginSessionLinkSnapshot): void {
    if (disposed || service === undefined) return;
    const previous = sourceSnapshot;
    sourceSnapshot = next;
    if (refreshInFlight) return;

    const statusChanged = previous?.status !== next.status;
    const reasonChanged = previous?.incompleteReason !== next.incompleteReason;
    const linksChanged = previous === undefined || graphLinkSetKey(previous) !== graphLinkSetKey(next);
    if (next.status !== "ready" && next.status !== "incomplete") {
      retireOperation();
      clearRevalidationTimer();
      publishSourceStatus(next);
      return;
    }
    if (!snapshotMatchesTarget(next)) {
      retireOperation();
      clearRevalidationTimer();
      publish({ status: "loading", snapshotRevision: next.revision });
      return;
    }
    if (!statusChanged && !reasonChanged && !linksChanged) return;

    retireOperation();
    clearRevalidationTimer();
    if (isActive()) void startResolution(next, false);
  }

  function subscribe(nextService: PluginSessionLinks): void {
    unsubscribe = nextService.subscribe(() => {
      if (service !== nextService || disposed) return;
      handleSnapshot(nextService.snapshot());
    });
  }

  function setTarget(nextTarget: SelectedFeatureTarget | undefined, nextService: PluginSessionLinks | undefined): void {
    if (disposed) return;
    const nextKey = nextTarget === undefined ? undefined : selectedFeatureTargetKey(nextTarget);
    if (targetKey === nextKey && service === nextService) return;

    retireOperation();
    clearRevalidationTimer();
    unsubscribe?.();
    unsubscribe = undefined;
    target = nextTarget === undefined ? undefined : { ...nextTarget };
    targetKey = nextKey;
    service = nextService;
    sourceSnapshot = undefined;
    classificationCache = new Map();
    refreshInFlight = false;
    ++refreshToken;
    publish({ status: "idle" });

    if (target === undefined || service === undefined) return;
    sourceSnapshot = service.snapshot();
    subscribe(service);
    if (!isActive()) return;
    if (sourceSnapshot.status === "ready" || sourceSnapshot.status === "incomplete") {
      if (snapshotMatchesTarget(sourceSnapshot)) void startResolution(sourceSnapshot, false);
      else publish({ status: "loading", snapshotRevision: sourceSnapshot.revision });
    } else {
      publishSourceStatus(sourceSnapshot);
    }
  }

  function setOwners(nextOwners: Owners): void {
    if (disposed) return;
    const wasActive = isActive();
    const wasDocumentVisible = owners.documentVisible;
    owners = { ...nextOwners };
    const isNowActive = isActive();
    if (!isNowActive) {
      retireOperation();
      clearRevalidationTimer();
      return;
    }
    if (!wasActive || (!wasDocumentVisible && nextOwners.documentVisible)) {
      const current = sourceSnapshot ?? service?.snapshot();
      if (current === undefined || refreshInFlight) return;
      if (current.status === "ready" || current.status === "incomplete") {
        if (snapshotMatchesTarget(current)) void startResolution(current, false);
        else publish({ status: "loading", snapshotRevision: current.revision });
      } else {
        publishSourceStatus(current);
      }
    }
  }

  async function refresh(): Promise<void> {
    if (!isActive() || service === undefined) return;
    const currentService = service;
    const requestToken = ++refreshToken;
    refreshInFlight = true;
    retireOperation();
    clearRevalidationTimer();
    if (sourceSnapshot !== undefined) publish(retainWhileLoading(sourceSnapshot));

    try {
      await currentService.refresh();
      if (disposed || requestToken !== refreshToken || service !== currentService || !isActive()) return;
      const current = currentService.snapshot();
      sourceSnapshot = current;
      refreshInFlight = false;
      if (current.status === "ready" || current.status === "incomplete") {
        if (snapshotMatchesTarget(current)) await startResolution(current, true);
        else publish({ status: "loading", snapshotRevision: current.revision });
      } else {
        publishSourceStatus(current);
      }
    } catch (error) {
      if (disposed || requestToken !== refreshToken || service !== currentService || !isActive()) return;
      const message = error instanceof Error ? error.message : String(error);
      publish({
        status: "error",
        resolution: { status: "error", error: { code: "unavailable", message } },
        ...(sourceSnapshot === undefined ? {} : { snapshotRevision: sourceSnapshot.revision }),
        ...(projection.sourceSnapshot === undefined ? {} : { sourceSnapshot: projection.sourceSnapshot }),
      });
    } finally {
      if (requestToken === refreshToken) {
        refreshInFlight = false;
        scheduleRevalidation();
      }
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    ++refreshToken;
    unsubscribe?.();
    unsubscribe = undefined;
    retireOperation();
    clearRevalidationTimer();
    sourceSnapshot = undefined;
    target = undefined;
    targetKey = undefined;
    service = undefined;
    publish({ status: "idle" });
  }

  return { setTarget, setOwners, refresh, snapshot: () => projection, dispose };
}
