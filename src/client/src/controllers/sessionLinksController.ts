import type { SessionLinkRecord, SessionLinksResponse, SessionUiEvent } from "../../../shared/apiTypes";
import {
  canonicalSessionLinkTarget,
  extractSessionLinks,
  projectLiveEvent,
  projectLiveVisibleParts,
  type SessionLinkLiveAccumulator,
  type SessionLinkVisiblePart,
} from "../../../shared/sessionLinks";
import type {
  PluginSessionArtifactErrorCode,
  PluginSessionArtifactResult,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
  PluginSessionProbeOptions,
  PluginSessionProbeResult,
  SessionLinkOrdinal,
} from "../plugins/types";
import type { SelectedSessionObserver } from "./sessionController";

const MAX_LIVE_JOURNAL_EVENTS = 2_000;
const MAX_LIVE_JOURNAL_BYTES = 4 * 1024 * 1024;
const MAX_LINK_ROWS = 400;
const MAX_PROJECTED_MESSAGE_BYTES = 256 * 1024;
const MAX_PROJECTED_PARTS = 1_000;
const DEFAULT_PROBE_BYTES = 8_192;
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
const LIVE_MESSAGE_SENTINEL = 2_147_483_647;
const URL_TOTAL_DEADLINE_MS = 10_000;
const URL_HEADER_DEADLINE_MS = 5_000;

interface ActiveSession {
  machineId: string;
  sessionId: string;
  cwd: string;
  branchEpoch: number;
  selectionSeq: number;
}

interface LiveJournalEntry {
  event: SessionUiEvent;
  rows: PluginSessionLink[];
  sequence: number | undefined;
  pendingIndex: number;
  bytes: number;
  truncated: boolean;
}

interface LiveCompletion {
  parts: readonly SessionLinkVisiblePart[];
  sequence: number | undefined;
  event: SessionUiEvent;
}

interface ReadOperation {
  revision: number;
  branchEpoch: number;
  incarnationAtStart: number;
  controller: AbortController;
  promise: Promise<void>;
}

interface FeatureOperation {
  controller: AbortController;
  cleanup: () => void;
}

interface ReadBodyResult {
  bytes: Uint8Array;
  observedBytes: number;
  overflowed: boolean;
}

interface ExternalResponse {
  response: Response;
  cleanup: () => void;
}

type SessionLinksSnapshotPatch = { [Key in keyof PluginSessionLinkSnapshot]?: PluginSessionLinkSnapshot[Key] | undefined };

const IDLE_SNAPSHOT: PluginSessionLinkSnapshot = freezeSnapshot({
  status: "idle",
  machineId: "",
  sessionId: "",
  sessionCwd: "",
  messageCount: 0,
  branchEpoch: 0,
  revision: 0,
  links: [],
  truncated: false,
});

