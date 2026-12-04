/** @vitest-environment jsdom */

/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/require-await, @typescript-eslint/unbound-method */

import { createHash } from "node:crypto";
import type { TemplateResult } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSessionLinkUrl } from "../../src/client/src/controllers/sessionLinksController";
import type { ActivityRailContext, PluginSessionArtifactErrorCode, PluginSessionArtifactResult, PluginSessionLink, PluginSessionLinkSnapshot, PluginSessionLinks } from "@hyperdreamer/pi-webui/plugin-api";
import plugin from "./pi-webui-plugin.js";

const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderTarget = `/abs/state/reports/progress-12-main-${F}-${D}.txt`;
const pmFullRenderText = `Render: #12 | boundary: ready | mode: full\n│ SESSION SOURCE\n├─ Design ····· done\n└─ Lanes 0/9 pending\nPROGRESS done: 3/4`;
const urlGraphTarget = "https://graphs.example.test/latest";

function stubTag(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
  return { _$: "stub", strings, values } as unknown as TemplateResult;
}

function link(target: string, kind: "file" | "url" = target.startsWith("http") ? "url" : "file"): PluginSessionLink {
  return {
    id: `${kind}\u0000${target}`,
    target,
    kind,
    occurrences: 1,
    firstOrdinal: { message: 1, part: 0, match: 0 },
    lastOrdinal: { message: 1, part: 0, match: 0 },
    sessionId: "session-1",
    branchEpoch: 1,
    source: { kind: "assistant" },
  };
}

const graphLink = { ...link(pmFullRenderTarget), label: "Progress graph", verification: { digest: D, fingerprint: F, ordinal: { message: 1, part: 0, match: 0 } } };

function snapshot(status: PluginSessionLinkSnapshot["status"] = "ready"): PluginSessionLinkSnapshot {
  return {
    status,
    machineId: "local",
    sessionId: "session-1",
    sessionCwd: "/repo",
    messageCount: 2,
    branchEpoch: 1,
    revision: 1,
    links: [graphLink],
    truncated: false,
  };
}

function graphArtifact(candidate: PluginSessionLink, text = pmFullRenderText) {
  return {
    ok: true as const,
    link: candidate,
    text,
    size: new TextEncoder().encode(text).byteLength,
    sha256: D,
    fetchedAt: "2026-11-22T00:00:00.000Z",
  };
}

function createFakeLinks(initial: PluginSessionLinkSnapshot = snapshot()): PluginSessionLinks & { emit(next: PluginSessionLinkSnapshot): void } {
  let current = initial;
  const listeners = new Set<() => void>();
  const fake: PluginSessionLinks & { emit(next: PluginSessionLinkSnapshot): void } = {
    snapshot: () => current,
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    refresh: vi.fn(async () => undefined),
    probe: vi.fn(async (candidate: PluginSessionLink) => ({ ok: true, link: candidate, text: pmFullRenderText, bytes: pmFullRenderText.length, truncated: true })),
    read: vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate)),
    emit(next) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
  return fake;
}

