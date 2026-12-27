/** @vitest-environment jsdom */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/require-await, @typescript-eslint/no-non-null-assertion */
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
import { createCachedGraphResolver, resolveLatestGraph } from "./graphResolver.js";
import type { GraphResolution } from "./graphResolver.js";
import { CORE_GRAPH_FIXTURES, BUILD_U, BUILD_A, SOURCE_STRING, PIPES, type GraphFixture } from "./graphFixtures.testSupport.js";

const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderTarget = `/abs/state/reports/progress-12-main-${F}-${D}.txt`;
const pmFullRenderLink: PluginSessionLink = {
  id: `file\u0000${pmFullRenderTarget}`,
  target: pmFullRenderTarget,
  label: "Progress graph",
  kind: "file",
  occurrences: 1,
  firstOrdinal: { message: 12, part: 0, match: 0 },
  lastOrdinal: { message: 12, part: 0, match: 0 },
  sessionId: "session-1",
  branchEpoch: 1,
  source: { kind: "assistant" },
  verification: { digest: D, fingerprint: F, ordinal: { message: 12, part: 0, match: 0 } },
};
const pmCitationMessage = `[graph](${pmFullRenderTarget})\nFingerprint: sha256:${F}`;
const nonPmGraphText = BUILD_U;
const extensionlessGraphTarget = "/tmp/latest-graph";
const urlGraphTarget = "https://graphs.example.test/latest";
const graphlessPmNamedText = "A report containing ordinary prose.";

function linkFor(target: string, ordinal: number, kind: "file" | "url" = "file"): PluginSessionLink {
  return {
    id: `${kind}\u0000${target}`,
    target,
    kind,
    occurrences: 1,
    firstOrdinal: { message: ordinal, part: 0, match: 0 },
    lastOrdinal: { message: ordinal, part: 0, match: 0 },
    sessionId: "session-1",
    branchEpoch: 1,
    source: { kind: "assistant" },
  };
}

function snapshotFor(target: string, linkText = target): PluginSessionLinkSnapshot {
  const link = linkFor(target, 1, target.startsWith("http") ? "url" : "file");
  return {
    status: "ready",
    machineId: "local",
    sessionId: "session-1",
    sessionCwd: "/repo",
    messageCount: 2,
    branchEpoch: 1,
    revision: 1,
    links: [{ ...link, target: link.target, label: linkText }],
    truncated: false,
  };
}

function snapshotWith(links: readonly PluginSessionLink[]): PluginSessionLinkSnapshot {
  return { ...snapshotFor(links[0]?.target ?? "/tmp/empty.txt"), links };
}

const graphArtifact = (link: PluginSessionLink, text: string, sha256 = "a".repeat(64)): Extract<PluginSessionArtifactResult, { ok: true }> => ({
  ok: true,
  link,
  text,
  size: new TextEncoder().encode(text).byteLength,
  sha256,
  fetchedAt: "2026-11-22T00:00:00.000Z",
});

const newerNonGraphLinks = Array.from({ length: 13 }, (_, index) => linkFor(`/tmp/newer-${String(index)}.txt`, 30 - index));
const probeText = vi.fn(async (link: PluginSessionLink) => graphProbe(link, BUILD_U));
const readGraph = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, BUILD_U));

function errorProbe(link: PluginSessionLink, code: PluginSessionArtifactErrorCode): PluginSessionProbeResult {
  return { ok: false, link, text: "", bytes: 0, truncated: false, error: { code, message: code } };
}

function errorRead(link: PluginSessionLink, code: PluginSessionArtifactErrorCode): PluginSessionArtifactResult {
  return { ok: false, link, error: { code, message: code } };
}

function graphProbe(link: PluginSessionLink, text = nonPmGraphText, truncated = false): PluginSessionProbeResult {
  return { ok: true, link, text, bytes: new TextEncoder().encode(text).byteLength, truncated };
}

async function resolveFixture(fixture: GraphFixture): Promise<GraphResolution> {
  const candidate = linkFor(`/tmp/fixture-${fixture.id}`, 1);
  return resolveLatestGraph(
    snapshotWith([candidate]),
    async (link) => graphProbe(link, fixture.text),
    async (link) => graphArtifact(link, fixture.text),
  );
}

async function resolveText(text: string): Promise<GraphResolution> {
  const candidate = linkFor("/tmp/generic-order-case", 1);
  return resolveLatestGraph(
    snapshotWith([candidate]),
    async (link) => graphProbe(link, text),
    async (link) => graphArtifact(link, text),
  );
}

defineSessionLinkedGraphElement();

type SessionLinkedGraphTestElement = HTMLElement & {
  context?: ActivityRailContext;
};

function readyGraphResolution(link: PluginSessionLink = pmFullRenderLink, text = BUILD_U): PluginSessionGraphResolution {
  return {
    status: "ready",
    link,
    text,
    artifact: graphArtifact(link, text),
    title: "latest graph",
  };
}