export interface SessionLinksControllerDependencies {
  links(machineId: string, sessionId: string, cwd: string, signal: AbortSignal): Promise<SessionLinksResponse>;
  artifactProbe(link: PluginSessionLink, maxBytes: number, options?: Pick<PluginSessionProbeOptions, "bypassCache" | "signal">): Promise<PluginSessionProbeResult>;
  artifactRead(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>;
  urlProbe(link: PluginSessionLink, maxBytes: number, options?: Pick<PluginSessionProbeOptions, "bypassCache" | "signal">): Promise<PluginSessionProbeResult>;
  urlRead(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>;
}

export class SessionLinksController implements PluginSessionLinks, SelectedSessionObserver {
  private readonly listeners = new Set<() => void>();
  private readonly featureOperations = new Set<FeatureOperation>();
  private readonly readRevisions = new Map<string, number>();
  private readonly seenEventKeys = new Set<string>();
  private readonly liveAccumulator: SessionLinkLiveAccumulator = {};
  private branchEpochCounter = 0;
  private featureGeneration = 0;
  private shellBytes = 0;
  private active: ActiveSession | undefined;
  private snapshotValue: PluginSessionLinkSnapshot = IDLE_SNAPSHOT;
  private readOperation: ReadOperation | undefined;
  private readOperationRevision = 0;
  private latestSocketIncarnation = 0;
  private currentReadRevision = -1;
  private authoritativeSeq: number | undefined;
  private journal: LiveJournalEntry[] = [];
  private journalBytes = 0;
  private nextPendingIndex = 0;
  private journalOverflowed = false;

  constructor(private readonly dependencies: SessionLinksControllerDependencies) {}

  snapshot(): PluginSessionLinkSnapshot {
    return this.snapshotValue;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  selected(target: { machineId: string; sessionId: string; cwd: string; selectionSeq: number }): void {
    this.abortAllWork();
    const branchEpoch = ++this.branchEpochCounter;
    this.latestSocketIncarnation = 0;
    this.currentReadRevision = -1;
    this.authoritativeSeq = undefined;
    this.readRevisions.clear();
    this.resetLiveState();
    this.active = { ...target, branchEpoch };
    this.publish({
      status: "loading",
      machineId: target.machineId,
      sessionId: target.sessionId,
      sessionCwd: target.cwd,
      messageCount: 0,
      branchEpoch,
      links: [],
      truncated: false,
      error: undefined,
      incompleteReason: undefined,
    });
    void this.startRead(false);
  }

  deselected(): void {
    this.abortAllWork();
    this.active = undefined;
    this.latestSocketIncarnation = 0;
    this.currentReadRevision = -1;
    this.authoritativeSeq = undefined;
    this.readRevisions.clear();
    this.resetLiveState();
    this.publish({
      status: "idle",
      machineId: "",
      sessionId: "",
      sessionCwd: "",
      messageCount: 0,
      branchEpoch: 0,
      links: [],
      truncated: false,
      error: undefined,
      incompleteReason: undefined,
    });
  }

  branchReplaced(target: { machineId: string; sessionId: string }): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    this.abortAllWork();
    const active = this.active;
    if (active === undefined) return;
    const branchEpoch = ++this.branchEpochCounter;
    this.active = { ...active, branchEpoch };
    this.latestSocketIncarnation = 0;
    this.currentReadRevision = -1;
    this.authoritativeSeq = undefined;
    this.readRevisions.clear();
    this.resetLiveState();
    this.publish({
      status: "loading",
      machineId: active.machineId,
      sessionId: active.sessionId,
      sessionCwd: active.cwd,
      messageCount: 0,
      branchEpoch,
      links: [],
      truncated: false,
      error: undefined,
      incompleteReason: undefined,
    });
    void this.startRead(false);
  }

  liveEvent(
    target: { machineId: string; sessionId: string },
    event: SessionUiEvent,
    context: { socketIncarnation: number; seq: number | undefined },
  ): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    if (this.latestSocketIncarnation !== 0 && context.socketIncarnation !== this.latestSocketIncarnation) return;
    if (!isLinkLiveEvent(event)) return;

    const eventKey = context.seq === undefined ? undefined : `${String(context.socketIncarnation)}:${String(context.seq)}`;
    if (eventKey !== undefined && (this.seenEventKeys.has(eventKey) || this.journal.some((entry) => entry.sequence === context.seq))) return;
    if (eventKey !== undefined) {
      this.seenEventKeys.add(eventKey);
      if (this.seenEventKeys.size > MAX_LIVE_JOURNAL_EVENTS) {
        const oldest = this.seenEventKeys.values().next().value;
        if (oldest !== undefined) this.seenEventKeys.delete(oldest);
      }
    }

    if (event.type === "shell.start") {
      this.shellBytes = new TextEncoder().encode(event.command).byteLength;
      if (this.shellBytes > MAX_LIVE_JOURNAL_BYTES) {
        this.recoverDroppedJournal();
        return;
      }
      projectLiveEvent(event, this.liveAccumulator);
      return;
    }
    if (event.type === "shell.chunk") {
      if (this.liveAccumulator.shell === undefined) return;
      this.shellBytes += new TextEncoder().encode(event.chunk).byteLength;
      if (this.shellBytes > MAX_LIVE_JOURNAL_BYTES) {
        this.recoverDroppedJournal();
        return;
      }
      projectLiveEvent(event, this.liveAccumulator);
      return;
    }
    if (event.type === "shell.end" && this.liveAccumulator.shell === undefined) {
      void this.refresh();
      return;
    }
    const parts = projectLiveVisibleParts(event, this.liveAccumulator);
    if (event.type === "shell.end") this.shellBytes = 0;
    if (parts === undefined || parts.length === 0) return;
    if (this.authoritativeSeq !== undefined && context.seq !== undefined && context.seq <= this.authoritativeSeq) return;
    this.recordCompletion({ parts, sequence: context.seq, event });
  }

  subscribed(target: { machineId: string; sessionId: string }): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    void this.refresh();
  }

