/** @vitest-environment jsdom */

/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/require-await, @typescript-eslint/unbound-method */

import type { TemplateResult } from "lit";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActivityRailContext,
  PluginSessionArtifactErrorCode,
  PluginSessionArtifactResult,
  PluginSessionGraphAvailability,
  PluginSessionGraphResolution,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
  PluginSessionProbeResult,
} from "@hyperdreamer/pi-webui/plugin-api";
import { createSessionGraphAvailabilityController } from "../../src/client/src/controllers/sessionGraphAvailabilityController";
import { defineSessionLinkedGraphElement } from "./linkedGraphElement.js";
import { BUILD_U, PM_U, PIPES, SOURCE_STRING } from "./graphFixtures.testSupport.js";
import plugin from "./pi-webui-plugin.js";

const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderTarget = `/abs/state/reports/progress-12-main-${F}-${D}.txt`;
const graphText: string = BUILD_U;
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

const graphLink: PluginSessionLink = {
  ...link(pmFullRenderTarget),
  label: "Progress graph",
  verification: { digest: D, fingerprint: F, ordinal: { message: 1, part: 0, match: 0 } },
};

function graphSnapshot(overrides: Partial<PluginSessionLinkSnapshot> = {}): PluginSessionLinkSnapshot {
  return {
    status: "ready",
    machineId: "local",
    sessionId: "session-1",
    sessionCwd: "/repo",
    messageCount: 2,
    branchEpoch: 1,
    revision: 1,
    links: [graphLink],
    truncated: false,
    ...overrides,
  };
}

function graphArtifact(candidate: PluginSessionLink, text: string = graphText): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return {
    ok: true,
    link: candidate,
    text,
    size: new TextEncoder().encode(text).byteLength,
    sha256: D,
    fetchedAt: "2026-11-22T00:00:00.000Z",
  };
}

function readyResolution(candidate: PluginSessionLink = graphLink, text: string = graphText): PluginSessionGraphResolution {
  return {
    status: "ready",
    link: candidate,
    text,
    artifact: graphArtifact(candidate, text),
    title: "latest graph",
  };
}

function fakeLinks(initial = graphSnapshot()): PluginSessionLinks & { publish(next: PluginSessionLinkSnapshot): void } {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    snapshot: vi.fn(() => current),
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }),
    refresh: vi.fn(async () => {
      current = { ...current, revision: current.revision + 1 };
      for (const listener of listeners) listener();
    }),
    probe: vi.fn(async (candidate: PluginSessionLink): Promise<PluginSessionProbeResult> => ({
      ok: true,
      link: candidate,
      text: graphText,
      bytes: new TextEncoder().encode(graphText).byteLength,
      truncated: false,
    })),
    read: vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate)),
    publish(next) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

const graphTarget = {
  machineId: "local",
  projectId: "project-1",
  workspaceId: "workspace-1",
  workspacePath: "/repo",
  sessionId: "session-1",
  archived: false,
};

function activatePlugin() {
  return plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
}

function activityContext(
  projection: PluginSessionGraphAvailability | undefined,
  host: ActivityRailContext["host"] = { requestRender: vi.fn(), close: vi.fn() },
  sessionLinks: PluginSessionLinks | undefined = fakeLinks(),
): ActivityRailContext {
  return {
    state: { selectedSession: { id: "session-1" }, projectManagerSkillInstalled: true },
    host,
    sessionLinks,
    sessionGraphResolution: projection,
  } as unknown as ActivityRailContext;
}

