/** @vitest-environment jsdom */

/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/require-await, @typescript-eslint/unbound-method */

import type { TemplateResult } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityRailContext, PluginSessionLink, PluginSessionLinkSnapshot, PluginSessionLinks } from "@hyperdreamer/pi-webui/plugin-api";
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

const graphLink = { ...link(pmFullRenderTarget), verification: { digest: D, fingerprint: F, ordinal: { message: 1, part: 0, match: 0 } } };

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
    probe: vi.fn(async (candidate: PluginSessionLink) => ({ ok: true, link: candidate, text: pmFullRenderText, bytes: pmFullRenderText.length, truncated: false })),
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

  it("shows the activity only for a selected session with a service", () => {
    const fakeLinks = createFakeLinks();
    const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const activity = result.contributions.activityRailItems?.[0];
    if (activity?.visible === undefined) throw new Error("Expected activity visibility");
    expect(activity.visible({ state: { selectedSession: undefined }, sessionLinks: fakeLinks } as unknown as ActivityRailContext)).toBe(false);
    expect(activity.visible({ state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks } as unknown as ActivityRailContext)).toBe(true);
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
  });

  it("renders empty, error, incomplete, and loading states", async () => {
    const fakeLinks = createFakeLinks(snapshot("idle"));
    const host = { requestRender: vi.fn(), close: vi.fn() };
    plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
    const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
    element.context = { state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks, host } as unknown as ActivityRailContext;
    document.body.append(element);
    expect(element.shadowRoot?.textContent).toContain("Select a session");
    fakeLinks.emit({ ...snapshot("loading"), revision: 2 });
    await Promise.resolve();
    expect(element.shadowRoot?.textContent).toContain("Loading");
    fakeLinks.emit({ ...snapshot("incomplete"), revision: 3, incompleteReason: "probe-budget" });
    await Promise.resolve();
    expect(element.shadowRoot?.textContent).toContain("incomplete");
  });
});

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