  joinOverflow(target: { machineId: string; sessionId: string }): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    this.retireFeatureOperations();
    this.recoverDroppedJournal();
  }

  reconnected(target: { machineId: string; sessionId: string; socketIncarnation: number }): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    if (!this.setSocketIncarnation(target)) {
      this.retireFeatureOperations();
      this.currentReadRevision = -1;
      this.readRevisions.clear();
    }
    void this.startRead(true);
  }

  sessionLinksIncarnation(target: { machineId: string; sessionId: string; socketIncarnation: number }): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    if (this.setSocketIncarnation(target)) void this.startRead(true);
  }

  discarded(target: { machineId: string; sessionId: string }): void {
    if (!this.matchesTarget(target.machineId, target.sessionId)) return;
    this.retireFeatureOperations();
    this.recoverDroppedJournal();
  }

  async refresh(): Promise<void> {
    if (this.active === undefined) return;
    await this.startRead(true);
  }

  async probe(link: PluginSessionLink, options?: PluginSessionProbeOptions): Promise<PluginSessionProbeResult> {
    const maxBytes = options?.maxBytes ?? DEFAULT_PROBE_BYTES;
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_ARTIFACT_BYTES) {
      return probeError(link, "malformed", "The probe byte limit is invalid.");
    }
    if (!this.isCurrentLink(link)) return probeError(link, "stale", "This session link is stale.");
    const operation = this.createFeatureOperation(options?.signal);
    const generation = this.featureGeneration;
    try {
      const adapterOptions = {
        ...(options?.bypassCache === true ? { bypassCache: true } : {}),
        signal: operation.controller.signal,
      };
      const result = link.kind === "url"
        ? await this.dependencies.urlProbe(link, maxBytes, adapterOptions)
        : await this.dependencies.artifactProbe(link, maxBytes, adapterOptions);
      options?.signal?.throwIfAborted();
      return !operation.controller.signal.aborted && generation === this.featureGeneration && this.isCurrentLink(link)
        ? result : probeError(link, "stale", "This session link is stale.");
    } catch (error) {
      options?.signal?.throwIfAborted();
      if (operation.controller.signal.aborted || generation !== this.featureGeneration) return probeError(link, "stale", "This session link is stale.");
      throw error;
    } finally {
      operation.cleanup();
    }
  }

  async read(link: PluginSessionLink, options?: PluginSessionProbeOptions): Promise<PluginSessionArtifactResult> {
    if (!this.isCurrentLink(link)) return artifactError(link, "stale", "This session link is stale.");
    const operation = this.createFeatureOperation(options?.signal);
    const generation = this.featureGeneration;
    try {
      const bypassCache = options?.bypassCache === true;
      const result = link.kind === "url"
        ? await this.dependencies.urlRead(link, bypassCache, operation.controller.signal)
        : await this.dependencies.artifactRead(link, bypassCache, operation.controller.signal);
      options?.signal?.throwIfAborted();
      return !operation.controller.signal.aborted && generation === this.featureGeneration && this.isCurrentLink(link)
        ? result : artifactError(link, "stale", "This session link is stale.");
    } catch (error) {
      options?.signal?.throwIfAborted();
      if (operation.controller.signal.aborted || generation !== this.featureGeneration) return artifactError(link, "stale", "This session link is stale.");
      throw error;
    } finally {
      operation.cleanup();
    }
  }

  private async startRead(preserveSnapshot: boolean): Promise<void> {
    const active = this.active;
    if (active === undefined) return;
    this.readOperation?.controller.abort();
    const controller = new AbortController();
    const revision = ++this.readOperationRevision;
    const operation: ReadOperation = {
      revision,
      branchEpoch: active.branchEpoch,
      incarnationAtStart: this.latestSocketIncarnation,
      controller,
      promise: Promise.resolve(),
    };
    operation.promise = this.performRead(operation, active, preserveSnapshot);
    this.readOperation = operation;
    try {
      await operation.promise;
    } finally {
      if (this.readOperation === operation) this.readOperation = undefined;
    }
  }

  private async performRead(operation: ReadOperation, active: ActiveSession, preserveSnapshot: boolean): Promise<void> {
    try {
      const response = await this.dependencies.links(active.machineId, active.sessionId, this.snapshotValue.sessionCwd || active.cwd, operation.controller.signal);
      if (!this.isCurrentRead(operation, active)) return;
      if (response.sessionId !== active.sessionId) {
        this.publish({ status: "error", error: "session-mismatch", incompleteReason: undefined });
        return;
      }
      const identity = this.readIdentity();
      const lastRevision = this.readRevisions.get(identity) ?? -1;
      if (response.readRevision <= lastRevision) return;
      this.readRevisions.set(identity, response.readRevision);
      this.currentReadRevision = response.readRevision;
      this.authoritativeSeq = response.seq;
      const replay = this.retainedJournal(response.seq, response.messageCount);
      const merged = this.mergeAuthoritativeLinks(response.links, response.messageCount, replay);
      this.journal = replay;
      this.journalBytes = replay.reduce((total, entry) => total + entry.bytes, 0);
      this.nextPendingIndex = replay.length;
      this.journalOverflowed = false;
      const truncated = response.truncated || merged.truncated || replay.some((entry) => entry.truncated);
      this.publish({
        status: truncated ? "incomplete" : "ready",
        machineId: active.machineId,
        sessionId: active.sessionId,
        sessionCwd: response.cwd,
        messageCount: response.messageCount,
        branchEpoch: active.branchEpoch,
        links: merged.rows,
        truncated,
        error: undefined,
        incompleteReason: truncated ? "scan-budget" : undefined,
      });
    } catch (error) {
      if (!this.isCurrentRead(operation, active) || isAbortError(error)) return;
      this.publish({
        status: "error",
        ...(preserveSnapshot ? {} : { links: [], messageCount: 0, truncated: false }),
        error: error instanceof Error ? error.message : String(error),
        incompleteReason: undefined,
      });
    }
  }

  private recordCompletion(completion: LiveCompletion): void {
    const active = this.active;
    if (active === undefined) return;
    const bytes = serializedEventBytes(completion.event);
    if (this.journal.length >= MAX_LIVE_JOURNAL_EVENTS || this.journalBytes + bytes > MAX_LIVE_JOURNAL_BYTES) {
      this.recoverDroppedJournal();
      return;
    }
    const pendingIndex = this.nextPendingIndex;
    this.nextPendingIndex += 1;
    const projected = liveRows(completion, active.sessionId, active.branchEpoch, pendingIndex);
    const rows = projected.rows;
    const entry: LiveJournalEntry = { event: completion.event, rows, sequence: completion.sequence, pendingIndex, bytes, truncated: projected.truncated };
    this.journal.push(entry);
    this.journalBytes += bytes;
    if (this.snapshotValue.status === "ready" || this.snapshotValue.status === "incomplete") {
      const materialized = rebaseRows(rows, this.snapshotValue.messageCount, pendingIndex);
      const merged = mergeLinkRows(this.snapshotValue.links, materialized);
      this.publish({
        links: merged.rows,
        ...((projected.truncated || merged.truncated) && this.snapshotValue.incompleteReason !== "journal-overflow"
          ? { status: "incomplete" as const, truncated: true, incompleteReason: "scan-budget" as const } : {}),
      });
    } else if (this.snapshotValue.status === "loading") {
      const merged = mergeLinkRows(this.snapshotValue.links, rows);
      this.publish({ links: merged.rows, truncated: this.snapshotValue.truncated || projected.truncated || merged.truncated });
    }
  }

  private retainedJournal(responseSeq: number, messageCount: number): LiveJournalEntry[] {
    const retained = this.journal.filter((entry) => entry.sequence === undefined || entry.sequence > responseSeq);
    retained.sort((left, right) => {
      if (left.sequence === undefined && right.sequence === undefined) return 0;
      if (left.sequence === undefined) return 1;
      if (right.sequence === undefined) return -1;
      return left.sequence - right.sequence;
    });
    return retained.map((entry, index) => ({
      ...entry,
      pendingIndex: index,
      rows: rebaseRows(entry.rows, messageCount, index),
    }));
  }

  private mergeAuthoritativeLinks(records: SessionLinkRecord[], messageCount: number, replay: LiveJournalEntry[]): { rows: readonly PluginSessionLink[]; truncated: boolean } {
    const authoritative = records.map((record) => linkFromRecord(record, this.active?.branchEpoch ?? 0));
    const replayRows = replay.flatMap((entry) => rebaseRows(entry.rows, messageCount, entry.pendingIndex));
    return mergeLinkRows(authoritative, replayRows);
  }

  private createFeatureOperation(callerSignal: AbortSignal | undefined): FeatureOperation {
    const controller = new AbortController();
    const onAbort = () => { controller.abort(callerSignal?.reason); };
    if (callerSignal !== undefined) {
      if (callerSignal.aborted) onAbort();
      else callerSignal.addEventListener("abort", onAbort, { once: true });
    }
    const operation: FeatureOperation = {
      controller,
      cleanup: () => {
        this.featureOperations.delete(operation);
        callerSignal?.removeEventListener("abort", onAbort);
      },
    };
    this.featureOperations.add(operation);
    return operation;
  }

  private setSocketIncarnation(target: { machineId: string; sessionId: string; socketIncarnation: number }): boolean {
    if (this.latestSocketIncarnation === target.socketIncarnation) return false;
    this.latestSocketIncarnation = target.socketIncarnation;
    this.readOperation?.controller.abort();
    this.retireFeatureOperations();
    this.authoritativeSeq = undefined;
    this.resetLiveState();
    this.currentReadRevision = -1;
    this.readRevisions.clear();
    this.readRevisions.set(this.readIdentity(), -1);
    return true;
  }

  private resetLiveState(): void {
    this.journal = [];
    this.journalBytes = 0;
    this.nextPendingIndex = 0;
    this.journalOverflowed = false;
    this.seenEventKeys.clear();
    this.shellBytes = 0;
    delete this.liveAccumulator.assistantMessage;
    delete this.liveAccumulator.shell;
  }

  private dropJournal(): void {
    this.journal = [];
    this.journalBytes = 0;
    this.nextPendingIndex = 0;
    this.journalOverflowed = false;
    this.seenEventKeys.clear();
    this.shellBytes = 0;
    delete this.liveAccumulator.assistantMessage;
    delete this.liveAccumulator.shell;
  }

  private recoverDroppedJournal(): void {
    this.dropJournal();
    this.publish({ status: "incomplete", truncated: true, incompleteReason: "journal-overflow", error: undefined });
    void this.startRead(true);
  }

  private retireFeatureOperations(): void {
    this.featureGeneration += 1;
    for (const operation of this.featureOperations) operation.controller.abort();
    this.featureOperations.clear();
  }

  private abortAllWork(): void {
    this.readOperation?.controller.abort();
    this.readOperation = undefined;
    this.retireFeatureOperations();
  }

  private isCurrentRead(operation: ReadOperation, active: ActiveSession): boolean {
    return this.readOperationRevision === operation.revision
      && this.readOperation === operation
      && this.active?.machineId === active.machineId
      && this.active.sessionId === active.sessionId
      && this.active.branchEpoch === active.branchEpoch
      && this.active.selectionSeq === active.selectionSeq
      && !operation.controller.signal.aborted
      && operation.incarnationAtStart === this.latestSocketIncarnation;
  }

  private matchesTarget(machineId: string, sessionId: string): boolean {
    return this.active?.machineId === machineId && this.active.sessionId === sessionId;
  }

  private isCurrentLink(link: PluginSessionLink): boolean {
    const active = this.active;
    if (active === undefined) return false;
    if (link.sessionId !== active.sessionId || link.branchEpoch !== active.branchEpoch) return false;
    return this.snapshotValue.links.some((candidate) => linkIdentity(candidate) === linkIdentity(link));
  }

  private readIdentity(): string {
    const active = this.active;
    if (active === undefined) return "idle";
    return `${active.machineId}\u0000${active.sessionId}\u0000${String(active.branchEpoch)}\u0000${String(this.latestSocketIncarnation)}`;
  }

  private publish(patch: SessionLinksSnapshotPatch): void {
    const merged = {
      ...this.snapshotValue,
      ...patch,
      revision: this.snapshotValue.revision + 1,
    };
    const next: PluginSessionLinkSnapshot = {
      status: merged.status ?? this.snapshotValue.status,
      machineId: merged.machineId ?? this.snapshotValue.machineId,
      sessionId: merged.sessionId ?? this.snapshotValue.sessionId,
      sessionCwd: merged.sessionCwd ?? this.snapshotValue.sessionCwd,
      messageCount: merged.messageCount ?? this.snapshotValue.messageCount,
      branchEpoch: merged.branchEpoch ?? this.snapshotValue.branchEpoch,
      revision: merged.revision,
      links: merged.links ?? this.snapshotValue.links,
      truncated: merged.truncated ?? this.snapshotValue.truncated,
      ...(merged.incompleteReason === undefined ? {} : { incompleteReason: merged.incompleteReason }),
      ...(merged.error === undefined ? {} : { error: merged.error }),
    };
    this.snapshotValue = freezeSnapshot(next);
    for (const listener of [...this.listeners]) listener();
  }
}