describe("session graph Activity Rail plugin", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("exports the public plugin boundary and gates activation on sessionLinks", () => {
    expect(plugin.apiVersion).toBe(1);
    expect(plugin.name).toBe("Session Graph");
    expect(plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: {} }).contributions).toEqual({});
    const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const activity = result.contributions.activityRailItems?.[0];
    expect(activity).toMatchObject({ id: "session.graph", title: "Progress graph" });
  });

  it("shows the activity only for a selected session with a service and installed project-manager skill", () => {
    const fakeLinks = createFakeLinks();
    const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const activity = result.contributions.activityRailItems?.[0];
    if (activity?.visible === undefined) throw new Error("Expected activity visibility");

    const context = (state: ActivityRailContext["state"], sessionLinks?: PluginSessionLinks) => ({
      state,
      sessionLinks,
    } as unknown as ActivityRailContext);

    expect(activity.visible(context({ selectedSession: { id: "session-1" } }, fakeLinks))).toBe(false);
    expect(activity.visible(context({ selectedSession: { id: "session-1" }, projectManagerSkillInstalled: false }, fakeLinks))).toBe(false);
    expect(activity.visible(context({ selectedSession: undefined, projectManagerSkillInstalled: true }, fakeLinks))).toBe(false);
    expect(activity.visible(context({ selectedSession: { id: "session-1" }, projectManagerSkillInstalled: true }))).toBe(false);
    expect(activity.visible(context({ selectedSession: { id: "session-1" }, projectManagerSkillInstalled: true }, fakeLinks))).toBe(true);
  });

  it("returns the availability dot only when both resolution layers are ready", () => {
    const fakeLinks = createFakeLinks();
    const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const activity = result.contributions.activityRailItems?.[0];
    if (activity?.badge === undefined) throw new Error("Expected an availability badge callback");

    const context = (sessionGraphResolution?: ActivityRailContext["sessionGraphResolution"]) => ({
      state: { selectedSession: { id: "session-1" }, projectManagerSkillInstalled: true },
      sessionLinks: fakeLinks,
      sessionGraphResolution,
    } as unknown as ActivityRailContext);

    expect(activity.badge(context())).toBeUndefined();
    expect(activity.badge(context({ status: "idle", resolution: { status: "ready" } }))).toBeUndefined();
    expect(activity.badge(context({ status: "ready" }))).toBeUndefined();
    expect(activity.badge(context({ status: "ready", resolution: { status: "empty" } }))).toBeUndefined();

    const badge = activity.badge(context({ status: "ready", resolution: { status: "ready" } }));
    expect(badge).toBeDefined();
    if (badge === undefined || typeof badge !== "object" || !("strings" in badge)) {
      throw new Error("Expected a decorative availability dot template");
    }
    expect(badge.strings.join("")).toContain('class="activity-rail-availability-dot"');
    expect(badge.strings.join("")).toContain('aria-hidden="true"');
  });

  it("registers the element and requests a render when the service revision changes", async () => {
    const fakeLinks = createFakeLinks();
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const activity = result.contributions.activityRailItems?.[0];
    if (activity === undefined) throw new Error("Expected activity");
    expect(customElements.get("session-linked-graph")).toBeDefined();
    const context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    const template = activity.render(context);
    expect(template.strings.join("")).toContain("session-linked-graph");
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext; connectedCallback(): void; disconnectedCallback(): void };
    element.context = context;
    document.body.append(element);
    element.connectedCallback();
    await Promise.resolve();
    fakeLinks.emit({ ...snapshot(), revision: 2 });
    expect(host.requestRender).toHaveBeenCalledTimes(1);
    element.disconnectedCallback();
    expect(fakeLinks.subscribe).toHaveBeenCalledTimes(1);
  });

  it("renders the ready graph, copies file paths, opens URLs, and handles clipboard failure locally", async () => {
    const fakeLinks = createFakeLinks();
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const activity = result.contributions.activityRailItems?.[0];
    if (activity === undefined) throw new Error("Expected activity");
    const context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = context;
    document.body.append(element);
    await flush();
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toContain("PROGRESS done: 3/4");
    expect(element.shadowRoot?.querySelector("[data-open-url]")).toBeNull();
    expect(element.shadowRoot?.querySelector("pre")?.style.whiteSpace).toBe("pre");
    expect(element.shadowRoot?.textContent).toContain("↔ scroll");
    expect(element.shadowRoot?.querySelector(".edge-fade")).not.toBeNull();
    const copy = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]");
    copy?.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(pmFullRenderTarget);
    fakeLinks.emit({ ...snapshot(), links: [link(urlGraphTarget)], revision: 3 });
    await flush();
    const openButton = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-open-url]");
    expect(openButton).not.toBeNull();
    openButton?.click();
    expect(open).toHaveBeenCalledWith(urlGraphTarget, "_blank", "noopener,noreferrer");
    expect(element.shadowRoot?.querySelector(".metadata-rail")).not.toBeNull();
    const rejectedWrite = vi.fn(async () => { throw new Error("clipboard denied"); });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: rejectedWrite } });
    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]")?.click();
    await flush();
    expect(element.shadowRoot?.textContent).toContain("Could not copy the linked path.");
  });

  it("renders idle, loading, empty, and newer-unreadable states", async () => {
    plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const idleLinks = createFakeLinks(snapshot("idle"));
    const idleHost = { requestRender: vi.fn(), close: vi.fn() };
    const idleElement = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    idleElement.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: idleLinks, host: idleHost } as unknown as ActivityRailContext;
    document.body.append(idleElement);
    expect(idleElement.shadowRoot?.textContent).toContain("Select a session");
    idleLinks.emit({ ...snapshot("loading"), revision: 2 });
    await Promise.resolve();
    expect(idleElement.shadowRoot?.querySelector(".skeleton")).not.toBeNull();
    idleLinks.emit({ ...snapshot("ready"), links: [], revision: 3 });
    await flush();
    expect(idleElement.shadowRoot?.textContent).toContain("No progress graph found");

    const newer = { ...link("/tmp/newer-denied.txt"), lastOrdinal: { message: 2, part: 0, match: 0 } };
    const graphLinks = createFakeLinks({ ...snapshot(), links: [newer, graphLink] });
    graphLinks.probe = vi.fn(async (candidate: PluginSessionLink) => candidate === newer
      ? { ok: false as const, link: candidate, text: "", bytes: 0, truncated: false, error: { code: "denied" as const, message: "denied" } }
      : { ok: true as const, link: candidate, text: pmFullRenderText, bytes: pmFullRenderText.length, truncated: true });
    graphLinks.read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate));
    const graphHost = { requestRender: vi.fn(), close: vi.fn() };
    const graphElement = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    graphElement.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: graphLinks, host: graphHost } as unknown as ActivityRailContext;
    document.body.append(graphElement);
    await flush();
    await flush();
    await flush();
    await flush();
    expect(graphElement.shadowRoot?.textContent).toContain("latest readable graph");
    expect(graphElement.shadowRoot?.querySelector(".newer-unreadable")?.textContent).toBe("newer artifact unreadable");
    expect(graphLinks.read).toHaveBeenCalledTimes(1);
    expect(graphLinks.read).toHaveBeenCalledWith(graphLink, expect.anything());
  });

  it("maps every capability error code at the presentation boundary", async () => {
    const target = "/tmp/missing-graph.txt";
    const cases: readonly [PluginSessionArtifactErrorCode, number | undefined, string | undefined][] = [
      ["denied", undefined, "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access."],
      ["not-found", undefined, `The linked file no longer exists at ${target}.`],
      ["session-mismatch", undefined, "This link belongs to a session that is no longer selected."],
      ["unsupported", undefined, "This target cannot be displayed as a text graph."],
      ["too-large", undefined, "The linked file is larger than the 2 MiB readable limit."],
      ["malformed", undefined, "The link is not a valid file or URL target."],
      ["network", undefined, "The browser could not fetch this URL (network or CORS)."],
      ["status", 418, "The URL answered 418."],
      ["unavailable", undefined, "The session or file service is unavailable."],
      ["stale", undefined, undefined],
    ];
    for (const [code, status, message] of cases) {
      const candidate = link(target);
      const fakeLinks = createFakeLinks({ ...snapshot(), links: [candidate] });
      fakeLinks.probe = vi.fn(async () => ({ ok: false as const, link: candidate, text: "", bytes: 0, truncated: false, error: { code, message: "lower-layer error", ...(status === undefined ? {} : { status }) } }));
      const host = { requestRender: vi.fn(), close: vi.fn() };
      const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
      element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
      document.body.append(element);
      await flush();
      if (message === undefined) expect(element.shadowRoot?.textContent).not.toContain("lower-layer error");
      else expect(element.shadowRoot?.textContent).toContain(message);
      element.remove();
    }
  });

  it("invalidates cached artifacts when the session identity changes", async () => {
    const fakeLinks = createFakeLinks();
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const firstText = `${pmFullRenderText}\nSESSION ONE`;
    const secondText = `${pmFullRenderText}\nSESSION TWO`;
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, firstText));
    fakeLinks.read = read;
    const context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = context;
    document.body.append(element);
    await flush();

    const secondLink = { ...graphLink, sessionId: "session-2", branchEpoch: 2 };
    fakeLinks.read = read;
    read.mockImplementation(async (candidate) => graphArtifact(candidate, secondText));
    element.context = { ...context, state: { selectedSession: { id: "session-2" } } };
    fakeLinks.emit({ ...snapshot(), sessionId: "session-2", branchEpoch: 2, revision: 2, links: [secondLink] });
    await flush();

    expect(read.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(read.mock.calls.at(-1)?.[0]).toMatchObject({ sessionId: "session-2", branchEpoch: 2 });
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toContain(secondText);
  });

  it("refreshes ordinary resolution when the same target is republished", async () => {
    const candidate = link("/tmp/changing-graph.txt");
    const firstText = `${pmFullRenderText}\nFIRST`;
    const secondText = `${pmFullRenderText}\nSECOND`;
    const fakeLinks = createFakeLinks({ ...snapshot(), links: [candidate] });
    const read = vi.fn<PluginSessionLinks["read"]>().mockResolvedValueOnce(graphArtifact(candidate, firstText)).mockResolvedValueOnce(graphArtifact(candidate, secondText));
    fakeLinks.read = read;
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await vi.waitFor(() => { expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(firstText); });

    fakeLinks.emit({ ...snapshot(), revision: 2, links: [candidate] });
    await vi.waitFor(() => { expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(secondText); });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("resolves retained links from an incomplete snapshot and keeps its banner", async () => {
    const fakeLinks = createFakeLinks({ ...snapshot("incomplete"), incompleteReason: "probe-budget" });
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await flush();

    expect(element.shadowRoot?.querySelector("pre")?.textContent).toContain("PROGRESS done: 3/4");
    expect(element.shadowRoot?.textContent).toContain("Search incomplete");
    expect(element.shadowRoot?.textContent).toContain("probe-budget");
  });

  it("renders an incomplete indicator when retained links omit a reason", async () => {
    const fakeLinks = createFakeLinks(snapshot("incomplete"));
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await flush();

    expect(element.shadowRoot?.textContent).toContain("Search incomplete");
  });

  it("keeps a refresh bypass read pending while the service publishes a revision", async () => {
    const fakeLinks = createFakeLinks();
    let resolveRefresh: (() => void) | undefined;
    fakeLinks.refresh = vi.fn(() => new Promise<void>((resolve) => { resolveRefresh = resolve; }));
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = context;
    document.body.append(element);
    await flush();
    vi.mocked(fakeLinks.read).mockClear();

    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    await flush();
    fakeLinks.emit({ ...snapshot(), revision: 2 });
    await flush();
    expect(fakeLinks.read).not.toHaveBeenCalled();

    resolveRefresh?.();
    await vi.waitFor(() => {
      expect(fakeLinks.read).toHaveBeenCalledWith(graphLink, expect.objectContaining({ bypassCache: true }));
    });
  });

  it.each(["success", "failure"] as const)("ignores a retired refresh %s after reconnect while a newer refresh is pending", async (outcome) => {
    const candidate = link("/tmp/refresh-generation.txt");
    const initial = { ...snapshot(), links: [candidate] };
    const fakeLinks = createFakeLinks(initial);
    const refreshA = pendingRefresh();
    const refreshB = pendingRefresh();
    fakeLinks.refresh = vi.fn().mockReturnValueOnce(refreshA.promise).mockReturnValueOnce(refreshB.promise);
    const oldText = `${pmFullRenderText}\nOLD REFRESH BYTES`;
    const newText = `${pmFullRenderText}\nNEW REFRESH BYTES`;
    const modifiedAt = "2026-11-22T00:00:00Z";
    const oldArtifact = { ...graphArtifact(candidate, oldText), sha256: createHash("sha256").update(oldText).digest("hex"), modifiedAt };
    const newArtifact = { ...graphArtifact(candidate, newText), sha256: createHash("sha256").update(newText).digest("hex"), modifiedAt };
    expect(newArtifact.size).toBe(oldArtifact.size);
    expect(newArtifact.modifiedAt).toBe(oldArtifact.modifiedAt);
    expect(newArtifact.sha256).not.toBe(oldArtifact.sha256);
    const read = vi.fn<PluginSessionLinks["read"]>().mockResolvedValue(oldArtifact);
    fakeLinks.read = read;
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await vi.waitFor(() => { expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(oldText); });

    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    expect(fakeLinks.refresh).toHaveBeenCalledTimes(1);
    element.remove();
    document.body.append(element);
    await vi.waitFor(() => { expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(oldText); });
    read.mockClear();
    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    expect(fakeLinks.refresh).toHaveBeenCalledTimes(2);

    if (outcome === "success") refreshA.resolve();
    else refreshA.reject(new Error("Retired refresh failed"));
    await flush();
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(oldText);
    expect(element.shadowRoot?.textContent).not.toContain("Retired refresh failed");

    read.mockResolvedValue(newArtifact);
    fakeLinks.emit({ ...initial, revision: 2 });
    refreshB.resolve();
    await vi.waitFor(() => { expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(newText); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(candidate, expect.objectContaining({ bypassCache: true }));
    expect(read.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("renders a graph without newer failures as the latest graph", async () => {
    const fakeLinks = createFakeLinks({ ...snapshot(), links: [graphLink] });
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await flush();

    expect(element.shadowRoot?.textContent).toContain("latest graph");
    expect(element.shadowRoot?.textContent).not.toContain("latest readable graph");
  });

  it("offers Refresh in error and graphless incomplete states", async () => {
    for (const initial of [
      { ...snapshot("error"), links: [], error: "The session links could not be loaded." },
      { ...snapshot("incomplete"), links: [], incompleteReason: "probe-budget" as const },
    ]) {
      const fakeLinks = createFakeLinks(initial);
      const host = { requestRender: vi.fn(), close: vi.fn() };
      const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
      element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
      document.body.append(element);
      await flush();
      expect(element.shadowRoot?.querySelector("[data-refresh]")).not.toBeNull();
      element.remove();
    }
  });

  it("refreshes with a bypass-cache read", async () => {
    const fakeLinks = createFakeLinks();
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = context;
    document.body.append(element);
    await flush();
    vi.mocked(fakeLinks.read).mockClear();

    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    await flush();

    const readCall = vi.mocked(fakeLinks.read).mock.calls.at(-1);
    expect(readCall?.[0]).toEqual(graphLink);
    expect(readCall?.[1]?.bypassCache).toBe(true);
    expect(readCall?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("refreshes URL reads with no-store when artifact metadata is unchanged", async () => {
    const urlLink = link(urlGraphTarget);
    const fakeLinks = createFakeLinks({ ...snapshot(), links: [urlLink] });
    const urlGraphText = `${pmFullRenderText}\n${"graph detail ".repeat(700)}`;
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response(urlGraphText, {
      status: 200,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "last-modified": "Sun, 22 Nov 2026 00:00:00 GMT",
      },
    })));
    vi.stubGlobal("fetch", fetchMock);
    const readResults: PluginSessionArtifactResult[] = [];
    fakeLinks.read = vi.fn(async (candidate: PluginSessionLink, options?: { bypassCache?: boolean; signal?: AbortSignal }) => {
      const result = await readSessionLinkUrl(candidate, options?.bypassCache === true, options?.signal);
      readResults.push(result);
      return result;
    });
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await vi.waitFor(() => {
      expect(readResults).toHaveLength(1);
    });
    const artifactSize = new TextEncoder().encode(urlGraphText).byteLength;
    expect(readResults[0]).toMatchObject({ ok: true, size: artifactSize, modifiedAt: "Sun, 22 Nov 2026 00:00:00 GMT" });

    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    await vi.waitFor(() => {
      expect(readResults).toHaveLength(2);
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "default" });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ cache: "no-store" });
    expect(readResults[1]).toMatchObject({ ok: true, size: artifactSize, modifiedAt: "Sun, 22 Nov 2026 00:00:00 GMT" });
    expect(fakeLinks.read).toHaveBeenLastCalledWith(urlLink, expect.objectContaining({ bypassCache: true }));
  });

  it("renders the selected artifact metadata", async () => {
    const fakeLinks = createFakeLinks();
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await flush();

    const metadata = element.shadowRoot?.querySelector(".artifact-metadata")?.textContent ?? "";
    expect(metadata).toContain("Session");
    expect(metadata).toContain("session-1");
    expect(metadata).toContain("Source");
    expect(metadata).toContain("assistant");
    expect(metadata).toContain("Progress graph");
    expect(metadata).toContain(pmFullRenderTarget);
    expect(metadata).toContain("Size");
    expect(metadata).toContain("SHA-256");
    expect(metadata).toContain(D);
    expect(element.shadowRoot?.querySelector("[data-open-url]")).toBeNull();
    const layout = element.shadowRoot?.querySelector("style")?.textContent ?? "";
    expect(layout).toContain("grid-template-columns: minmax(190px, 212px)");
    expect(layout).toContain("max-width: 212px");
    expect(layout).toContain("@media (max-width: 719px)");
    expect(layout).toContain("overflow-wrap: anywhere");
    expect(element.shadowRoot?.querySelector("main")?.className).toContain("session-graph");
  });

  it("provides the narrow stacked layout through a responsive rule", async () => {
    vi.stubGlobal("innerWidth", 600);
    const fakeLinks = createFakeLinks();
    const host = { requestRender: vi.fn(), close: vi.fn() };
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    await flush();

    expect(element.shadowRoot?.querySelector("style")?.textContent).toContain("@media (max-width: 719px)");
  });
});

function pendingRefresh(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve: (() => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  if (resolve === undefined || reject === undefined) throw new Error("Expected refresh controls");
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