function mountProjectedGraph(
  sessionGraphResolution: PluginSessionGraphAvailability,
  host: { refreshSessionGraph?: () => Promise<void> } = { refreshSessionGraph: vi.fn(async () => undefined) },
): { element: SessionLinkedGraphTestElement; host: typeof host } {
  const element = document.createElement("session-linked-graph") as SessionLinkedGraphTestElement;
  element.context = {
    state: { selectedSession: { id: "session-1" } },
    host,
    sessionGraphResolution,
  } as unknown as ActivityRailContext;
  document.body.append(element);
  return { element, host };
}

async function settleGraphElement(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function createAvailabilityLinks(initial: PluginSessionLinkSnapshot): PluginSessionLinks & { publish(next: PluginSessionLinkSnapshot): void } {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: async () => undefined,
    probe: probeText,
    read: readGraph,
    publish(next) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

const graphControllerTarget = {
  machineId: "local",
  projectId: "project-1",
  workspaceId: "workspace-1",
  workspacePath: "/repo",
  sessionId: "session-1",
  archived: false,
};

async function waitForGraphController(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("session-linked-graph host projection", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("preserves focus and scroll across timestamp-only artifact revalidation", () => {
    const first = readyGraphResolution();
    const artifact = first.artifact;
    if (artifact?.ok !== true) throw new Error("Expected a ready artifact");
    const { element } = mountProjectedGraph({ status: "ready", resolution: first });
    const frame = element.shadowRoot?.querySelector<HTMLElement>(".graph-frame");
    const copy = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]");
    if (frame === null || frame === undefined || copy === null || copy === undefined) throw new Error("Expected graph controls");
    frame.scrollLeft = 47;
    copy.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: {
        status: "ready",
        resolution: { ...first, artifact: { ...artifact, fetchedAt: "2026-11-22T00:00:30.000Z" } },
      },
    } as unknown as ActivityRailContext;

    expect(element.shadowRoot?.querySelector(".graph-frame")).toBe(frame);
    expect(frame.scrollLeft).toBe(47);
    expect(element.shadowRoot?.activeElement).toBe(copy);
  });

  it.each(["scan-budget", "journal-overflow"] as const)("keeps graphless incomplete source state visible for %s", async (reason) => {
    const source = { ...snapshotWith([]), status: "incomplete" as const, incompleteReason: reason };
    const links = createAvailabilityLinks(source);
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(graphControllerTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: false, documentVisible: true });
    await waitForGraphController();

    const host = { refreshSessionGraph: vi.fn(async () => undefined) };
    const { element } = mountProjectedGraph(controller.snapshot(), host);
    expect(element.shadowRoot?.textContent).toContain("Graph search incomplete");
    expect(element.shadowRoot?.textContent).toContain(reason);
    const refresh = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]");
    expect(refresh).not.toBeNull();
    refresh?.click();
    await settleGraphElement();
    expect(host.refreshSessionGraph).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("shows a source error while retaining the last resolved graph", async () => {
    const links = createAvailabilityLinks(snapshotFor(pmFullRenderTarget));
    const elementHolder: { current?: SessionLinkedGraphTestElement } = {};
    const controllerHolder: { current?: ReturnType<typeof createSessionGraphAvailabilityController> } = {};
    const host = {
      refreshSessionGraph: () => controllerHolder.current?.refresh() ?? Promise.resolve(),
    };
    const controller = createSessionGraphAvailabilityController({
      onChange: (projection) => {
        const element = elementHolder.current;
        if (element !== undefined) {
          element.context = {
            state: { selectedSession: { id: "session-1" } },
            host,
            sessionGraphResolution: projection,
          } as unknown as ActivityRailContext;
        }
      },
    });
    controllerHolder.current = controller;
    controller.setTarget(graphControllerTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: false, documentVisible: true });
    await waitForGraphController();
    expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready" } });

    const { element } = mountProjectedGraph(controller.snapshot(), host);
    elementHolder.current = element;
    links.publish({ ...snapshotFor(pmFullRenderTarget), status: "error", revision: 2, error: "Session links unavailable." });

    expect(controller.snapshot()).toMatchObject({ status: "error", resolution: { status: "ready" } });
    expect(element.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Progress graph unavailable");
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toContain("PROGRESS done: 3/4");
    controller.dispose();
  });

  it.each([
    ["empty", { status: "empty", resolution: { status: "empty" } }],
    ["error", { status: "error", resolution: { status: "error", error: { code: "unavailable", message: "unavailable" } } }],
    ["incomplete", { status: "incomplete", resolution: { status: "incomplete", incompleteReason: "read-budget" } }],
  ] as const)("moves focus to a stable heading when a ready graph becomes %s", (_name, projection) => {
    const { element } = mountProjectedGraph({ status: "ready", resolution: readyGraphResolution(linkFor(urlGraphTarget, 2, "url")) });
    const open = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-open-url]");
    if (open === null || open === undefined) throw new Error("Expected URL action");
    open.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: projection as PluginSessionGraphAvailability,
    } as unknown as ActivityRailContext;

    const heading = element.shadowRoot?.querySelector<HTMLElement>("[data-graph-heading]");
    expect(heading).not.toBeNull();
    expect(heading?.getAttribute("tabindex")).toBe("-1");
    expect(element.shadowRoot?.activeElement).toBe(heading);
  });

  it("renders every shared resolution state and delegates Refresh to the host", async () => {
    const cases: readonly [PluginSessionGraphAvailability, string, boolean][] = [
      [{ status: "idle" }, "Select a session", false],
      [{ status: "loading" }, "Loading progress graph", false],
      [{ status: "empty", resolution: { status: "empty" } }, "No progress graph found", false],
      [{ status: "error", resolution: { status: "error", error: { code: "unavailable", message: "unavailable" } } }, "Progress graph unavailable", true],
      [{ status: "incomplete", resolution: { status: "incomplete", incompleteReason: "read-budget" } }, "Graph search incomplete", true],
      [{ status: "ready", resolution: readyGraphResolution() }, "PROGRESS done: 3/4", true],
    ];

    for (const [projection, expectedText, refreshable] of cases) {
      const refreshSessionGraph = vi.fn(async () => undefined);
      const { element } = mountProjectedGraph(projection, { refreshSessionGraph });
      await settleGraphElement();
      expect(element.shadowRoot?.textContent).toContain(expectedText);
      const refresh = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]");
      expect(refresh !== null).toBe(refreshable);
      refresh?.click();
      await settleGraphElement();
      expect(refreshSessionGraph).toHaveBeenCalledTimes(refreshable ? 1 : 0);
      element.remove();
    }
  });

  it("keeps the graph layout and supported theme tokens", () => {
    const { element } = mountProjectedGraph({ status: "ready", resolution: readyGraphResolution() });
    const style = element.shadowRoot?.querySelector("style")?.textContent ?? "";
    expect(style).toContain("background: var(--pi-bg)");
    expect(style).toContain("border: 1px solid var(--pi-border-muted)");
    expect(style).toContain("color: var(--pi-text)");
    expect(style).toMatch(/linear-gradient\([^)]*var\(--pi-bg\)/u);
    expect(style).not.toMatch(/--surface-raised|--text-primary|--text-secondary|--text-warning|--text-danger/u);
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
    expect(element.shadowRoot?.querySelector("pre")?.style.whiteSpace).toBe("pre");
    expect(style).toContain("overflow-x: auto");
    expect(style).toContain("grid-template-columns: minmax(190px, 212px)");
    expect(style).toContain("@media (max-width: 719px)");
  });

  it("preserves focus and graph-frame scroll when an unchanged graph is republished", () => {
    const projection = { status: "ready" as const, resolution: readyGraphResolution() };
    const { element } = mountProjectedGraph(projection);
    const graphFrame = element.shadowRoot?.querySelector<HTMLElement>(".graph-frame");
    const copy = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]");
    if (graphFrame === null || graphFrame === undefined || copy === null || copy === undefined) throw new Error("Expected graph controls");
    graphFrame.scrollLeft = 47;
    copy.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: { status: "loading", resolution: projection.resolution },
    } as unknown as ActivityRailContext;

    expect(element.shadowRoot?.querySelector<HTMLElement>(".graph-frame")).toBe(graphFrame);
    expect(graphFrame.scrollLeft).toBe(47);
    expect(element.shadowRoot?.activeElement).toBe(copy);
  });

  it("focuses the graph heading when a changed graph removes the focused action", () => {
    const urlResolution = readyGraphResolution(linkFor(urlGraphTarget, 2, "url"));
    const { element } = mountProjectedGraph({ status: "ready", resolution: urlResolution });
    const open = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-open-url]");
    if (open === null || open === undefined) throw new Error("Expected URL action");
    open.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: { status: "ready", resolution: readyGraphResolution() },
    } as unknown as ActivityRailContext;

    const heading = element.shadowRoot?.querySelector<HTMLElement>("[data-graph-heading]");
    expect(heading).not.toBeNull();
    expect(element.shadowRoot?.activeElement).toBe(heading);
    expect(heading?.getAttribute("tabindex")).toBe("-1");
  });
});