export async function probeSessionLinkUrl(
  link: PluginSessionLink,
  maxBytes: number,
  options?: Pick<PluginSessionProbeOptions, "bypassCache" | "signal">,
): Promise<PluginSessionProbeResult> {
  const signal = options?.signal;
  if (!isHttpUrl(link.target)) return probeError(link, "unsupported", "Only HTTP(S) artifact URLs are supported.");
  let external: ExternalResponse;
  try {
    external = await fetchExternal(link.target, signal, options?.bypassCache === true ? "no-store" : "default");
  } catch {
    signal?.throwIfAborted();
    return probeError(link, "network", "The URL could not be fetched.");
  }
  try {
    signal?.throwIfAborted();
    if (!isHttpUrl(external.response.url || link.target)) return probeError(link, "unsupported", "The artifact redirect target is unsupported.");
    if (!external.response.ok) return probeError(link, "status", `The URL returned HTTP ${String(external.response.status)}.`, external.response.status);
    const mediaType = supportedMediaType(external.response);
    if (mediaType === undefined) return probeError(link, "unsupported", "The artifact media type is unsupported.");
    const body = await readResponseBody(external.response, maxBytes);
    signal?.throwIfAborted();
    const text = decodeBody(body.bytes, body.overflowed ? maxBytes : undefined);
    return { ok: true, link, text, bytes: body.observedBytes, truncated: body.overflowed, mediaType };
  } catch (error) {
    signal?.throwIfAborted();
    return probeError(link, errorCodeForUrlBody(error), messageForUrlBody(error));
  } finally {
    external.cleanup();
  }
}

