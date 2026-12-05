import type {
  ActivityRailContext,
  PluginSessionGraphAvailability,
  PluginSessionGraphResolution,
  PluginSessionLink,
} from "@hyperdreamer/pi-webui/plugin-api";

export const sessionLinkedGraphTagName = "session-linked-graph";

type GraphResolution = PluginSessionGraphResolution;

interface ElementState {
  readonly kind: "idle" | "loading" | "empty" | "ready" | "error" | "incomplete";
  readonly resolution?: GraphResolution;
  readonly message?: string;
  readonly incompleteReason?: GraphResolution["incompleteReason"] | "scan-budget" | "journal-overflow";
  readonly incompleteSnapshot?: boolean;
}

interface PreservedView {
  readonly graphKey: string | undefined;
  readonly focusedAction: string | undefined;
  readonly scrollLeft: number;
  readonly preScrollLeft: number;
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
  private state: ElementState = stateForAvailability(undefined);
  private renderedGraphKey: string | undefined;
  private readonly root: ShadowRoot;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  set context(value: ActivityRailContext | undefined) {
    const previous = this.captureView();
    this.contextValue = value;
    this.state = stateForAvailability(value?.sessionGraphResolution);
    this.render(previous);
  }

  connectedCallback(): void {
    if (this.root.querySelector("main") === null) this.render();
  }

  disconnectedCallback(): void {
    // The host owns graph resolution and no element-local subscription needs cleanup.
  }

  private captureView(): PreservedView {
    const frame = this.root.querySelector<HTMLElement>(".graph-frame");
    const pre = this.root.querySelector<HTMLElement>(".graph-frame pre");
    return {
      graphKey: this.renderedGraphKey,
      focusedAction: focusIdentity(this.root.activeElement),
      scrollLeft: frame?.scrollLeft ?? 0,
      preScrollLeft: pre?.scrollLeft ?? 0,
    };
  }

  private render(previous = this.captureView()): void {
    const nextGraphKey = graphKey(this.state);
    if (nextGraphKey !== undefined && nextGraphKey === previous.graphKey && this.root.querySelector(".graph-frame") !== null) return;

    this.root.innerHTML = `${styles()}<main class="session-graph">${renderState(this.state)}</main>`;
    this.bindActions();
    this.renderedGraphKey = nextGraphKey;

    const frame = this.root.querySelector<HTMLElement>(".graph-frame");
    if (frame !== null) frame.scrollLeft = previous.scrollLeft;
    const pre = this.root.querySelector<HTMLElement>(".graph-frame pre");
    if (pre !== null) pre.scrollLeft = previous.preScrollLeft;

    const focused = actionForIdentity(this.root, previous.focusedAction);
    if (focused !== null) {
      focused.focus();
    } else if (previous.focusedAction !== undefined) {
      this.root.querySelector<HTMLElement>("[data-graph-heading]")?.focus();
    }
  }