describe("resolveLatestGraph", () => {
  it("reuses classification for fresh matching bytes and bypasses or retires cache writes", async () => {
    const candidate = linkFor("/tmp/cache-test.txt", 1);
    const cache = new Map<string, { text: string; signals: number }>();
    let digest = "a".repeat(64);
    let current = true;
    const read = vi.fn(async (item: PluginSessionLink) => graphArtifact(item, nonPmGraphText, digest));
    const options = { cache, isCurrent: () => current };
    const resolve = createCachedGraphResolver(options);
    expect((await resolve(snapshotWith([candidate]), probeText, read)).status).toBe("ready");
    expect(cache.size).toBe(1);
    const stored = [...cache.values()][0];
    if (stored === undefined) throw new Error("missing cache entry");
    stored.signals = 0;
    expect((await resolve(snapshotWith([candidate]), probeText, read)).status).toBe("empty");
    expect(read).toHaveBeenCalledTimes(2);
    const bypass = createCachedGraphResolver({ ...options, bypassCache: true });
    expect((await bypass(snapshotWith([candidate]), probeText, read)).status).toBe("ready");
    digest = "b".repeat(64);
    expect((await resolve(snapshotWith([candidate]), probeText, read)).status).toBe("ready");
    expect(cache.size).toBe(2);
    digest = "c".repeat(64);
    current = false;
    await resolve(snapshotWith([candidate]), probeText, read);
    expect(cache.size).toBe(2);
  });

  it("forwards cache bypass to the resolver probe and full read", async () => {
    const candidate = linkFor("/tmp/bypass-propagation", 1);
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, nonPmGraphText, true));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, nonPmGraphText));
    const resolve = createCachedGraphResolver({ cache: new Map(), isCurrent: () => true, bypassCache: true });

    await expect(resolve(snapshotWith([candidate]), probe, read)).resolves.toMatchObject({ status: "ready", link: candidate });

    expect(probe).toHaveBeenCalledWith(candidate, expect.objectContaining({ maxBytes: 8_192, bypassCache: true }));
    expect(read).toHaveBeenCalledWith(candidate, expect.objectContaining({ bypassCache: true }));
  });

  it("classifies extensionless URLs by content, not labels or filenames", async () => {
    const extensionlessUrl = linkFor("https://graphs.example.test/latest", 3, "url");
    await expect(resolveLatestGraph(
      snapshotWith([extensionlessUrl]),
      async (link) => graphProbe(link, nonPmGraphText),
      async (link) => graphArtifact(link, nonPmGraphText),
    )).resolves.toMatchObject({ status: "ready", link: extensionlessUrl });

    const misleading = { ...linkFor("/tmp/progress-12.txt", 4), label: "Latest graph progress" };
    await expect(resolveLatestGraph(
      snapshotWith([misleading]),
      async (link) => graphProbe(link, graphlessPmNamedText),
      async (link) => graphArtifact(link, graphlessPmNamedText),
    )).resolves.toMatchObject({ status: "empty" });
  });

  it("reports incomplete read-budget instead of claiming the latest graph", async () => {
    const newer = Array.from({ length: 13 }, (_, index) => linkFor(`/tmp/large-newer-${String(index)}.txt`, 30 - index));
    const largeNonGraphText = "ordinary prose ".repeat(700);
    expect(new TextEncoder().encode(largeNonGraphText).byteLength).toBeGreaterThan(8_192);
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, largeNonGraphText.slice(0, 8_192), true));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, largeNonGraphText));

    const result = await resolveLatestGraph(snapshotWith(newer), probe, read);

    expect(probe.mock.calls.length).toBeLessThanOrEqual(24);
    expect(read).toHaveBeenCalledTimes(8);
    expect(read.mock.calls.length).toBeLessThanOrEqual(8);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
    expect(result.link).toBeUndefined();
    expect(result.title).toBeUndefined();
  });

  it("finds an older graph after newer non-graph links", async () => {
    const newer = newerNonGraphLinks.slice(0, 7);
    const probe = vi.fn(async (link: PluginSessionLink) => link === pmFullRenderLink
      ? graphProbe(link, BUILD_U, true)
      : graphProbe(link, "ordinary prose", false));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, link === pmFullRenderLink ? BUILD_U : "ordinary prose"));

    const result = await resolveLatestGraph(snapshotWith([...newer, pmFullRenderLink]), probe, read);

    expect(result.status).toBe("ready");
    expect(result.link).toBe(pmFullRenderLink);
    expect(result.title).toBe("latest graph");
    expect(probe).toHaveBeenCalledTimes(8);
    expect(probe.mock.calls.length).toBeLessThanOrEqual(24);
    expect(read).toHaveBeenCalledTimes(8);
    expect(read).toHaveBeenLastCalledWith(pmFullRenderLink);
  });

  it("falls back to an older graph after more than twelve newer probe failures", async () => {
    const probe = vi.fn(async (link: PluginSessionLink) => link === pmFullRenderLink
      ? graphProbe(link, BUILD_U)
      : errorProbe(link, "unsupported"));
    const result = await resolveLatestGraph(snapshotWith([...newerNonGraphLinks, pmFullRenderLink]), probe, readGraph);
    expect(result.status).toBe("ready");
    expect(result.link).toBe(pmFullRenderLink);
    expect(result.title).toBe("latest readable graph");
    expect(probe).toHaveBeenCalledTimes(14);
  });

  it("accepts extensionless and non-PM graph content", async () => {
    expect((await resolveLatestGraph(snapshotFor(extensionlessGraphTarget), probeText, readGraph)).status).toBe("ready");
    const nonPm = linkFor("/tmp/non-pm-graph", 2);
    const result = await resolveLatestGraph(snapshotWith([nonPm]), async (link) => graphProbe(link, BUILD_A), async (link) => graphArtifact(link, BUILD_A));
    expect(result.status).toBe("ready");
    expect(result.link).toBe(nonPm);
  });

  it("handles repeated citations and every supported target shape", async () => {
    const targets: { target: string; kind: "file" | "url" }[] = [
      { target: extensionlessGraphTarget, kind: "file" },
      { target: urlGraphTarget, kind: "url" },
      { target: "file://localhost/tmp/a.txt", kind: "file" },
      { target: "file:///tmp/a%20b.txt", kind: "file" },
      { target: "file:///tmp/a%2520b.txt", kind: "file" },
    ];
    for (const entry of targets) {
      const candidate = linkFor(entry.target, 2, entry.kind);
      const read = vi.fn(async (link: PluginSessionLink) => {
        if (link.target === "file:///tmp/a%2520b.txt") {
          expect(decodeURIComponent(new URL(link.target).pathname)).toBe("/tmp/a%20b.txt");
        }
        return graphArtifact(link, nonPmGraphText);
      });
      await expect(resolveLatestGraph(snapshotWith([candidate]), probeText, read)).resolves.toMatchObject({ status: "ready", link: candidate });
    }

    const repeated = { ...pmFullRenderLink, occurrences: 3 };
    await expect(resolveLatestGraph(snapshotWith([repeated]), probeText, readGraph)).resolves.toMatchObject({ status: "ready", link: repeated });

    const denied = linkFor("/outside/denied.txt", 2);
    const deniedResult = await resolveLatestGraph(snapshotWith([denied]), async (link) => errorProbe(link, "denied"), readGraph);
    expect(deniedResult).toMatchObject({ status: "error", error: { code: "denied" } });
  });

  it("full-reads a complete graphless probe before classifying the artifact", async () => {
    const link = linkFor("/tmp/ordinary-prose.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, "ordinary prose", false));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, nonPmGraphText));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toMatchObject({ status: "ready", link, text: nonPmGraphText, artifact: { sha256: "a".repeat(64) } });
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it("full-reads a truncated graphless probe before classifying the artifact", async () => {
    const link = linkFor("/tmp/large-ordinary-prose.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, "ordinary prose", true));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, "ordinary prose"));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toEqual({ status: "empty" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("full-reads a truncated graphless prefix when later bytes carry graph signals", async () => {
    const link = linkFor("/tmp/graph-after-prefix.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, "ordinary prose", true));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, nonPmGraphText));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toMatchObject({ status: "ready", link, text: nonPmGraphText });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("treats a complete graph probe's full-read failure as terminal", async () => {
    const link = linkFor("/tmp/complete-graph.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, nonPmGraphText, false));
    const read = vi.fn(async (candidate: PluginSessionLink) => errorRead(candidate, "not-found"));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(result.artifact).toBeUndefined();
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it("rejects a graph-like probe when the full read is SOURCE-STRING", async () => {
    const link = linkFor("/tmp/graph-like-source", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, BUILD_U, true));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, SOURCE_STRING));
    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);
    expect(result).toEqual({ status: "empty" });
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it("treats a newer accepted-text full-read failure as terminal", async () => {
    const newerAcceptedText = linkFor("/tmp/newer-accepted.txt", 30);
    const probeAcceptedThenFail = vi.fn(async (link: PluginSessionLink) => graphProbe(link, nonPmGraphText, true));
    const readFails = vi.fn(async (link: PluginSessionLink) => errorRead(link, "not-found"));
    const result = await resolveLatestGraph(snapshotWith([newerAcceptedText, pmFullRenderLink]), probeAcceptedThenFail, readFails);
    expect(result).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(readFails).toHaveBeenCalledTimes(1);
  });

  it("labels an older successful graph as latest readable graph after a newer probe failure", async () => {
    const newerDenied = linkFor("/tmp/newer-denied.txt", 30);
    const probeDeniedThenGraph = vi.fn(async (link: PluginSessionLink) => link === newerDenied
      ? errorProbe(link, "denied")
      : graphProbe(link, BUILD_U));
    const result = await resolveLatestGraph(snapshotWith([newerDenied, pmFullRenderLink]), probeDeniedThenGraph, readGraph);
    expect(result).toMatchObject({ status: "ready", title: "latest readable graph", newerUnreadable: { target: newerDenied.target, code: "denied" } });
  });

  it("probes strictly sequentially with the resolver byte limit", async () => {
    const links = [linkFor("/tmp/first.txt", 2), linkFor("/tmp/second.txt", 1)];
    const probe = vi.fn(async (link: PluginSessionLink, options?: { maxBytes?: number }) => {
      expect(options).toEqual({ maxBytes: 8192 });
      return graphProbe(link, nonPmGraphText, true);
    });
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, "ordinary text"));
    const result = await resolveLatestGraph(snapshotWith([links[0]!, links[1]!]), probe, read);
    expect(probe).toHaveBeenNthCalledWith(1, links[0], { maxBytes: 8192 });
    expect(probe).toHaveBeenNthCalledWith(2, links[1], { maxBytes: 8192 });
    expect(result.status).toBe("empty");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops after the probe budget without claiming a latest graph", async () => {
    const links = Array.from({ length: 25 }, (_, index) => linkFor(`/tmp/probe-${String(index)}.txt`, 100 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => errorProbe(link, "unsupported"));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, nonPmGraphText));
    const result = await resolveLatestGraph(snapshotWith(links), probe, read);
    expect(probe).toHaveBeenCalledTimes(24);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "probe-budget" });
    expect(result.title).toBeUndefined();
  });

  it("stops at the read cap for complete prose before reaching an older graph", async () => {
    const newer = Array.from({ length: 24 }, (_, index) => linkFor(`/tmp/prose-${String(index)}`, 100 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, link === pmFullRenderLink ? BUILD_U : "ordinary prose"));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, link === pmFullRenderLink ? BUILD_U : "ordinary prose"));

    const result = await resolveLatestGraph(snapshotWith([...newer, pmFullRenderLink]), probe, read);

    expect(probe).toHaveBeenCalledTimes(8);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
    expect(result.title).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(8);
  });

  it("stops after the full-read budget without claiming a latest graph", async () => {
    const links = Array.from({ length: 10 }, (_, index) => linkFor(`/tmp/read-${String(index)}.txt`, 100 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, nonPmGraphText, true));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, "ordinary text"));
    const result = await resolveLatestGraph(snapshotWith(links), probe, read);
    expect(read).toHaveBeenCalledTimes(8);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
    expect(result.title).toBeUndefined();
  });

  it("allows the final permitted full read to publish a graph", async () => {
    const links = Array.from({ length: 8 }, (_, index) => linkFor(`/tmp/final-${String(index)}.txt`, 100 - index));
    const final = links[7];
    if (final === undefined) throw new Error("Expected final candidate");
    const result = await resolveLatestGraph(
      snapshotWith(links),
      async (link) => graphProbe(link, nonPmGraphText, true),
      async (link) => graphArtifact(link, link === final ? nonPmGraphText : "ordinary text"),
    );
    expect(result).toMatchObject({ status: "ready", link: final });
  });

  it.each(CORE_GRAPH_FIXTURES.filter(({ expected }) => expected === "empty"))("rejects the complete non-graph fixture $id", async (fixture) => {
    const result = await resolveFixture(fixture);
    expect(result.status).toBe("empty");
    expect(result.link).toBeUndefined();
    expect(result.title).toBeUndefined();
  });

  it.each(CORE_GRAPH_FIXTURES.filter(({ expected }) => expected === "ready"))("accepts the complete generic graph fixture $id", async (fixture) => {
    const result = await resolveFixture(fixture);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(fixture.text);
    expect(result.artifact?.text).toBe(fixture.text);
  });

  it("removes exactly one leading BOM for classification and preserves both BOM code points in ready text", async () => {
    const single = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-BUILD-U");
    const doubled = CORE_GRAPH_FIXTURES.find(({ id }) => id === "DOUBLE-BOM-BUILD-U");
    const payload = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-PAYLOAD-BUILD-U");
    if (single === undefined || doubled === undefined || payload === undefined) throw new Error("Missing pinned BOM fixture");
    expect((await resolveFixture(single)).text).toBe(single.text);
    expect(doubled.text.startsWith("\uFEFF\uFEFFBuild progress")).toBe(true);
    expect(await resolveFixture(doubled)).toEqual({ status: "empty" });
    const ready = await resolveFixture(payload);
    expect(ready.status).toBe("ready");
    expect(ready.text).toBe("\uFEFFBuild progress\n├─ contracts \uFEFFdone\n└─ tests pending\nPROGRESS done: 3/4\n");
    expect(ready.artifact?.text).toBe(payload.text);
    expect(ready.text?.match(/\uFEFF/gu)).toHaveLength(2);
  });

  it.each([
    ["named numeric fraction", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n", "ready"],
    ["named total suffix", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/total\n", "ready"],
    ["equals named field", "├─ contracts done\n└─ tests pending\nPROGRESS done = 3/4\n", "ready"],
    ["multiple numeric fields", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4 | pending: 1/4\n", "ready"],
    ["case-insensitive heading", "pRoGrEsS graph\n├─ contracts done\n└─ tests pending\n", "ready"],
    ["exact-case meter prefix", "├─ contracts done\n└─ tests pending\nProgress [██] 100%\n", "ready"],
    ["lowercase meter prefix is rejected", "├─ contracts done\n└─ tests pending\nprogress [██] 100%\n", "empty"],
    ["meter prefix requires its literal space", "├─ contracts done\n└─ tests pending\nProgress[██] 100%\n", "empty"],
    ["one selected rail between rows", "Build progress\n├─ contracts done\n│\n└─ tests pending\n", "ready"],
    ["multiple selected rails between rows", "Build progress\n├─ contracts done\n│\n│\n└─ tests pending\n", "ready"],
    ["selected rail run after the final row is rejected", "Build progress\n├─ contracts done\n└─ tests pending\n│\n│\n", "empty"],
    ["rail from the other family is rejected", "Build progress\n+- contracts done\n│\n+- tests pending\n", "empty"],
    ["additional Unicode branch-marker dashes are allowed", "Build progress\n├── contracts done\n└── tests pending\n", "ready"],
    ["wrong Unicode branch-marker dash is rejected", "Build progress\n├- contracts done\n└─ tests pending\n", "empty"],
    ["evidence after all rows", "Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n", "ready"],
    ["evidence before final row", "Build progress\n├─ contracts done\nPROGRESS done: 3/4\n└─ tests pending\n", "empty"],
    ["mixed tree row families", "Build progress\n├─ contracts done\n+- tests pending\n", "empty"],
    ["mixed meter cell families", "├─ contracts done\n└─ tests pending\n[##██]\n", "empty"],
    ["bare total suffix", "├─ contracts done\n└─ tests pending\nPROGRESS 3/total\n", "empty"],
    ["ASCII rule with Unicode rows", "Build progress\n---\n├─ contracts done\n└─ tests pending\n", "empty"],
    ["Unicode closing rule with ASCII rows", "Build progress\n+- contracts done\n+- tests pending\n───\n", "empty"],
    ["LF separators remain valid", "Build progress\n├─ contracts done\n└─ tests pending\n", "ready"],
    ["CRLF separators remain valid", "Build progress\r\n├─ contracts done\r\n└─ tests pending\r\n", "ready"],
    ["lone CR is rejected as a control", "Build progress\r├─ contracts done\n└─ tests pending\n", "empty"],
    ["positive zero-padded graph number", "Graph #0007\n├─ contracts done\n└─ tests pending\n", "ready"],
    ["zero graph number", "Graph #0000\n├─ contracts done\n└─ tests pending\n", "empty"],
  ] as const)("pins generic summary order and syntax for %s", async (_name, text, expected) => {
    expect((await resolveText(text)).status).toBe(expected);
  });

  it.each([
    ["outer whitespace and trailing spaces", " \nBuild progress  \n├─ contracts done \n└─ tests pending  \n \n", "ready"],
    ["plain outer fence", "```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n", "ready"],
    ["plaintext outer fence", "```plaintext\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n", "ready"],
    ["unclosed fence", "```text\nBuild progress\n├─ contracts done\n└─ tests pending\n", "empty"],
    ["nested fence", "```text\n```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n```\n", "empty"],
    ["second fenced block", "```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n", "empty"],
    ["Unicode opening and closing rules", "Graph\n───\n├─ contracts done\n└─ tests pending\n───\n", "ready"],
    ["ASCII rules and selected rails", "Graph\n---\n+- contracts done\n|\n|\n+- tests pending\n---\n", "ready"],
    ["summary after closing rule", "───\n├─ contracts done\n└─ tests pending\n───\ndone 3, pending=1\n", "ready"],
    ["two-space and dot summary separators", "├─ contracts done\n└─ tests pending\ncomplete:3  total:4 · unknown:0\n", "ready"],
    ["empty branch label", "Graph\n├─  \n└─ tests pending\n", "empty"],
    ["status words confined to labels", "├─ progress done: 3/4 | 75%\n└─ progress pending: 1/4\n", "empty"],
    ["prose percentage", "├─ contracts done\n└─ tests pending\nThe work is 50% complete\n", "empty"],
    ["single meter cell", "├─ contracts done\n└─ tests pending\n[█]\n", "empty"],
    ["out-of-range meter percentage", "├─ contracts done\n└─ tests pending\n[██] 101%\n", "empty"],
    ["rule before final row", "Graph\n├─ contracts done\n───\n└─ tests pending\n", "empty"],
    ["rule after summary", "Graph\n├─ contracts done\n└─ tests pending\ndone:3/4\n───\n", "empty"],
    ["tab in label", "Graph\n├─ contracts\tdone\n└─ tests pending\n", "empty"],
    ["NUL in label", "Graph\n├─ contracts\u0000done\n└─ tests pending\n", "empty"],
    ["DEL in label", "Graph\n├─ contracts\u007fdone\n└─ tests pending\n", "empty"],
    ["unpaired high surrogate", "Graph\n├─ contracts\ud800done\n└─ tests pending\n", "empty"],
    ["unpaired low surrogate", "Graph\n├─ contracts\udc00done\n└─ tests pending\n", "empty"],
    ["Unicode scalar and literal escaped payload", "Graph\n├─ contracts 🧪\n└─ tests \\u{0009}\n", "ready"],
    ["Unicode line separator inside a label", "Graph\n├─ contracts\u2028done\n└─ tests pending\n", "ready"],
    ["Unicode paragraph separator inside an ASCII label", "Graph\n+- contracts\u2029done\n+- tests pending\n", "ready"],
  ] as const)("pins complete generic envelope and payload for %s", async (_name, text, expected) => {
    const result = await resolveText(text);
    expect(result.status).toBe(expected);
    if (expected === "ready") expect(result.text).toBe(text);
  });

  it("requires complete graph layout and independent evidence and leaves title absent for graphless results", async () => {
    const graphlessTexts = [
      "graph #12",
      "│ one branch",
      "[░░]",
      "done: 1/2",
      PIPES,
    ];
    for (const text of graphlessTexts) {
      const link = linkFor(`/tmp/${String(text.length)}.txt`, 10);
      const result = await resolveLatestGraph(snapshotWith([link]), async (candidate) => graphProbe(candidate, text), async (candidate) => graphArtifact(candidate, text));
      expect(result).toMatchObject({ status: "empty" });
      expect(result.title).toBeUndefined();
    }
    const graphlessLink = linkFor("/tmp/progress-12.txt", 10);
    const graphless = await resolveLatestGraph(snapshotWith([graphlessLink]), async (candidate) => graphProbe(candidate, graphlessPmNamedText), async (candidate) => graphArtifact(candidate, graphlessPmNamedText));
    expect(graphless).toMatchObject({ status: "empty" });
    expect(graphless.title).toBeUndefined();
  });

  it("reads URLs and one-pass encoded file targets through the provided service", async () => {
    const urlLink = linkFor(urlGraphTarget, 4, "url");
    const encoded = linkFor("file:///tmp/a%20b.txt", 3, "file");
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, nonPmGraphText));
    const result = await resolveLatestGraph(snapshotWith([urlLink, encoded]), async (link) => graphProbe(link, nonPmGraphText, true), read);
    expect(result.status).toBe("ready");
    expect(read).toHaveBeenCalledWith(urlLink);
    expect(read).not.toHaveBeenCalledWith(encoded);
    expect(encoded.target).toBe("file:///tmp/a%20b.txt");
  });

  it("arbitrates unsupported, denied, network, cors, status, and too-large probe failures", async () => {
    const codes: PluginSessionArtifactErrorCode[] = ["unsupported", "denied", "network", "cors", "status", "too-large"];
    const links = codes.map((code, index) => linkFor(`/tmp/${code}.txt`, 20 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => errorProbe(link, codes.find((code) => link.target.includes(code)) ?? "unavailable"));
    const result = await resolveLatestGraph(snapshotWith(links), probe, async (link) => graphArtifact(link, nonPmGraphText));
    expect(result).toMatchObject({ status: "error", error: { code: "unsupported" } });
    expect(result.title).toBeUndefined();
  });

  it.each(["not-found", "denied", "network", "status"] as const)("returns a full-read %s failure terminally", async (code) => {
    const newer = linkFor(`/tmp/accepted-${code}.txt`, 4);
    const older = linkFor("/tmp/older-graph.txt", 3);
    const result = await resolveLatestGraph(
      snapshotWith([newer, older]),
      async (link) => graphProbe(link, nonPmGraphText, true),
      async (link) => errorRead(link, code),
    );
    expect(result).toMatchObject({ status: "error", error: { code } });
  });

  it.each([
    ["two tokens with the first fingerprint", [F, "digest"], F, false],
    ["two tokens with the second fingerprint", [F, "digest"], "digest", true],
    ["three tokens", ["a".repeat(64), F, "digest"], F, true],
    ["three tokens with another second token", [F, "a".repeat(64), "digest"], F, false],
    ["one token", ["digest"], "digest", false],
  ] as const)("verifies the second filename token for %s", async (_name, values, recorded, verified) => {
    const digest = createHash("sha256").update(nonPmGraphText).digest("hex");
    const tokens = values.map((value) => value === "digest" ? digest : value);
    const candidate = {
      ...linkFor(`/tmp/graph-${tokens.join("_")}.txt`, 4),
      verification: { digest, fingerprint: recorded === "digest" ? digest : recorded, ordinal: { message: 4, part: 0, match: 0 } },
    };
    const result = await resolveLatestGraph(snapshotWith([candidate]), probeText, async (link) => graphArtifact(link, nonPmGraphText, digest));
    expect(result).toMatchObject({ status: "ready", verified, artifact: { sha256: digest } });
  });

  it("verifies filename tokens around an escaped literal delimiter", async () => {
    const digest = createHash("sha256").update(nonPmGraphText).digest("hex");
    const candidate = {
      ...linkFor(`/tmp/graph-${"a".repeat(64)}\\#${F}_${digest}.txt`, 4),
      verification: { digest, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } },
    };
    await expect(resolveLatestGraph(snapshotWith([candidate]), probeText, async (link) => graphArtifact(link, nonPmGraphText, digest)))
      .resolves.toMatchObject({ status: "ready", verified: true });
  });

  it("uses exact verification bytes and filename evidence", async () => {
    const filenameDigestOnly = { ...linkFor(`/tmp/report-${D}.txt`, 4), verification: { digest: D, ordinal: { message: 4, part: 0, match: 0 } } };
    const adjacentAgree = { ...linkFor(`/tmp/report-${"a".repeat(64)}-${F}-${D}.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const adjacentDisagree = { ...adjacentAgree, verification: { ...adjacentAgree.verification, fingerprint: "a".repeat(64) } };
    const nonAdjacent = { ...linkFor(`/tmp/report-${"a".repeat(64)}-${F}-middle-${D}.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const multiToken = { ...linkFor(`/tmp/report-${"a".repeat(64)}_${F}_middle_${D}.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const wrongBytes = { ...adjacentAgree, verification: { ...adjacentAgree.verification } };
    const malformed = { ...linkFor(`/tmp/report-${F}-not-a-digest.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const resolve = (link: PluginSessionLink, sha256 = D) => resolveLatestGraph(snapshotWith([link]), async (candidate) => graphProbe(candidate, nonPmGraphText, true), async (candidate) => graphArtifact(candidate, nonPmGraphText, sha256));

    await expect(resolve(filenameDigestOnly)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(adjacentAgree)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(adjacentDisagree)).resolves.toMatchObject({ status: "ready", verified: false });
    await expect(resolve(nonAdjacent)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(multiToken)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(wrongBytes, "b".repeat(64))).resolves.toMatchObject({ status: "ready", verified: false });
    await expect(resolve(malformed)).resolves.toMatchObject({ status: "ready", verified: false });
  });

  it("preserves the exact fixture evidence inputs", () => {
    expect(pmCitationMessage).toContain(F);
    expect(BUILD_U).toContain("PROGRESS done: 3/4");
  });
});