export async function readSessionLinkUrl(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult> {
  if (!isHttpUrl(link.target)) return artifactError(link, "unsupported", "Only HTTP(S) artifact URLs are supported.");
  let external: ExternalResponse;
  try {
    external = await fetchExternal(link.target, signal, bypassCache ? "no-store" : "default");
  } catch {
    signal?.throwIfAborted();
    return artifactError(link, "network", "The URL could not be fetched.");
  }
  try {
    signal?.throwIfAborted();
    if (!isHttpUrl(external.response.url || link.target)) return artifactError(link, "unsupported", "The artifact redirect target is unsupported.");
    if (!external.response.ok) return artifactError(link, "status", `The URL returned HTTP ${String(external.response.status)}.`, external.response.status);
    const mediaType = supportedMediaType(external.response);
    if (mediaType === undefined) return artifactError(link, "unsupported", "The artifact media type is unsupported.");
    const contentLength = Number(external.response.headers.get("content-length"));
    if (Number.isSafeInteger(contentLength) && contentLength > MAX_ARTIFACT_BYTES) {
      await external.response.body?.cancel();
      return artifactError(link, "too-large", "The artifact is larger than the supported limit.");
    }
    const body = await readResponseBody(external.response, MAX_ARTIFACT_BYTES);
    signal?.throwIfAborted();
    if (body.overflowed) return artifactError(link, "too-large", "The artifact is larger than the supported limit.");
    const text = decodeBody(body.bytes);
    const sha256 = await sha256Hex(body.bytes);
    signal?.throwIfAborted();
    const modifiedAt = external.response.headers.get("last-modified") ?? undefined;
    return {
      ok: true,
      link,
      text,
      size: body.bytes.byteLength,
      sha256,
      ...(modifiedAt === undefined ? {} : { modifiedAt }),
      mediaType,
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    signal?.throwIfAborted();
    return artifactError(link, errorCodeForUrlBody(error), messageForUrlBody(error));
  } finally {
    external.cleanup();
  }
}

async function fetchExternal(url: string, callerSignal: AbortSignal | undefined, cache: RequestCache): Promise<ExternalResponse> {
  const controller = new AbortController();
  const abortCaller = () => { controller.abort(callerSignal?.reason); };
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) abortCaller();
    else callerSignal.addEventListener("abort", abortCaller, { once: true });
  }
  const totalTimer = globalThis.setTimeout(() => { controller.abort(); }, URL_TOTAL_DEADLINE_MS);
  const headerTimer = globalThis.setTimeout(() => { controller.abort(); }, URL_HEADER_DEADLINE_MS);
  try {
    const response = await fetch(url, {
      credentials: "omit",
      redirect: "follow",
      signal: controller.signal,
      cache,
    });
    globalThis.clearTimeout(headerTimer);
    return {
      response,
      cleanup: () => {
        globalThis.clearTimeout(totalTimer);
        globalThis.clearTimeout(headerTimer);
        callerSignal?.removeEventListener("abort", abortCaller);
      },
    };
  } catch (error) {
    globalThis.clearTimeout(totalTimer);
    globalThis.clearTimeout(headerTimer);
    callerSignal?.removeEventListener("abort", abortCaller);
    throw error;
  }
}