  private bindActions(): void {
    this.root.querySelector<HTMLButtonElement>("[data-copy-path]")?.addEventListener("click", () => { void this.copyPath(); });
    this.root.querySelector<HTMLButtonElement>("[data-open-url]")?.addEventListener("click", () => {
      const target = this.state.resolution?.link?.target;
      if (target !== undefined) window.open(target, "_blank", "noopener,noreferrer");
    });
    this.root.querySelector<HTMLButtonElement>("[data-refresh]")?.addEventListener("click", () => { this.refresh(); });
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

  private refresh(): void {
    const refreshSessionGraph = this.contextValue?.host.refreshSessionGraph;
    if (refreshSessionGraph === undefined) return;
    void Promise.resolve().then(() => refreshSessionGraph()).catch(() => undefined);
  }
}

function stateForAvailability(availability: PluginSessionGraphAvailability | undefined): ElementState {
  const resolution = availability?.resolution;
  if (availability?.status === "error") {
    return { kind: "error", ...(resolution === undefined ? {} : { resolution }) };
  }
  if (availability?.status === "empty" && availability.sourceSnapshot?.status === "incomplete") {
    return {
      kind: "incomplete",
      ...(resolution === undefined ? {} : { resolution }),
      incompleteSnapshot: true,
      ...(availability.sourceSnapshot.incompleteReason === undefined ? {} : { incompleteReason: availability.sourceSnapshot.incompleteReason }),
    };
  }

  if (resolution?.status === "ready" && resolution.link !== undefined && resolution.text !== undefined) {
    const sourceSnapshot = availability?.sourceSnapshot;
    return {
      kind: "ready",
      resolution,
      ...(sourceSnapshot?.status === "incomplete"
        ? {
            incompleteSnapshot: true,
            ...(sourceSnapshot.incompleteReason === undefined ? {} : { incompleteReason: sourceSnapshot.incompleteReason }),
          }
        : {}),
    };
  }

  if (availability === undefined || availability.status === "idle") return { kind: "idle" };
  if (availability.status === "loading") return { kind: "loading", ...(resolution === undefined ? {} : { resolution }) };
  if (availability.status === "empty") return { kind: "empty", ...(resolution === undefined ? {} : { resolution }) };
  if (resolution?.status === "incomplete") {
    return {
      kind: "incomplete",
      resolution,
      ...(resolution.incompleteReason === undefined ? {} : { incompleteReason: resolution.incompleteReason }),
    };
  }
  return {
    kind: "incomplete",
    ...(resolution === undefined ? {} : { resolution }),
    ...(resolution?.incompleteReason === undefined ? {} : { incompleteReason: resolution.incompleteReason }),
  };
}

function graphKey(state: ElementState): string | undefined {
  if (state.kind !== "ready" || state.resolution?.status !== "ready" || state.resolution.link === undefined) return undefined;
  const { link, artifact } = state.resolution;
  return JSON.stringify({
    text: state.resolution.text,
    link: {
      id: link.id,
      target: link.target,
      label: link.label,
      sessionId: link.sessionId,
      source: link.source,
      verification: link.verification,
    },
    artifact: artifact === undefined ? undefined : { size: artifact.size, sha256: artifact.sha256 },
    verified: state.resolution.verified,
    title: state.resolution.title,
    newerUnreadable: state.resolution.newerUnreadable !== undefined,
    incompleteSnapshot: state.incompleteSnapshot,
    incompleteReason: state.incompleteReason,
    message: state.message,
  });
}

function focusIdentity(element: Element | null): string | undefined {
  if (!(element instanceof HTMLElement)) return undefined;
  return element.dataset["focusId"];
}

function actionForIdentity(root: ShadowRoot, identity: string | undefined): HTMLElement | null {
  if (identity === undefined) return null;
  if (identity === "copy-path") return root.querySelector<HTMLElement>("[data-copy-path]");
  if (identity === "open-url") return root.querySelector<HTMLElement>("[data-open-url]");
  if (identity === "refresh") return root.querySelector<HTMLElement>("[data-refresh]");
  return null;
}

function renderState(state: ElementState): string {
  if (state.kind === "idle") return `<section class="empty-state"><h2 data-graph-heading tabindex="-1">Session graph</h2><p>Select a session to find a progress graph.</p></section>`;
  if (state.kind === "loading") return `<section class="loading-state" aria-busy="true"><h2 data-graph-heading tabindex="-1">Session graph</h2><div class="skeleton"></div><div class="skeleton short"></div><p>Loading progress graph...</p></section>`;
  if (state.kind === "empty") return `<section class="empty-state"><h2 data-graph-heading tabindex="-1">No progress graph found</h2><p>Linked artifacts did not contain a graph.</p></section>`;
  if (state.kind === "error") {
    const message = capabilityErrorMessage(state.resolution?.error, state.resolution?.link) ?? state.message ?? "The session or file service is unavailable.";
    const retainsGraph = state.resolution?.status === "ready" && state.resolution.link !== undefined && state.resolution.text !== undefined;
    const refresh = retainsGraph ? "" : `<button type="button" data-refresh data-focus-id="refresh">Refresh</button>`;
    const feedback = `<section class="error-state" role="alert"><h2 data-graph-heading tabindex="-1">Progress graph unavailable</h2><p>${escapeHtml(message)}</p>${refresh}</section>`;
    return retainsGraph
      ? `<section class="source-error-state">${feedback}${renderReadyState(state)}</section>`
      : feedback;
  }
  if (state.kind === "incomplete") return `<section class="incomplete-state" role="status"><h2 data-graph-heading tabindex="-1">Graph search incomplete</h2><p>${escapeHtml(state.resolution?.incompleteReason ?? state.incompleteReason ?? state.message ?? "The graph search reached its budget.")}</p><button type="button" data-refresh data-focus-id="refresh">Refresh</button></section>`;
  return renderReadyState(state);
}

function renderReadyState(state: ElementState): string {
  const resolution = state.resolution;
  if (resolution?.status !== "ready" || resolution.link === undefined || resolution.text === undefined) return "";
  const link = resolution.link;
  const artifact = resolution.artifact;
  const source = link.source.toolName === undefined ? link.source.kind : `${link.source.kind} · ${link.source.toolName}`;
  const verification = resolution.verified === false
    ? `<p class="verification-warning">linked artifact · sha256:${escapeHtml(artifact?.sha256 ?? "unknown")}</p>`
    : `<p class="verification-status">${resolution.verified === true ? "Verified artifact" : "Linked artifact"}</p>`;
  const newer = resolution.newerUnreadable === undefined ? "" : `<p class="newer-unreadable">newer artifact unreadable</p>`;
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
    ? `<button type="button" data-open-url data-focus-id="open-url">Open</button>`
    : "";
  return `<section class="ready-state">
    <div class="metadata-rail">
      <h2 data-graph-heading tabindex="-1">${escapeHtml(resolution.title ?? "Progress graph")}</h2>
      ${incomplete}
      ${verification}
      ${newer}
      ${metadata}
      <button type="button" data-copy-path data-focus-id="copy-path">Copy path</button>
      ${action}
      <button type="button" data-refresh data-focus-id="refresh">Refresh</button>
      ${state.message === undefined ? "" : `<p class="action-message" role="status">${escapeHtml(state.message)}</p>`}
    </div>
    <div class="graph-frame">
      <span class="scroll-hint">↔ scroll</span>
      <pre style="white-space: pre">${escapeHtml(resolution.text)}</pre>
      <span class="edge-fade" aria-hidden="true"></span>
    </div>
  </section>`;
}

function isHttpUrl(target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function capabilityErrorMessage(
  error: GraphResolution["error"] | undefined,
  link: PluginSessionLink | undefined,
): string | undefined {
  if (error === undefined) return undefined;
  switch (error.code) {
    case "denied": return "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.";
    case "not-found": return `The linked file no longer exists at ${link?.target ?? "the selected target"}.`;
    case "session-mismatch": return "This link belongs to a session that is no longer selected.";
    case "unsupported": return "This target cannot be displayed as a text graph.";
    case "too-large": return "The linked file is larger than the 2 MiB readable limit.";
    case "malformed": return "The link is not a valid file or URL target.";
    case "network":
    case "cors": return "The browser could not fetch this URL (network or CORS).";
    case "status": return `The URL answered ${String(error.status ?? "unknown")}.`;
    case "unavailable": return "The session or file service is unavailable.";
    case "stale": return undefined;
  }
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function styles(): string {
  return `<style>
    :host { display: block; color: var(--pi-text); }
    .ready-state { display: grid; grid-template-columns: minmax(190px, 212px) minmax(0, 1fr); gap: 1rem; min-width: 0; }
    .metadata-rail { min-width: 190px; max-width: 212px; display: flex; flex-direction: column; gap: .55rem; }
    .metadata-rail h2 { margin: 0; font-size: 1rem; }
    .metadata-rail button { align-self: flex-start; }
    .artifact-metadata, .artifact-metadata dd, .verification-warning { min-width: 0; overflow-wrap: anywhere; }
    .graph-frame { position: relative; min-width: 0; overflow: hidden; }
    .graph-frame pre { margin: 0; overflow-x: auto; padding: .75rem; border: 1px solid var(--pi-border-muted); border-radius: .5rem; background: var(--pi-bg); color: var(--pi-text); white-space: pre; }
    .scroll-hint { display: block; margin-bottom: .35rem; color: var(--pi-text-secondary); font-size: .8rem; }
    .edge-fade { position: absolute; top: 1.5rem; right: 0; bottom: 0; width: 1.25rem; pointer-events: none; background: linear-gradient(90deg, transparent, var(--pi-bg)); }
    @media (max-width: 719px) {
      .ready-state { grid-template-columns: minmax(0, 1fr); }
      .metadata-rail { min-width: 0; max-width: none; }
    }
    .skeleton { height: 1rem; width: 70%; margin: .5rem 0; border-radius: .25rem; background: var(--pi-surface); }
    .skeleton.short { width: 40%; }
    .verification-warning, .newer-unreadable { color: var(--pi-warning); }
    .error-state { color: var(--pi-danger); }
  </style>`;
}
