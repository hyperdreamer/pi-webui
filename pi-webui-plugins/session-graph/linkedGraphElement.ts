import type {
  ActivityRailContext,
  PluginSessionArtifactResult,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
} from "@hyperdreamer/pi-webui/plugin-api";
import { resolveLatestGraph, type GraphResolution } from "./graphResolver.js";

export const sessionLinkedGraphTagName = "session-linked-graph";

interface CachedArtifact {
  readonly key: string;
  readonly artifact: PluginSessionArtifactResult & { ok: true };
}

interface CacheIdentity {
  readonly service: PluginSessionLinks;
  readonly machineId: string;
  readonly sessionId: string;
  readonly branchEpoch: number;
}

interface ElementState {
  readonly kind: "idle" | "loading" | "empty" | "ready" | "error" | "incomplete";
  readonly resolution?: GraphResolution;
  readonly message?: string;
  readonly incompleteReason?: PluginSessionLinkSnapshot["incompleteReason"];
  readonly incompleteSnapshot?: boolean;
}

export function defineSessionLinkedGraphElement(): void {
  if (typeof customElements !== "undefined" && !customElements.get(sessionLinkedGraphTagName)) {
    customElements.define(sessionLinkedGraphTagName, SessionLinkedGraphElement);
  }
}

// The plugin is also imported by the non-browser contribution test.
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class NoopElement {}
function noopElementConstructor(): typeof HTMLElement {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return NoopElement as unknown as typeof HTMLElement;
}
const BaseElement: typeof HTMLElement = typeof HTMLElement === "undefined" ? noopElementConstructor() : HTMLElement;

class SessionLinkedGraphElement extends BaseElement {
  private contextValue: ActivityRailContext | undefined;
  private service: PluginSessionLinks | undefined;
  private unsubscribe: (() => void) | undefined;
  private snapshotValue: PluginSessionLinkSnapshot | undefined;
  private state: ElementState = { kind: "idle" };
  private connected = false;
  private operationRevision = 0;
  private operationController: AbortController | undefined;
  private refreshGeneration = 0;
  private refreshInFlightToken: number | undefined;
  private readonly cache = new Map<string, CachedArtifact>();
  private readonly latestCacheKeyByTarget = new Map<string, string>();
  private cacheIdentity: CacheIdentity | undefined;
  private readonly root: ShadowRoot;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  set context(value: ActivityRailContext | undefined) {
    const previousSessionId = this.contextSessionId();
    // Tests and older hosts may omit machine from the runtime context.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    const previousMachineId = this.contextValue?.machine?.id;
    const nextService = value?.sessionLinks;
    const identityChanged = nextService !== this.service;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    const selectionChanged = previousSessionId !== selectedSessionId(value) || previousMachineId !== value?.machine?.id;
    this.contextValue = value;
    if (!identityChanged && !selectionChanged) {
      this.render();
      return;
    }
    this.stopOperation();
    this.cancelRefresh();
    if (identityChanged) {
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      this.service = nextService;
    }
    this.clearArtifactCache();
    this.snapshotValue = nextService?.snapshot();
    this.state = stateForSnapshot(this.snapshotValue);
    if (this.connected && identityChanged && nextService !== undefined) this.subscribe(nextService);
    this.render();
    if (this.connected) void this.resolveCurrent(false);
  }

  connectedCallback(): void {
    if (this.connected) return;
    this.connected = true;
    const service = this.contextValue?.sessionLinks;
    if (service !== undefined) {
      this.service = service;
      this.snapshotValue = service.snapshot();
      this.state = stateForSnapshot(this.snapshotValue);
      this.subscribe(service);
    }
    this.render();
    void this.resolveCurrent(false);
  }