async function readResponseBody(response: Response, limit: number): Promise<ReadBodyResult> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const raw = new Uint8Array(await response.arrayBuffer());
    const overflowed = raw.byteLength > limit;
    return {
      bytes: raw.slice(0, limit + 1),
      observedBytes: overflowed ? limit + 1 : raw.byteLength,
      overflowed,
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  let observedBytes = 0;
  let overflowed = false;
  let finished = false;
  while (!finished) {
    const next = await reader.read();
    if (next.done) {
      finished = true;
      continue;
    }
    const chunk = toUint8Array(next.value);
    observedBytes += chunk.byteLength;
    const remaining = limit - total;
    if (remaining <= 0 || chunk.byteLength > remaining) {
      const bytesToKeep = Math.min(chunk.byteLength, Math.max(1, remaining + 1));
      chunks.push(chunk.slice(0, bytesToKeep));
      total = Math.min(limit + 1, total + bytesToKeep);
      overflowed = true;
      await reader.cancel();
      break;
    }
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, observedBytes: overflowed ? limit + 1 : observedBytes, overflowed };
}

function decodeBody(bytes: Uint8Array, trimLimit?: number): string {
  try {
    if (trimLimit === undefined) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const text = decoder.decode(bytes.slice(0, trimLimit), { stream: true });
    for (const byte of bytes.slice(trimLimit)) decoder.decode(Uint8Array.of(byte), { stream: true });
    return text;
  } catch {
    throw new Error("invalid utf8");
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digestInput = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(digestInput).set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", digestInput);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function supportedMediaType(response: Response): string | undefined {
  const value = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (value === undefined || value === "") return undefined;
  if (value.startsWith("text/") || value === "application/json" || value === "application/x-ndjson") return value;
  return undefined;
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isLinkLiveEvent(event: SessionUiEvent): boolean {
  return event.type === "message.append"
    || event.type === "message.end"
    || event.type === "tool.end"
    || event.type === "shell.start"
    || event.type === "shell.chunk"
    || event.type === "shell.end";
}

function liveRows(completion: LiveCompletion, sessionId: string, branchEpoch: number, pendingIndex: number): { rows: PluginSessionLink[]; truncated: boolean } {
  const rows: PluginSessionLink[] = [];
  const evidence: { index: number; path: string; start: number }[] = [];
  const assistantParts: string[] = [];
  const encoder = new TextEncoder();
  let assistantLength = 0;
  let remaining = MAX_PROJECTED_MESSAGE_BYTES;
  let truncated = completion.parts.length > MAX_PROJECTED_PARTS;
  for (const part of completion.parts.slice(0, MAX_PROJECTED_PARTS)) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const bytes = encoder.encode(part.text);
    const limited = bytes.byteLength > remaining;
    const text = limited ? new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(0, remaining), { stream: true }) : part.text;
    remaining -= encoder.encode(text).byteLength;
    const offset = assistantParts.length === 0 ? 0 : assistantLength + 1;
    if (part.source.kind === "assistant") {
      assistantParts.push(text);
      assistantLength = offset + text.length;
    }
    const matches = extractSessionLinks(text);
    for (const match of matches) {
      const canonical = canonicalSessionLinkTarget(match.target);
      if (canonical === undefined) continue;
      const ordinal = { message: LIVE_MESSAGE_SENTINEL, part: pendingIndex, match: rows.length };
      const row: PluginSessionLink = {
        id: canonical.identity,
        target: canonical.target,
        ...(match.label === undefined ? {} : { label: match.label }),
        kind: canonical.kind,
        occurrences: 1,
        firstOrdinal: ordinal,
        lastOrdinal: ordinal,
        sessionId,
        branchEpoch,
        pending: true,
        ...(completion.sequence === undefined ? {} : { liveSeq: completion.sequence }),
        source: { ...part.source, ...(part.toolName === undefined ? {} : { toolName: part.toolName }) },
      };
      if (part.source.kind === "assistant") evidence.push({ index: rows.length, path: canonical.path, start: offset + match.start });
      rows.push(row);
    }
    const lastMatch = matches.at(-1);
    if (matches.length === 1_000 && lastMatch !== undefined && extractSessionLinks(text.slice(lastMatch.end)).length > 0) truncated = true;
    if (limited) {
      truncated = true;
      break;
    }
  }
  const assistantText = assistantParts.join("\n");
  for (const candidate of evidence) {
    const row = rows[candidate.index];
    if (row === undefined) continue;
    const verification = liveVerification(candidate.path, assistantText, candidate.start, row.lastOrdinal);
    if (verification !== undefined) row.verification = verification;
  }
  return { rows, truncated };
}