function mountGraph(
  projection: PluginSessionGraphAvailability,
  host?: ActivityRailContext["host"],
  sessionLinks?: PluginSessionLinks,
): HTMLElement & { context?: ActivityRailContext } {
  defineSessionLinkedGraphElement();
  const element = document.createElement("session-linked-graph") as HTMLElement & { context?: ActivityRailContext };
  element.context = activityContext(projection, host, sessionLinks);
  document.body.append(element);
  return element;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("session graph Activity Rail plugin", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("uses the complete generic artifact for the plugin positive fixture", () => {
    const graphBytes = new TextEncoder().encode(graphText).byteLength;
    expect(graphArtifact(graphLink, graphText).text).toBe(BUILD_U);
    expect(graphArtifact(graphLink, graphText).size).toBe(graphBytes);
    expect(graphText).not.toContain("Render: #12");
    expect(graphText).not.toContain("SESSION SOURCE");
    const resolution = readyResolution(graphLink, graphText);
    expect(resolution.status).toBe("ready");
    expect(resolution.text).toBe(BUILD_U);
  });

  it("exports the plugin boundary and gates activation on sessionLinks", () => {
    expect(plugin.apiVersion).toBe(1);
    expect(plugin.name).toBe("Session Graph");
    expect(plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: {} }).contributions).toEqual({});
    const activity = activatePlugin().contributions.activityRailItems?.[0];
    expect(activity).toMatchObject({ id: "session.graph", title: "Progress graph" });
  });

  it("publishes graph-free content as Option A empty through the real host projection", async () => {
    const links = fakeLinks();
    links.probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => ({
      ok: true,
      link: candidate,
      text: PIPES,
      bytes: new TextEncoder().encode(PIPES).byteLength,
      truncated: false,
    }));
    links.read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, SOURCE_STRING));
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(graphTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: true, documentVisible: true });
    await vi.waitFor(() => { expect(controller.snapshot().status).toBe("empty"); });
    expect(controller.snapshot().resolution?.status).toBe("empty");
    const projection = controller.snapshot();
    const activity = activatePlugin().contributions.activityRailItems?.[0];
    if (activity?.visible === undefined || activity.badge === undefined) throw new Error("Expected Activity Rail callbacks");
    const context = activityContext(projection, { requestRender: vi.fn(), close: vi.fn() }, links);
    expect(activity.visible(context)).toBe(true);
    expect(activity.badge(context)).toBeUndefined();
    const element = mountGraph(projection, context.host, links);
    expect(element.shadowRoot?.querySelector(".empty-state h2")?.textContent).toBe("No progress graph found");
    expect(element.shadowRoot?.querySelector(".empty-state p")?.textContent).toBe("Linked artifacts did not contain a graph.");
    expect(element.shadowRoot?.textContent).not.toContain("import sys");
    expect(element.shadowRoot?.textContent).not.toContain("Build progress");
    controller.dispose();
  });

  it("publishes one complete BUILD-U result to both badge and dialog", async () => {
    const links = fakeLinks();
    links.probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => ({
      ok: true,
      link: candidate,
      text: BUILD_U,
      bytes: new TextEncoder().encode(BUILD_U).byteLength,
      truncated: false,
    }));
    links.read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, BUILD_U));
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(graphTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: true, documentVisible: true });
    await vi.waitFor(() => { expect(controller.snapshot().status).toBe("ready"); });
    const projection = controller.snapshot();
    const activity = activatePlugin().contributions.activityRailItems?.[0];
    if (activity?.visible === undefined || activity.badge === undefined) throw new Error("Expected graph contribution");
    const context = activityContext(projection, { requestRender: vi.fn(), close: vi.fn() }, links);
    expect(activity.visible(context)).toBe(true);
    const badge = activity.badge(context);
    if (badge === undefined || typeof badge !== "object" || !("strings" in badge)) throw new Error("Expected availability dot");
    const badgeMarkup = badge.strings.join("");
    expect((badgeMarkup.match(/class="activity-rail-availability-dot"/gu) ?? [])).toHaveLength(1);
    expect(badgeMarkup).toContain('aria-hidden="true"');
    const rendered = activity.render(context);
    expect(rendered.values).toContain(context);
    const element = mountGraph(projection, context.host, links);
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
    expect(context.sessionGraphResolution).toBe(projection);
    controller.dispose();
  });

  it("keeps the complete PM-U presentation after PM parsing is owned by the host", () => {
    const element = mountGraph({ status: "ready", resolution: readyResolution(graphLink, PM_U) });
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(PM_U);
    element.remove();
  });

  it("rejects resolver ownership in the graph element source", () => {
    const source = readFileSync(new NodeURL("./linkedGraphElement.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/resolveLatestGraph|sessionLinks\.(?:probe|read|snapshot)/u);
  });

  it("shows the activity and badge from the selected session and shared host projection", () => {
    const activity = activatePlugin().contributions.activityRailItems?.[0];
    if (activity?.visible === undefined || activity.badge === undefined) throw new Error("Expected Activity Rail callbacks");
    const base = activityContext(undefined);
    expect(activity.visible({ ...base, state: { selectedSession: { id: "session-1" } } })).toBe(false);
    expect(activity.visible({ ...base, state: { selectedSession: { id: "session-1" }, projectManagerSkillInstalled: false } })).toBe(false);
    expect(activity.visible({ ...base, state: { selectedSession: undefined, projectManagerSkillInstalled: true } })).toBe(false);
    expect(activity.visible(base)).toBe(true);
    expect(activity.badge(base)).toBeUndefined();
    expect(activity.badge(activityContext({ status: "ready" }))).toBeUndefined();
    expect(activity.badge(activityContext({ status: "ready", resolution: { status: "empty" } }))).toBeUndefined();

    const badge = activity.badge(activityContext({ status: "ready", resolution: readyResolution() }));
    if (badge === undefined || typeof badge !== "object" || !("strings" in badge)) throw new Error("Expected the availability dot template");
    expect(badge.strings.join("")).toContain('class="activity-rail-availability-dot"');
    expect(badge.strings.join("")).toContain('aria-hidden="true"');
  });

  it("renders the custom element with the current Activity Rail context", () => {
    const activity = activatePlugin().contributions.activityRailItems?.[0];
    if (activity === undefined) throw new Error("Expected the graph Activity Rail contribution");
    const context = activityContext({ status: "ready", resolution: readyResolution() });
    const template = activity.render(context);
    expect(template.strings.join("")).toContain("session-linked-graph");
    expect(template.values).toContain(context);
  });

  it("renders the host graph, copies file paths, opens URLs, and reports clipboard failure", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const element = mountGraph({ status: "ready", resolution: readyResolution() });

    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
    expect(element.shadowRoot?.querySelector("[data-open-url]")).toBeNull();
    expect(element.shadowRoot?.querySelector("pre")?.style.whiteSpace).toBe("pre");
    expect(element.shadowRoot?.textContent).toContain("↔ scroll");
    expect(element.shadowRoot?.querySelector(".edge-fade")).not.toBeNull();
    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]")?.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(pmFullRenderTarget);

    element.context = activityContext({ status: "ready", resolution: readyResolution(link(urlGraphTarget, "url")) });
    const openButton = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-open-url]");
    expect(openButton).not.toBeNull();
    openButton?.click();
    expect(open).toHaveBeenCalledWith(urlGraphTarget, "_blank", "noopener,noreferrer");

    const rejectedWrite = vi.fn(async () => { throw new Error("clipboard denied"); });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: rejectedWrite } });
    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]")?.click();
    await flush();
    expect(element.shadowRoot?.textContent).toContain("Could not copy the linked path.");
  });

  it("renders each shared state without taking ownership of link resolution", () => {
    const links = fakeLinks();
    const cases: readonly [PluginSessionGraphAvailability, string][] = [
      [{ status: "idle" }, "Select a session"],
      [{ status: "loading" }, "Loading progress graph"],
      [{ status: "empty", resolution: { status: "empty" } }, "No progress graph found"],
      [{ status: "error", resolution: { status: "error", error: { code: "unavailable", message: "unavailable" } } }, "Progress graph unavailable"],
      [{ status: "incomplete", resolution: { status: "incomplete", incompleteReason: "read-budget" } }, "Graph search incomplete"],
      [{ status: "ready", resolution: readyResolution(graphLink, BUILD_U) }, BUILD_U],
    ];

    for (const [projection, expected] of cases) {
      const element = mountGraph(projection, undefined, links);
      if (projection.status === "ready") expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
      else expect(element.shadowRoot?.textContent).toContain(expected);
      element.remove();
    }
    expect(links.snapshot).not.toHaveBeenCalled();
    expect(links.subscribe).not.toHaveBeenCalled();
    expect(links.probe).not.toHaveBeenCalled();
    expect(links.read).not.toHaveBeenCalled();
  });

  it("maps every capability error code to user-facing feedback", () => {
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
      const resolution: PluginSessionGraphResolution = {
        status: "error",
        link: candidate,
        error: { code, message: "lower-layer error", ...(status === undefined ? {} : { status }) },
      };
      const element = mountGraph({ status: "error", resolution });
      if (message === undefined) expect(element.shadowRoot?.textContent).not.toContain("lower-layer error");
      else expect(element.shadowRoot?.textContent).toContain(message);
      element.remove();
    }
  });

  it("preserves incomplete diagnostics and offers Refresh for recovery", async () => {
    const refreshSessionGraph = vi.fn(async () => undefined);
    const projection: PluginSessionGraphAvailability = {
      status: "incomplete",
      resolution: { status: "incomplete", incompleteReason: "read-budget" },
      sourceSnapshot: { status: "incomplete", incompleteReason: "scan-budget" },
    };
    const element = mountGraph(projection, { requestRender: vi.fn(), close: vi.fn(), refreshSessionGraph });
    expect(element.shadowRoot?.textContent).toContain("Graph search incomplete");
    expect(element.shadowRoot?.textContent).toContain("read-budget");
    const refresh = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]");
    expect(refresh).not.toBeNull();
    refresh?.click();
    await flush();
    expect(refreshSessionGraph).toHaveBeenCalledOnce();
  });

  it("keeps host-provided incomplete and newer-unreadable diagnostics with a readable graph", () => {
    const resolution: PluginSessionGraphResolution = {
      ...readyResolution(),
      title: "latest readable graph",
      newerUnreadable: { target: "/tmp/newer-denied.txt", code: "denied" },
    };
    const element = mountGraph({
      status: "ready",
      resolution,
      sourceSnapshot: { status: "incomplete", incompleteReason: "journal-overflow" },
    });

    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
    expect(element.shadowRoot?.querySelector("[data-graph-heading]")?.textContent).toBe("latest readable graph");
    expect(element.shadowRoot?.querySelector(".newer-unreadable")?.textContent).toBe("newer artifact unreadable");
    expect(element.shadowRoot?.querySelector(".search-incomplete")?.textContent).toContain("journal-overflow");
  });

  it("renders selected artifact metadata and preserves the responsive graph layout", () => {
    const element = mountGraph({ status: "ready", resolution: readyResolution() });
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
    expect(metadata).toContain("Expected digest");
    expect(metadata).toContain("Expected fingerprint");
    expect(element.shadowRoot?.querySelector("[data-open-url]")).toBeNull();

    const layout = element.shadowRoot?.querySelector("style")?.textContent ?? "";
    expect(layout).toContain("grid-template-columns: minmax(190px, 212px)");
    expect(layout).toContain("max-width: 212px");
    expect(layout).toContain("@media (max-width: 719px)");
    expect(layout).toContain("overflow-wrap: anywhere");
    expect(layout).toContain("overflow-x: auto");
    expect(element.shadowRoot?.querySelector("main")?.className).toContain("session-graph");
  });

  it("delegates Refresh to the host controller exactly once", async () => {
    const links = fakeLinks();
    const elementHolder: { current?: HTMLElement & { context?: ActivityRailContext } } = {};
    const controllerHolder: { current?: ReturnType<typeof createSessionGraphAvailabilityController> } = {};
    const host = {
      requestRender: vi.fn(),
      close: vi.fn(),
      refreshSessionGraph: () => controllerHolder.current?.refresh() ?? Promise.resolve(),
    };
    const controller = createSessionGraphAvailabilityController({
      onChange: (projection) => {
        const element = elementHolder.current;
        if (element !== undefined) element.context = activityContext(projection, host, links);
      },
    });
    controllerHolder.current = controller;
    controller.setTarget(graphTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: false, documentVisible: true });
    await vi.waitFor(() => { expect(controller.snapshot().status).toBe("ready"); });
    const element = mountGraph(controller.snapshot(), host);
    elementHolder.current = element;
    await flush();
    expect(links.subscribe).toHaveBeenCalledOnce();
    expect(links.probe).toHaveBeenCalledOnce();
    expect(links.read).toHaveBeenCalledOnce();

    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    await vi.waitFor(() => { expect(links.refresh).toHaveBeenCalledOnce(); });
    await vi.waitFor(() => { expect(links.read).toHaveBeenCalledTimes(2); });
    expect(links.probe).toHaveBeenCalledTimes(2);
    const readOptions = vi.mocked(links.read).mock.calls.at(-1)?.[1];
    expect(readOptions?.bypassCache).toBe(true);
    expect(readOptions?.signal).toBeInstanceOf(AbortSignal);
    controller.dispose();
  });
});