  disconnectedCallback(): void {
    if (!this.connected) return;
    this.connected = false;
    this.stopOperation();
    this.cancelRefresh();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private subscribe(service: PluginSessionLinks): void {
    this.unsubscribe = service.subscribe(() => {
      if (!this.connected || this.service !== service) return;
      const next = service.snapshot();
      if (next.revision === this.snapshotValue?.revision) return;
      this.snapshotValue = next;
      this.state = stateForSnapshot(next);
      this.stopOperation();
      const refreshPending = this.refreshInFlightToken !== undefined;
      this.render();
      this.contextValue?.host.requestRender();
      if (!refreshPending) void this.resolveCurrent(false);
    });
  }

  private async resolveCurrent(bypassCache: boolean): Promise<void> {
    const service = this.service;
    const snapshot = this.snapshotValue;
    const context = this.contextValue;
    if (!this.connected || service === undefined || snapshot === undefined || context === undefined) return;
    if (snapshot.status !== "ready" && snapshot.status !== "incomplete") return;
    if (this.contextSessionId() !== snapshot.sessionId) return;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    const machineId = context.machine?.id;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (machineId !== undefined && machineId !== snapshot.machineId) return;

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    this.ensureCacheIdentity(service, snapshot, machineId ?? snapshot.machineId);
    const revision = ++this.operationRevision;
    const controller = new AbortController();
    this.operationController?.abort();
    this.operationController = controller;
    this.state = { kind: "loading" };
    this.render();
    const sessionId = snapshot.sessionId;
    const branchEpoch = snapshot.branchEpoch;
    const read = async (link: PluginSessionLink): Promise<PluginSessionArtifactResult> => {
      if (!bypassCache) {
        const cached = this.cachedArtifact(link);
        if (cached !== undefined) return cached;
      }
      const result = await service.read(link, bypassCache ? { bypassCache: true, signal: controller.signal } : { signal: controller.signal });
      if (result.ok && this.isCurrentOperation(revision, service, sessionId, branchEpoch, controller)) {
        this.cacheArtifact(result);
      }
      return result;
    };

    try {
      let resolution = await resolveLatestGraph(snapshot, (link, options) => service.probe(link, { ...options, signal: controller.signal }), read);
      if (!this.isCurrentOperation(revision, service, sessionId, branchEpoch, controller)) return;
      if (resolution.status === "ready" && resolution.artifact === undefined && resolution.link !== undefined) {
        const selectedResolution = resolution;
        const selectedLink: PluginSessionLink = resolution.link;
        const artifact = await read(selectedLink);
        if (!this.isCurrentOperation(revision, service, sessionId, branchEpoch, controller)) return;
        if (!artifact.ok) {
          resolution = { status: "error", error: artifact.error };
        } else {
          const hydrated = await resolveLatestGraph(
            { ...snapshot, links: [selectedLink] },
            (link) => Promise.resolve({ ok: true as const, link, text: artifact.text, bytes: artifact.size, truncated: true }),
            () => Promise.resolve(artifact),
          );
          resolution = hydrated.status === "ready"
            ? {
              ...hydrated,
              ...(selectedResolution.title === undefined ? {} : { title: selectedResolution.title }),
              ...(selectedResolution.newerUnreadable === undefined ? {} : { newerUnreadable: selectedResolution.newerUnreadable }),
            }
            : hydrated;
        }
      }
      if (!this.isCurrentOperation(revision, service, sessionId, branchEpoch, controller)) return;
      this.state = resolution.status === "ready"
        ? { kind: "ready", resolution, ...(snapshot.status === "incomplete" ? { incompleteSnapshot: true, ...(snapshot.incompleteReason === undefined ? {} : { incompleteReason: snapshot.incompleteReason }) } : {}) }
        : resolution.status === "error"
          ? { kind: "error", resolution }
          : resolution.status === "incomplete"
            ? { kind: "incomplete", resolution, ...(resolution.incompleteReason === undefined ? {} : { incompleteReason: resolution.incompleteReason }) }
            : snapshot.status === "incomplete"
              ? { kind: "incomplete", resolution, ...(snapshot.incompleteReason === undefined ? {} : { incompleteReason: snapshot.incompleteReason, message: snapshot.incompleteReason }) }
              : { kind: "empty", resolution };
      this.render();
    } catch (error) {
      if (!this.isCurrentOperation(revision, service, sessionId, branchEpoch, controller)) return;
      this.state = { kind: "error", message: formatError(error) };
      this.render();
    }
  }

  private isCurrentOperation(
    revision: number,
    service: PluginSessionLinks,
    sessionId: string,
    branchEpoch: number,
    controller: AbortController,
  ): boolean {
    const current = this.snapshotValue;
    return this.connected
      && revision === this.operationRevision
      && service === this.service
      && !controller.signal.aborted
      && current?.sessionId === sessionId
      && current.branchEpoch === branchEpoch
      && this.contextSessionId() === sessionId;
  }

  private stopOperation(): void {
    this.operationRevision += 1;
    this.operationController?.abort();
    this.operationController = undefined;
  }

  private ensureCacheIdentity(service: PluginSessionLinks, snapshot: PluginSessionLinkSnapshot, machineId: string): void {
    const current: CacheIdentity = {
      service,
      machineId,
      sessionId: snapshot.sessionId,
      branchEpoch: snapshot.branchEpoch,
    };
    const previous = this.cacheIdentity;
    if (previous?.service !== current.service
      || previous.machineId !== current.machineId
      || previous.sessionId !== current.sessionId
      || previous.branchEpoch !== current.branchEpoch) {
      this.clearArtifactCache();
      this.cacheIdentity = current;
    }
  }

  private clearArtifactCache(): void {
    this.cache.clear();
    this.latestCacheKeyByTarget.clear();
    this.cacheIdentity = undefined;
  }

  private cachedArtifact(link: PluginSessionLink): (PluginSessionArtifactResult & { ok: true }) | undefined {
    const key = this.latestCacheKeyByTarget.get(link.target);
    if (key === undefined) return undefined;
    const cached = this.cache.get(key);
    if (cached === undefined) {
      this.latestCacheKeyByTarget.delete(link.target);
      return undefined;
    }
    const expectedDigest = link.verification?.digest;
    if (expectedDigest !== undefined && cached.artifact.sha256.toLowerCase() !== expectedDigest.toLowerCase()) return undefined;
    return { ...cached.artifact, link };
  }

  private cacheArtifact(artifact: PluginSessionArtifactResult & { ok: true }): void {
    const key = cacheKey(artifact);
    this.cache.set(key, { key, artifact });
    this.latestCacheKeyByTarget.set(artifact.link.target, key);
  }

  private contextSessionId(): string | undefined {
    return selectedSessionId(this.contextValue);
  }

  private render(): void {
    const stacked = typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth < 720;
    this.root.innerHTML = `${styles()}<main class="session-graph ${stacked ? "stacked" : ""}">${renderState(this.state)}</main>`;
    this.bindActions();
  }

  private bindActions(): void {
    this.root.querySelector<HTMLButtonElement>("[data-copy-path]")?.addEventListener("click", () => { void this.copyPath(); });
    this.root.querySelector<HTMLButtonElement>("[data-open-url]")?.addEventListener("click", () => {
      const target = this.state.resolution?.link?.target;
      if (target !== undefined) window.open(target, "_blank", "noopener,noreferrer");
    });
    this.root.querySelector<HTMLButtonElement>("[data-refresh]")?.addEventListener("click", () => { void this.refresh(); });
  }

  private async copyPath(): Promise<void> {
    const target = this.state.resolution?.link?.target;
    if (target === undefined) {
      this.state = { ...this.state, message: "Clipboard is unavailable." };
      this.render();
      return;
    }
    try {
      await navigator.clipboard.writeText(target);
    } catch {
      this.state = { ...this.state, message: "Could not copy the linked path." };
      this.render();
    }
  }

  private async refresh(): Promise<void> {
    const service = this.service;
    if (service === undefined) return;
    const refreshToken = ++this.refreshGeneration;
    this.refreshInFlightToken = refreshToken;
    this.stopOperation();
    try {
      await service.refresh();
      if (!this.isCurrentRefresh(service, refreshToken)) return;
      this.snapshotValue = service.snapshot();
      this.state = stateForSnapshot(this.snapshotValue);
      this.render();
      void this.resolveRefresh(service, refreshToken);
    } catch (error) {
      if (!this.isCurrentRefresh(service, refreshToken)) return;
      this.cancelRefresh();
      this.state = { kind: "error", message: formatError(error) };
      this.render();
    }
  }

  private async resolveRefresh(service: PluginSessionLinks, refreshToken: number): Promise<void> {
    while (this.isCurrentRefresh(service, refreshToken)) {
      const revision = this.snapshotValue?.revision;
      await this.resolveCurrent(true);
      if (!this.isCurrentRefresh(service, refreshToken)) return;
      if (this.snapshotValue?.revision === revision) {
        this.cancelRefresh();
        return;
      }
    }
  }

  private isCurrentRefresh(service: PluginSessionLinks, refreshToken: number): boolean {
    return this.connected && service === this.service && this.refreshInFlightToken === refreshToken;
  }

  private cancelRefresh(): void {
    this.refreshInFlightToken = undefined;
  }

}

function selectedSessionId(context: ActivityRailContext | undefined): string | undefined {
  const selected = context?.state.selectedSession;
  if (typeof selected !== "object" || selected === null || !("id" in selected) || typeof selected.id !== "string") return undefined;
  return selected.id;
}

function stateForSnapshot(snapshot: PluginSessionLinkSnapshot | undefined): ElementState {
  if (snapshot === undefined || snapshot.status === "idle") return { kind: "idle" };
  if (snapshot.status === "loading") return { kind: "loading" };
  if (snapshot.status === "error") return { kind: "error", message: snapshot.error ?? "The session links could not be loaded." };
  if (snapshot.status === "incomplete") {
    return snapshot.incompleteReason === undefined
      ? { kind: "incomplete" }
      : { kind: "incomplete", message: snapshot.incompleteReason };
  }
  return { kind: "loading" };
}

function renderState(state: ElementState): string {
  if (state.kind === "idle") return `<section class="empty-state"><h2>Session graph</h2><p>Select a session to find a progress graph.</p></section>`;
  if (state.kind === "loading") return `<section class="loading-state" aria-busy="true"><div class="skeleton"></div><div class="skeleton short"></div><p>Loading progress graph...</p></section>`;
  if (state.kind === "empty") return `<section class="empty-state"><h2>No progress graph found</h2><p>Linked artifacts did not contain a graph.</p></section>`;
  if (state.kind === "error") return `<section class="error-state" role="alert"><h2>Progress graph unavailable</h2><p>${escapeHtml(state.resolution?.error?.message ?? state.message ?? "The graph could not be loaded.")}</p><button type="button" data-refresh>Refresh</button></section>`;
  if (state.kind === "incomplete") return `<section class="incomplete-state" role="status"><h2>Graph search incomplete</h2><p>${escapeHtml(state.resolution?.incompleteReason ?? state.incompleteReason ?? state.message ?? "The graph search reached its budget.")}</p><button type="button" data-refresh>Refresh</button></section>`;

  const resolution = state.resolution;
  if (resolution?.status !== "ready" || resolution.link === undefined || resolution.text === undefined) return "";
  const link = resolution.link;
  const artifact = resolution.artifact;
  const source = link.source.toolName === undefined ? link.source.kind : `${link.source.kind} · ${link.source.toolName}`;
  const verification = resolution.verified === false
    ? `<p class="verification-warning">linked artifact · sha256:${escapeHtml(artifact?.sha256 ?? "unknown")}</p>`
    : `<p class="verification-status">${resolution.verified === true ? "Verified artifact" : "Linked artifact"}</p>`;
  const newer = resolution.newerUnreadable === undefined ? "" : `<p class="newer-unreadable">A newer graph could not be read.</p>`;
  const incomplete = state.incompleteSnapshot === true
    ? `<p class="search-incomplete" role="status">Search incomplete${state.incompleteReason === undefined ? "" : ` · ${escapeHtml(state.incompleteReason)}`}</p>`
    : "";
  const metadata = `<dl class="artifact-metadata">
    <div><dt>Session</dt><dd>${escapeHtml(link.sessionId)}</dd></div>
    <div><dt>Source</dt><dd>${escapeHtml(source)}</dd></div>
    ${link.label === undefined ? "" : `<div><dt>Link</dt><dd>${escapeHtml(link.label)}</dd></div>`}
    <div><dt>Target</dt><dd>${escapeHtml(link.target)}</dd></div>
    <div><dt>Size</dt><dd>${artifact === undefined ? "unknown" : String(artifact.size)} bytes</dd></div>
    <div><dt>SHA-256</dt><dd>${escapeHtml(artifact?.sha256 ?? "unknown")}</dd></div>
    ${link.verification === undefined ? "" : `<div><dt>Expected digest</dt><dd>${escapeHtml(link.verification.digest)}</dd></div><div><dt>Expected fingerprint</dt><dd>${escapeHtml(link.verification.fingerprint ?? "none")}</dd></div><div><dt>Evidence ordinal</dt><dd>${String(link.verification.ordinal.message)}.${String(link.verification.ordinal.part)}.${String(link.verification.ordinal.match)}</dd></div>`}
  </dl>`;
  const action = isHttpUrl(link.target)
    ? `<button type="button" data-open-url>Open</button>`
    : "";
  return `<section class="ready-state">
    <div class="metadata-rail">
      <h2>${escapeHtml(resolution.title ?? "Progress graph")}</h2>
      ${incomplete}
      ${verification}
      ${newer}
      ${metadata}
      <button type="button" data-copy-path>Copy path</button>
      ${action}
      <button type="button" data-refresh>Refresh</button>
      ${state.message === undefined ? "" : `<p class="action-message" role="status">${escapeHtml(state.message)}</p>`}
    </div>
    <div class="graph-frame">
      <span class="scroll-hint">↔ scroll</span>
      <pre style="white-space: pre">${escapeHtml(resolution.text)}</pre>
      <span class="edge-fade" aria-hidden="true"></span>
    </div>
  </section>`;
}

function cacheKey(artifact: PluginSessionArtifactResult & { ok: true }): string {
  const modifiedAt = artifact.link.kind === "url" ? "" : artifact.modifiedAt ?? "";
  return `${artifact.link.target}\u0000${artifact.sha256}\u0000${String(artifact.size)}\u0000${modifiedAt}`;
}

function isHttpUrl(target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function styles(): string {
  return `<style>
    :host { display: block; color: var(--text-primary, inherit); }
    .ready-state { display: grid; grid-template-columns: minmax(190px, 212px) minmax(0, 1fr); gap: 1rem; min-width: 0; }
    .metadata-rail { min-width: 190px; max-width: 212px; display: flex; flex-direction: column; gap: .55rem; }
    .metadata-rail h2 { margin: 0; font-size: 1rem; }
    .metadata-rail button { align-self: flex-start; }
    .graph-frame { position: relative; min-width: 0; overflow: hidden; }
    .graph-frame pre { margin: 0; overflow-x: auto; padding: .75rem; border-radius: .5rem; background: var(--surface-raised, #20242b); white-space: pre; }
    .scroll-hint { display: block; margin-bottom: .35rem; color: var(--text-secondary, #aab2bf); font-size: .8rem; }
    .edge-fade { position: absolute; top: 1.5rem; right: 0; bottom: 0; width: 1.25rem; pointer-events: none; background: linear-gradient(90deg, transparent, var(--surface-raised, #20242b)); }
    .stacked .ready-state { grid-template-columns: 1fr; }
    .stacked .metadata-rail { min-width: 0; max-width: none; }
    .skeleton { height: 1rem; width: 70%; margin: .5rem 0; border-radius: .25rem; background: var(--surface-raised, #303640); }
    .skeleton.short { width: 40%; }
    .verification-warning, .newer-unreadable { color: var(--text-warning, #d99b28); }
    .error-state { color: var(--text-danger, #e06c75); }
  </style>`;
}