function liveVerification(path: string, text: string, matchStart: number, ordinal: SessionLinkOrdinal): PluginSessionLink["verification"] {
  const basename = /^https?:/iu.test(path) ? new URL(path).pathname.split("/").at(-1) ?? "" : path.split(/[\\/]/u).at(-1) ?? "";
  const digest = basename.match(/[0-9a-f]{64}/giu)?.at(-1)?.toLowerCase();
  if (digest === undefined) return undefined;
  const lineStart = text.lastIndexOf("\n", Math.max(0, matchStart - 1)) + 1;
  const lineEnd = text.indexOf("\n", matchStart);
  const ownLine = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  const nextLine = lineEnd < 0 ? undefined : text.slice(lineEnd + 1).split("\n").find((line) => line.trim() !== "");
  const fingerprint = [ownLine, nextLine]
    .map((line) => line === undefined ? undefined : /^\s*Fingerprint:\s*sha256:([0-9a-f]{64})\s*$/iu.exec(line)?.[1]?.toLowerCase())
    .find((value) => value !== undefined);
  return { digest, ...(fingerprint === undefined ? {} : { fingerprint }), ordinal };
}

function linkFromRecord(record: SessionLinkRecord, branchEpoch: number): PluginSessionLink {
  return {
    id: record.id,
    target: record.target,
    ...(record.label === undefined ? {} : { label: record.label }),
    kind: record.kind,
    occurrences: record.occurrences,
    firstOrdinal: { ...record.firstOrdinal },
    lastOrdinal: { ...record.lastOrdinal },
    sessionId: record.sessionId,
    branchEpoch,
    source: { ...record.source },
    ...(record.verification === undefined ? {} : { verification: { ...record.verification, ordinal: { ...record.verification.ordinal } } }),
  };
}

function rebaseRows(rows: readonly PluginSessionLink[], messageCount: number, pendingIndex: number): PluginSessionLink[] {
  return rows.map((row, match) => {
    const ordinal = { message: messageCount + pendingIndex, part: 0, match };
    return {
      ...row,
      firstOrdinal: ordinal,
      lastOrdinal: ordinal,
      ...(row.verification === undefined ? {} : { verification: { ...row.verification, ordinal } }),
    };
  });
}

function cloneLink(link: PluginSessionLink): PluginSessionLink {
  return {
    ...link,
    firstOrdinal: { ...link.firstOrdinal },
    lastOrdinal: { ...link.lastOrdinal },
    source: { ...link.source },
    ...(link.verification === undefined ? {} : { verification: { ...link.verification, ordinal: { ...link.verification.ordinal } } }),
  };
}

function mergeLinkRows(base: readonly PluginSessionLink[], additions: readonly PluginSessionLink[]): { rows: readonly PluginSessionLink[]; truncated: boolean } {
  const rows = new Map<string, PluginSessionLink>();
  for (const row of base) rows.set(linkIdentity(row), cloneLink(row));
  for (const incoming of additions) {
    const identity = linkIdentity(incoming);
    const existing = rows.get(identity);
    if (existing === undefined) {
      rows.set(identity, cloneLink(incoming));
      continue;
    }
    rows.set(identity, mergeLink(existing, incoming));
  }
  return {
    rows: [...rows.values()]
      .sort((left, right) => compareOrdinal(left.lastOrdinal, right.lastOrdinal) || left.id.localeCompare(right.id))
      .slice(-MAX_LINK_ROWS),
    truncated: rows.size > MAX_LINK_ROWS,
  };
}

function mergeLink(existing: PluginSessionLink, incoming: PluginSessionLink): PluginSessionLink {
  const incomingIsLater = compareOrdinal(incoming.lastOrdinal, existing.lastOrdinal) > 0;
  const verification = greaterVerification(existing.verification, incoming.verification);
  const merged: PluginSessionLink = {
    ...existing,
    occurrences: existing.occurrences + incoming.occurrences,
    firstOrdinal: compareOrdinal(incoming.firstOrdinal, existing.firstOrdinal) < 0 ? { ...incoming.firstOrdinal } : { ...existing.firstOrdinal },
    lastOrdinal: incomingIsLater ? { ...incoming.lastOrdinal } : { ...existing.lastOrdinal },
    ...(verification === undefined ? {} : { verification }),
    ...(existing.pending === true || incoming.pending === true ? { pending: true as const } : {}),
    ...(incoming.liveSeq !== undefined && (existing.liveSeq === undefined || incoming.liveSeq > existing.liveSeq) ? { liveSeq: incoming.liveSeq } : existing.liveSeq === undefined ? {} : { liveSeq: existing.liveSeq }),
  };
  if (incomingIsLater) {
    merged.target = incoming.target;
    merged.kind = incoming.kind;
    merged.source = { ...incoming.source };
    if (incoming.label === undefined) delete merged.label;
    else merged.label = incoming.label;
  }
  return merged;
}

function greaterVerification(
  left: PluginSessionLink["verification"],
  right: PluginSessionLink["verification"],
): PluginSessionLink["verification"] | undefined {
  if (left === undefined) return right === undefined ? undefined : { ...right, ordinal: { ...right.ordinal } };
  if (right === undefined) return { ...left, ordinal: { ...left.ordinal } };
  return compareOrdinal(right.ordinal, left.ordinal) > 0
    ? { ...right, ordinal: { ...right.ordinal } }
    : { ...left, ordinal: { ...left.ordinal } };
}

function linkIdentity(link: PluginSessionLink): string {
  return canonicalSessionLinkTarget(link.target)?.identity ?? `${link.kind}\u0000${link.target}`;
}

function compareOrdinal(left: SessionLinkOrdinal, right: SessionLinkOrdinal): number {
  return left.message - right.message || left.part - right.part || left.match - right.match;
}

function freezeSnapshot(snapshot: PluginSessionLinkSnapshot): PluginSessionLinkSnapshot {
  const links = Object.freeze(snapshot.links.map((link) => Object.freeze({
    ...link,
    firstOrdinal: Object.freeze({ ...link.firstOrdinal }),
    lastOrdinal: Object.freeze({ ...link.lastOrdinal }),
    source: Object.freeze({ ...link.source }),
    ...(link.verification === undefined ? {} : { verification: Object.freeze({ ...link.verification, ordinal: Object.freeze({ ...link.verification.ordinal }) }) }),
  })));
  const next: PluginSessionLinkSnapshot = { ...snapshot, links };
  if (next.error === undefined) delete next.error;
  if (next.incompleteReason === undefined) delete next.incompleteReason;
  return Object.freeze(next);
}

function serializedEventBytes(event: SessionUiEvent): number {
  return new TextEncoder().encode(JSON.stringify(event)).byteLength;
}

function probeError(link: PluginSessionLink, code: PluginSessionArtifactErrorCode, message: string, status?: number): PluginSessionProbeResult {
  return { ok: false, link, text: "", bytes: 0, truncated: false, error: { code, message, ...(status === undefined ? {} : { status }) } };
}

function artifactError(link: PluginSessionLink, code: PluginSessionArtifactErrorCode, message: string, status?: number): PluginSessionArtifactResult {
  return { ok: false, link, error: { code, message, ...(status === undefined ? {} : { status }) } };
}

function errorCodeForUrlBody(error: unknown): "malformed" | "too-large" | "network" {
  if (error instanceof Error && error.message === "invalid utf8") return "malformed";
  if (error instanceof Error && error.message === "too large") return "too-large";
  return "network";
}

function messageForUrlBody(error: unknown): string {
  if (error instanceof Error && error.message === "invalid utf8") return "The artifact is not valid UTF-8.";
  if (error instanceof Error && error.message === "too large") return "The artifact is larger than the supported limit.";
  return "The URL could not be fetched.";
}

function toUint8Array(value: Uint8Array | ArrayBuffer): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}
