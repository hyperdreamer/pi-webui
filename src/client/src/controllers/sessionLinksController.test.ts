import { createHash } from "node:crypto";
import { createCachedGraphResolver, resolveLatestGraph } from "../../../../pi-webui-plugins/session-graph/graphResolver";
import { BUILD_U } from "../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalSessionLinkTarget, extractSessionLinks, projectVisibleParts } from "../../../shared/sessionLinks";
import type { SessionLinksResponse, SessionUiEvent } from "../../../shared/apiTypes";
import { SessionController, type SelectedSessionObserver } from "./sessionController";
import { SessionSocket } from "../sessionSocket";
import { initialAppState } from "../appState";
import { defaultApi, EmitSocket, FakeSocket, oldSession, status, workspace, type AppState } from "./sessionController.testSupport";
import type { PluginSessionLink, PluginSessionLinkSnapshot, PluginSessionProbeOptions } from "@hyperdreamer/pi-webui/plugin-api";
import { SessionLinksController, probeSessionLinkUrl, readSessionLinkUrl, type SessionLinksControllerDependencies } from "./sessionLinksController";

const authoritative: SessionLinksResponse = {
  contractVersion: 1,
  sessionId: "session-1",
  cwd: "/repo",
  seq: 10,
  readRevision: 1,
  messageCount: 4,
  links: [{
    id: "file\u0000/tmp/graph.txt",
    target: "/tmp/graph.txt",
    kind: "file",
    occurrences: 1,
    firstOrdinal: { message: 3, part: 0, match: 0 },
    lastOrdinal: { message: 3, part: 0, match: 0 },
    sessionId: "session-1",
    source: { kind: "assistant" },
  }],
  truncated: false,
  oldestScannedIndex: 0,
};

describe("SessionLinksController", () => {
  it("publishes loading and the authoritative snapshot for a selection", async () => {
    let resolveLinks: ((response: SessionLinksResponse) => void) | undefined;
    const dependencies: SessionLinksControllerDependencies = {
      links: vi.fn(() => new Promise<SessionLinksResponse>((resolve) => {
        resolveLinks = resolve;
      })),
      artifactProbe: vi.fn(),
      artifactRead: vi.fn(),
      urlProbe: vi.fn(),
      urlRead: vi.fn(),
    };
    const controller = new SessionLinksController(dependencies);
    const revisions: number[] = [];
    controller.subscribe(() => { revisions.push(controller.snapshot().revision); });

    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    expect(controller.snapshot()).toMatchObject({ status: "loading", machineId: "local", sessionId: "session-1", sessionCwd: "/repo", links: [], branchEpoch: 1 });

    resolveLinks?.(authoritative);
    await Promise.resolve();

    const ready = controller.snapshot();
    expect(ready).toMatchObject({ status: "ready", messageCount: 4, links: authoritative.links, truncated: false });
    expect(Object.isFrozen(ready)).toBe(true);
    expect(controller.snapshot()).toBe(ready);
    controller.deselected();
    expect(controller.snapshot()).toMatchObject({ status: "idle", machineId: "", sessionId: "", sessionCwd: "", branchEpoch: 0, messageCount: 0, links: [], truncated: false });
    expect(revisions.length).toBeGreaterThan(0);
  });

  it("rebases post-watermark live links and drops covered events", async () => {
    let resolveLinks: ((response: SessionLinksResponse) => void) | undefined;
    const dependencies = createDependencies((responseResolver) => { resolveLinks = responseResolver; });
    const controller = new SessionLinksController(dependencies);
    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    resolveLinks?.(authoritative);
    await flush();

    controller.liveEvent({ machineId: "local", sessionId: "session-1" }, {
      type: "message.end",
      message: { role: "assistant", content: "[new](/tmp/new.txt)" },
      seq: 11,
    }, { socketIncarnation: 1, seq: 11 });
    expect(controller.snapshot().links.find((link) => link.target === "/tmp/new.txt")?.lastOrdinal).toEqual({ message: 4, part: 0, match: 0 });

    controller.liveEvent({ machineId: "local", sessionId: "session-1" }, {
      type: "tool.end",
      toolName: "read",
      toolCallId: "tool-1",
      text: "[graph](/tmp/graph.txt)",
      isError: false,
      seq: 10,
    }, { socketIncarnation: 1, seq: 10 });
    expect(controller.snapshot().links.find((link) => link.target === "/tmp/graph.txt")?.occurrences).toBe(1);
  });

  it("retains a completion delivered while the authoritative read is pending exactly once", async () => {
    let resolveLinks: ((response: SessionLinksResponse) => void) | undefined;
    const dependencies = createDependencies((responseResolver) => { resolveLinks = responseResolver; });
    const controller = new SessionLinksController(dependencies);
    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    controller.liveEvent({ machineId: "local", sessionId: "session-1" }, {
      type: "message.end",
      message: { role: "assistant", content: "[new](/tmp/new.txt)" },
      seq: 11,
    }, { socketIncarnation: 1, seq: 11 });
    controller.liveEvent({ machineId: "local", sessionId: "session-1" }, {
      type: "message.end",
      message: { role: "assistant", content: "[second](/tmp/second.txt)" },
      seq: 12,
    }, { socketIncarnation: 1, seq: 12 });

    expect(controller.snapshot()).toMatchObject({
      status: "loading",
      links: [
        { target: "/tmp/new.txt", pending: true, lastOrdinal: { message: 2_147_483_647, part: 0, match: 0 } },
        { target: "/tmp/second.txt", pending: true, lastOrdinal: { message: 2_147_483_647, part: 1, match: 0 } },
      ],
    });

    resolveLinks?.(authoritative);
    await flush();

    expect(controller.snapshot().links.filter((link) => link.target === "/tmp/new.txt")).toHaveLength(1);
    expect(controller.snapshot().links.find((link) => link.target === "/tmp/new.txt")?.occurrences).toBe(1);
  });

  it("resets the read revision baseline for a new socket incarnation", async () => {
    const first = deferred<SessionLinksResponse>();
    const second = deferred<SessionLinksResponse>();
    let linksCalls = 0;
    const dependencies: SessionLinksControllerDependencies = {
      links: vi.fn(() => {
        linksCalls += 1;
        return linksCalls === 1 ? first.promise : second.promise;
      }),
      artifactProbe: vi.fn(),
      artifactRead: vi.fn(),
      urlProbe: vi.fn(),
      urlRead: vi.fn(),
    };
    const controller = new SessionLinksController(dependencies);
    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    resolveDeferred(first, authoritative);
    await flush();

    controller.sessionLinksIncarnation({ machineId: "local", sessionId: "session-1", socketIncarnation: 2 });
    resolveDeferred(second, authoritative);
    await flush();

    expect(controller.snapshot().status).toBe("ready");
    expect(linksCalls).toBe(2);
  });
  it("rejects stale links before invoking an artifact adapter", async () => {
    let resolveLinks: ((response: SessionLinksResponse) => void) | undefined;
    let artifactReads = 0;
    let urlReads = 0;
    const dependencies = createDependencies((responseResolver) => { resolveLinks = responseResolver; });
    dependencies.artifactRead = vi.fn(() => {
      artifactReads += 1;
      return Promise.reject(new Error("unexpected artifact read"));
    });
    dependencies.urlRead = vi.fn(() => {
      urlReads += 1;
      return Promise.reject(new Error("unexpected URL read"));
    });
    const controller = new SessionLinksController(dependencies);
    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    resolveLinks?.(authoritative);
    await flush();
    const link = controller.snapshot().links[0];
    if (link === undefined) throw new Error("Expected an authoritative link");

    controller.deselected();
    const result = await controller.read(link);

    expect(result).toMatchObject({ ok: false, error: { code: "stale" } });
    expect(artifactReads).toBe(0);
    expect(urlReads).toBe(0);
  });

  it("publishes journal overflow before starting its rescan", async () => {
    const first = deferred<SessionLinksResponse>();
    const rescan = deferred<SessionLinksResponse>();
    const dependencies: SessionLinksControllerDependencies = {
      links: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(rescan.promise),
      artifactProbe: vi.fn(),
      artifactRead: vi.fn(),
      urlProbe: vi.fn(),
      urlRead: vi.fn(),
    };
    const controller = new SessionLinksController(dependencies);
    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    resolveDeferred(first, authoritative);
    await flush();

    for (let index = 0; index < 2_001; index += 1) {
      const event: SessionUiEvent = {
        type: "message.end",
        message: { role: "assistant", content: `[link](/tmp/live-${String(index)}.txt)` },
        seq: 11 + index,
      };
      controller.liveEvent({ machineId: "local", sessionId: "session-1" }, event, { socketIncarnation: 1, seq: event.seq });
    }

    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "journal-overflow", truncated: true });
    resolveDeferred(rescan, { ...authoritative, readRevision: 2 });
    await flush();
    expect(controller.snapshot().status).toBe("ready");
  });

  describe("URL artifact BOM preservation", () => {
    const urlLink: PluginSessionLink = {
      id: "url\u0000https://graphs.example.test/bom",
      target: "https://graphs.example.test/bom",
      kind: "url",
      occurrences: 1,
      firstOrdinal: { message: 1, part: 0, match: 0 },
      lastOrdinal: { message: 1, part: 0, match: 0 },
      sessionId: "session-1",
      branchEpoch: 1,
      source: { kind: "assistant" },
    };
    const graphPrefix = "\uFEFF" + BUILD_U.slice(0, BUILD_U.indexOf("pending"));
    const prefixTextBytes = new TextEncoder().encode(graphPrefix).byteLength;
    const asciiPadding = 8191 - prefixTextBytes;
    if (asciiPadding < 0) throw new Error("Graph prefix exceeds streaming probe boundary");
    const fullText = graphPrefix + "x".repeat(asciiPadding) + "€" + "x".repeat(9000) + "\nPROGRESS done: 3/4\n";
    const bodyBytes = new TextEncoder().encode(fullText);
    const expectedPrefix = graphPrefix + "x".repeat(asciiPadding);
    const glyphBytes = new TextEncoder().encode("├");
    const glyphStart = bodyBytes.findIndex((_, offset) => glyphBytes.every((byte, index) => bodyBytes[offset + index] === byte));
    if (glyphStart < 0) throw new Error("Expected the UTF-8 branch glyph in the real response bytes");
    const snapshot: PluginSessionLinkSnapshot = {
      status: "ready", machineId: "local", sessionId: "session-1", sessionCwd: "/repo",
      messageCount: 1, branchEpoch: 1, revision: 1, links: [urlLink], truncated: false,
    };
    const mockFetch = () => {
      const fetchMock = vi.fn<typeof fetch>(() => {
        const cuts = [glyphStart + 1, glyphStart + 2, 8192, bodyBytes.byteLength];
        const chunks: Uint8Array[] = [];
        let start = 0;
        for (const end of cuts) {
          if (end > start) chunks.push(bodyBytes.slice(start, end));
          start = end;
        }
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
          },
        });
        return Promise.resolve(new Response(body, {
          status: 200, headers: { "content-type": "text/plain; charset=utf-8" },
        }));
      });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };

    afterEach(() => { vi.unstubAllGlobals(); });

    it("preserves a leading BOM in an 8192-byte truncated streaming URL probe", async () => {
      const fetchMock = mockFetch();
      const signal = new AbortController().signal;
      const options = { maxBytes: 8192, signal } satisfies PluginSessionProbeOptions;
      expect(bodyBytes.byteLength).toBeGreaterThan(8192);
      expect([...bodyBytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const probe = await probeSessionLinkUrl(urlLink, options.maxBytes, { signal: options.signal });
      if (!probe.ok) throw new Error("Expected the truncated streaming URL probe");
      expect(probe).toMatchObject({ ok: true, bytes: 8193, truncated: true, mediaType: "text/plain" });
      expect(probe.text).toBe(expectedPrefix);
      expect(probe.text.startsWith("\uFEFFBuild progress")).toBe(true);
      expect(probe.text.charCodeAt(0)).toBe(0xfeff);
      expect(new TextEncoder().encode(probe.text).byteLength).toBeLessThanOrEqual(8192);
      expect(probe.text).toBe(expectedPrefix);
      expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "default", credentials: "omit", redirect: "follow" });
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    });

    it("preserves the full URL BOM independently and returns the original complete graph text", async () => {
      const fetchMock = mockFetch();
      const signal = new AbortController().signal;
      const artifact = await readSessionLinkUrl(urlLink, false, signal);
      expect(artifact.ok).toBe(true);
      if (!artifact.ok) throw new Error("Expected the complete BOM URL artifact");
      expect(artifact.text).toBe(fullText);
      expect(artifact.text.startsWith("\uFEFFBuild progress")).toBe(true);
      expect(artifact.text.charCodeAt(0)).toBe(0xfeff);
      expect(artifact.size).toBe(bodyBytes.byteLength);
      expect(artifact.sha256).toBe(createHash("sha256").update(bodyBytes).digest("hex"));
      const probe = vi.fn(() => Promise.resolve({ ok: true, link: urlLink, text: expectedPrefix, bytes: 8193, truncated: true, mediaType: "text/plain" }));
      const read = vi.fn(() => Promise.resolve(artifact));
      const result = await resolveLatestGraph(snapshot, probe, read);
      expect(result.status).toBe("ready");
      expect(result.text).toBe(fullText);
      expect(result.artifact?.text).toBe(fullText);
      expect(probe).toHaveBeenCalledExactlyOnceWith(urlLink, { maxBytes: 8192 });
      expect(read).toHaveBeenCalledExactlyOnceWith(urlLink);
      expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "default", credentials: "omit", redirect: "follow" });
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    });

    it("uses no-store for both bypass URL operations while retaining BOM bytes", async () => {
      const fetchMock = mockFetch();
      const probe = await probeSessionLinkUrl(urlLink, 8192, { bypassCache: true });
      expect(probe.ok).toBe(true);
      const artifact = await readSessionLinkUrl(urlLink, true);
      expect(artifact.ok).toBe(true);
      if (!artifact.ok) throw new Error("Expected the complete bypass URL artifact");
      expect(artifact.text.startsWith("\uFEFFBuild progress")).toBe(true);
      expect(fetchMock.mock.calls).toHaveLength(2);
      for (const [input, init] of fetchMock.mock.calls) {
        expect(input).toBe(urlLink.target);
        expect(init).toMatchObject({ cache: "no-store", credentials: "omit", redirect: "follow" });
        expect(init?.signal).toBeInstanceOf(AbortSignal);
      }
    });
  });

  it("applies the URL media, byte, cache, and UTF-8 policy", async () => {
    const link = {
      id: "url\u0000https://example.test/graph.txt",
      target: "https://example.test/graph.txt",
      kind: "url" as const,
      occurrences: 1,
      firstOrdinal: { message: 1, part: 0, match: 0 },
      lastOrdinal: { message: 1, part: 0, match: 0 },
      sessionId: "session-1",
      branchEpoch: 1,
      source: { kind: "assistant" as const },
    };
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>((input, init) => {
      void input;
      void init;
      return Promise.resolve(new Response("hello", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const probe = await probeSessionLinkUrl(link, 3);
    const read = await readSessionLinkUrl(link, true);

    expect(probe).toMatchObject({ ok: true, text: "hel", bytes: 4, truncated: true, mediaType: "text/plain" });
    expect(read).toMatchObject({ ok: true, text: "hello", size: 5, mediaType: "text/plain" });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit", redirect: "follow", cache: "default" });
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ cache: "no-store" });
    vi.unstubAllGlobals();
  });

  it.each([
    {
      description: "graphless HTTP 200 content",
      initialStatus: 200,
      initialResolution: { status: "empty" },
      initialCacheValues: [{ text: "ordinary prose", ready: false }],
      ordinaryReadModes: [false],
      requestCacheModes: ["default", "default", "no-store", "no-store"],
    },
    {
      description: "an HTTP 404 failure",
      initialStatus: 404,
      initialResolution: { status: "error", error: { code: "status", status: 404 } },
      initialCacheValues: [],
      ordinaryReadModes: [],
      requestCacheModes: ["default", "no-store", "no-store"],
    },
  ])("recovers from cached $description with a bypass URL probe and full read", async ({
    initialStatus, initialResolution, initialCacheValues, ordinaryReadModes, requestCacheModes,
  }) => {
    const link = {
      id: "url\u0000https://graphs.example.test/latest",
      target: "https://graphs.example.test/latest",
      kind: "url" as const,
      occurrences: 1,
      firstOrdinal: { message: 1, part: 0, match: 0 },
      lastOrdinal: { message: 1, part: 0, match: 0 },
      sessionId: "session-1",
      branchEpoch: 1,
      source: { kind: "assistant" as const },
    };
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [link] }); });
    const urlProbe = vi.fn<SessionLinksControllerDependencies["urlProbe"]>((candidate, maxBytes, options) =>
      probeSessionLinkUrl(candidate, maxBytes, options));
    const urlRead = vi.fn<SessionLinksControllerDependencies["urlRead"]>((candidate, bypassCache, signal) =>
      readSessionLinkUrl(candidate, bypassCache, signal));
    dependencies.urlProbe = urlProbe;
    dependencies.urlRead = urlRead;
    const controller = new SessionLinksController(dependencies);
    const graphText = BUILD_U;
    let graphAvailable = false;
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>((_input, init) => {
      const fresh = graphAvailable && init?.cache === "no-store";
      return Promise.resolve(new Response(fresh ? graphText : "ordinary prose", {
        status: fresh ? 200 : initialStatus,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=600" },
      }));
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
      await flush();
      const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
      const resolve = (bypassCache: boolean) => createCachedGraphResolver({
        cache,
        isCurrent: () => true,
        ...(bypassCache ? { bypassCache: true } : {}),
      })(controller.snapshot(), (candidate, options) => controller.probe(candidate, options), (candidate, options) => controller.read(candidate, options));

      await expect(resolve(false)).resolves.toMatchObject(initialResolution);
      expect([...cache.values()]).toEqual(initialCacheValues);
      expect(urlRead.mock.calls.map(([, bypassCache]) => bypassCache)).toEqual(ordinaryReadModes);
      expect(fetchMock.mock.calls.map(([, init]) => init?.cache)).toEqual(ordinaryReadModes.length === 0 ? ["default"] : ["default", "default"]);

      graphAvailable = true;
      const recovered = await resolve(true);
      if (initialStatus === 200) {
        expect(recovered.status).toBe("ready");
        if (recovered.status !== "ready") throw new Error("Expected graphless HTTP 200 content to recover as ready");
        expect(recovered.text).toBe(BUILD_U);
      } else {
        expect(recovered).toMatchObject({ status: "ready", link, text: BUILD_U });
      }

      const ordinaryProbe = urlProbe.mock.calls[0];
      const bypassProbe = urlProbe.mock.calls[1];
      expect(ordinaryProbe?.[0]).toMatchObject({ target: link.target, kind: "url" });
      expect(ordinaryProbe?.[1]).toBe(8_192);
      expect(ordinaryProbe?.[2]?.bypassCache).toBeUndefined();
      expect(ordinaryProbe?.[2]?.signal).toBeInstanceOf(AbortSignal);
      expect(bypassProbe?.[0]).toMatchObject({ target: link.target, kind: "url" });
      expect(bypassProbe?.[1]).toBe(8_192);
      expect(bypassProbe?.[2]?.bypassCache).toBe(true);
      expect(bypassProbe?.[2]?.signal).toBeInstanceOf(AbortSignal);
      expect(urlRead.mock.calls.map(([, bypassCache]) => bypassCache)).toEqual([...ordinaryReadModes, true]);
      expect(urlRead.mock.calls.at(-1)?.[2]).toBeInstanceOf(AbortSignal);
      expect(fetchMock.mock.calls.map(([target]) => target)).toEqual(requestCacheModes.map(() => link.target));
      expect(fetchMock.mock.calls.map(([, init]) => init?.cache)).toEqual(requestCacheModes);
      for (const [, init] of fetchMock.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      controller.deselected();
      vi.unstubAllGlobals();
    }
  });

  it("maps rejected external URL fetches to network without a cors result", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("blocked"))));
    const link = {
      id: "url\u0000https://example.test/graph.txt",
      target: "https://example.test/graph.txt",
      kind: "url" as const,
      occurrences: 1,
      firstOrdinal: { message: 1, part: 0, match: 0 },
      lastOrdinal: { message: 1, part: 0, match: 0 },
      sessionId: "session-1",
      branchEpoch: 1,
      source: { kind: "assistant" as const },
    };

    await expect(probeSessionLinkUrl(link, 100)).resolves.toMatchObject({ ok: false, error: { code: "network" } });
    vi.unstubAllGlobals();
  });
});

describe("selected-session observer integration", () => {
  function observer() {
    return {
      selected: vi.fn(), deselected: vi.fn(), branchReplaced: vi.fn(), liveEvent: vi.fn(), subscribed: vi.fn(),
      joinOverflow: vi.fn(), reconnected: vi.fn(), sessionLinksIncarnation: vi.fn(), discarded: vi.fn(),
    } satisfies SelectedSessionObserver;
  }

  it("retires the old observer on pending start and disposal", () => {
    const selectedObserver = observer();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, selectedSession: oldSession, sessions: [oldSession] };
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: { ...defaultApi, startSession: () => new Promise(() => undefined) }, socket: new FakeSocket(), selectedSessionObserver: selectedObserver,
    });
    void controller.startSession();
    expect(state.selectedSession?.id).toMatch(/^pending-session-/u);
    expect(selectedObserver.deselected).toHaveBeenCalledOnce();
    controller.dispose();
    expect(selectedObserver.deselected).toHaveBeenCalledTimes(2);
  });

  it("reports an explicit discard of the selected pending session", async () => {
    const selectedObserver = observer();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [] };
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: { ...defaultApi, startSession: () => new Promise(() => undefined) }, socket: new FakeSocket(), selectedSessionObserver: selectedObserver,
    });
    void controller.startSession();
    const id = state.selectedSession?.id;
    await controller.deleteCachedNewSession();
    expect(selectedObserver.discarded).toHaveBeenCalledWith({ machineId: "local", sessionId: id });
  });

  it("forwards the socket incarnation at construction before the first open", async () => {
    const selectedObserver = observer();
    const socket = new EmitSocket();
    const page = deferred<Awaited<ReturnType<typeof defaultApi.messages>>>();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: { ...defaultApi, messages: () => page.promise, status: () => Promise.resolve(status(oldSession.id)), streamSnapshot: () => Promise.resolve({ seq: 0, partial: null }) },
      socket, selectedSessionObserver: selectedObserver,
    });
    const selecting = controller.selectSession(oldSession, { updateUrl: false });
    expect(selectedObserver.sessionLinksIncarnation).toHaveBeenCalledExactlyOnceWith({ machineId: "local", sessionId: oldSession.id, socketIncarnation: 1 });
    socket.open();
    expect(selectedObserver.sessionLinksIncarnation).toHaveBeenCalledTimes(1);
    page.resolve({ messages: [], start: 0, total: 0 });
    await selecting;
    controller.dispose();
  });

  it("forwards completed events before the transcript watermark and keeps subscription separate", async () => {
    const selectedObserver = observer();
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: vi.fn(() => Promise.resolve({ messages: [], start: 0, total: 0 })),
      status: () => Promise.resolve(status(oldSession.id)),
      streamSnapshot: () => Promise.resolve({ seq: 10, partial: null }),
      thinkingLevels: () => Promise.resolve({ levels: [] }),
    };
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api, socket, selectedSessionObserver: selectedObserver,
    });
    await controller.selectSession(oldSession, { updateUrl: false });
    socket.open();
    expect(selectedObserver.sessionLinksIncarnation).toHaveBeenCalledWith({ machineId: "local", sessionId: oldSession.id, socketIncarnation: 1 });
    expect(selectedObserver.selected).toHaveBeenCalledWith({ machineId: "local", sessionId: oldSession.id, cwd: oldSession.cwd, selectionSeq: 1 });
    socket.emit({ type: "session.subscribed" });
    const covered = { type: "message.end", message: { role: "assistant", content: "[a](/tmp/a)" }, seq: 10 } as const;
    socket.emit(covered);
    socket.emit({ type: "assistant.delta", text: "ignored", seq: 11 });
    socket.emit({ type: "assistant.thinking.delta", text: "ignored", seq: 12 });
    socket.emit({ type: "tool.start", toolName: "read", toolCallId: "1", summary: "read", seq: 13 });
    socket.emit({ type: "tool.update", toolName: "read", toolCallId: "1", text: "ignored", seq: 14 });
    socket.emit({ type: "status.update", status: status(oldSession.id), seq: 15 });
    socket.emit({ type: "activity.update", activity: { sessionId: oldSession.id, phase: "idle", label: "idle", at: "now" }, seq: 16 });
    expect(selectedObserver.subscribed).toHaveBeenCalledOnce();
    expect(selectedObserver.liveEvent).toHaveBeenCalledOnce();
    expect(selectedObserver.liveEvent).toHaveBeenCalledWith({ machineId: "local", sessionId: oldSession.id }, covered, { socketIncarnation: 1, seq: 10 });
    const completions = [
      { type: "message.end", message: { role: "assistant", content: "[new](/tmp/new.txt)" }, seq: 11 },
      { type: "tool.end", toolName: "read", toolCallId: "tool-1", text: "[graph](/tmp/graph.txt)", isError: false, seq: 12 },
      { type: "message.end", message: { role: "toolResult", toolCallId: "tool-1", toolName: "read", content: [{ type: "text", text: "[graph](/tmp/graph.txt)" }] }, seq: 13 },
      { type: "shell.start", command: "printf ''", excludeFromContext: false, seq: 14 },
      { type: "shell.end", output: "", exitCode: 0, cancelled: false, truncated: false, seq: 15 },
    ] as const;
    for (const event of completions) socket.emit(event);
    expect(selectedObserver.liveEvent).toHaveBeenCalledTimes(6);
    for (const event of completions) {
      expect(selectedObserver.liveEvent).toHaveBeenCalledWith({ machineId: "local", sessionId: oldSession.id }, event, { socketIncarnation: 1, seq: event.seq });
    }
    socket.reconnect();
    expect(selectedObserver.reconnected).toHaveBeenCalledWith({ machineId: "local", sessionId: oldSession.id, socketIncarnation: 2 });
    controller.dispose();
  });

  it("reports a successful join overflow without forwarding dropped completions", async () => {
    const selectedObserver = observer();
    const socket = new EmitSocket();
    const page = deferred<Awaited<ReturnType<typeof defaultApi.messages>>>();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: { ...defaultApi, messages: () => page.promise, status: () => Promise.resolve(status(oldSession.id)), streamSnapshot: () => Promise.resolve({ seq: 0, partial: null }), thinkingLevels: () => Promise.resolve({ levels: [] }) },
      socket, selectedSessionObserver: selectedObserver, maxJoinBufferedEvents: 1,
    });
    const selecting = controller.selectSession(oldSession, { updateUrl: false });
    socket.emit({ type: "message.end", message: { role: "assistant", content: "one" }, seq: 1 });
    socket.emit({ type: "message.end", message: { role: "assistant", content: "two" }, seq: 2 });
    page.resolve({ messages: [], start: 0, total: 0 });
    await selecting;
    expect(selectedObserver.joinOverflow).toHaveBeenCalledOnce();
    expect(selectedObserver.liveEvent).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reports an overflow when the initial join fails", async () => {
    const selectedObserver = observer();
    const socket = new EmitSocket();
    let rejectMessages: ((reason: Error) => void) | undefined;
    const messages = new Promise<Awaited<ReturnType<typeof defaultApi.messages>>>((_resolve, reject) => { rejectMessages = reject; });
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: { ...defaultApi, messages: () => messages, status: () => Promise.resolve(status(oldSession.id)), streamSnapshot: () => Promise.resolve({ seq: 0, partial: null }) },
      socket, selectedSessionObserver: selectedObserver, maxJoinBufferedEvents: 1,
    });
    const selecting = controller.selectSession(oldSession, { updateUrl: false });
    socket.emit({ type: "message.end", message: { role: "assistant", content: "one" }, seq: 1 });
    socket.emit({ type: "message.end", message: { role: "assistant", content: "two" }, seq: 2 });
    rejectMessages?.(new Error("join failed"));
    await selecting;
    expect(selectedObserver.joinOverflow).toHaveBeenCalledWith({ machineId: "local", sessionId: oldSession.id });
    controller.dispose();
  });
});

class RetryWebSocket {
  static readonly CONNECTING = 0;
  static readonly instances: RetryWebSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: MessageEvent["data"] }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {
    RetryWebSocket.instances.push(this);
  }

  close(): void {
    this.readyState = 3;
  }
}

describe("real selected-session socket incarnation admission", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    RetryWebSocket.instances.length = 0;
    vi.stubGlobal("WebSocket", RetryWebSocket);
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/" });
    vi.stubGlobal("window", { setTimeout, clearTimeout });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function socketAt(index: number): RetryWebSocket {
    const socket = RetryWebSocket.instances[index];
    if (socket === undefined) throw new Error(`Missing socket ${String(index)}`);
    return socket;
  }

  function sessionController(selectedSessionObserver: SelectedSessionObserver, messages = defaultApi.messages): SessionController {
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    return new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: {
        ...defaultApi,
        messages,
        status: () => Promise.resolve(status(oldSession.id)),
        streamSnapshot: () => Promise.resolve({ seq: 0, partial: null }),
        thinkingLevels: () => Promise.resolve({ levels: [] }),
      },
      socket: new SessionSocket(),
      selectedSessionObserver,
    });
  }

  it("forwards initial and failed-open retry incarnations before join reads and successful reconnects", async () => {
    const order: string[] = [];
    const observer: SelectedSessionObserver = {
      selected: () => { order.push("selected"); },
      sessionLinksIncarnation: ({ socketIncarnation }) => { order.push(`incarnation-${String(socketIncarnation)}`); },
      reconnected: ({ socketIncarnation }) => { order.push(`reconnected-${String(socketIncarnation)}`); },
      deselected: vi.fn(), branchReplaced: vi.fn(), liveEvent: vi.fn(), subscribed: vi.fn(), joinOverflow: vi.fn(), discarded: vi.fn(),
    };
    const controller = sessionController(observer, () => {
      order.push("join-read");
      return Promise.resolve({ messages: [], start: 0, total: 0 });
    });
    try {
      await controller.selectSession(oldSession, { updateUrl: false });
      expect(order).toEqual(["selected", "incarnation-1", "join-read"]);
      socketAt(0).onclose?.();
      await vi.advanceTimersByTimeAsync(500);
      expect(order.at(-1)).toBe("incarnation-2");
      socketAt(1).onclose?.();
      await vi.advanceTimersByTimeAsync(800);
      expect(order.at(-1)).toBe("incarnation-3");
      socketAt(2).onopen?.();
      expect(order.filter((entry) => entry.startsWith("incarnation"))).toEqual(["incarnation-1", "incarnation-2", "incarnation-3"]);
      socketAt(2).onclose?.();
      await vi.advanceTimersByTimeAsync(500);
      expect(order.at(-1)).toBe("incarnation-4");
      socketAt(3).onopen?.();
      expect(order.indexOf("incarnation-4")).toBeLessThan(order.indexOf("reconnected-4"));
      expect(order.filter((entry) => entry.startsWith("reconnected"))).toEqual(["reconnected-3", "reconnected-4"]);
    } finally {
      controller.dispose();
    }
  });

  it("retires a prior artifact read as soon as a retry socket is constructed", async () => {
    const artifact = deferred<Awaited<ReturnType<SessionLinksControllerDependencies["artifactRead"]>>>();
    let artifactSignal: AbortSignal | undefined;
    const dependencies = createDependencies((resolve) => { resolve({
      ...authoritative,
      sessionId: oldSession.id,
      links: authoritative.links.map((link) => ({ ...link, sessionId: oldSession.id })),
    }); });
    dependencies.artifactRead = (link, _bypass, signal) => {
      void link;
      artifactSignal = signal;
      return artifact.promise;
    };
    const links = new SessionLinksController(dependencies);
    const controller = sessionController(links);
    try {
      await controller.selectSession(oldSession, { updateUrl: false });
      socketAt(0).onopen?.();
      await flush();
      const link = links.snapshot().links[0];
      if (link === undefined) throw new Error("Missing selected link");
      const read = links.read(link);
      socketAt(0).onclose?.();
      await vi.advanceTimersByTimeAsync(500);
      expect(artifactSignal?.aborted).toBe(true);
      artifact.resolve({ ok: true, link, text: "old stream", size: 10, sha256: "a".repeat(64), fetchedAt: "2026-11-22T00:00:00Z" });
      await expect(read).resolves.toMatchObject({ ok: false, error: { code: "stale" } });
    } finally {
      controller.dispose();
    }
  });

  it.each(["first successful open", "successful reconnect"] as const)("resets the baseline on %s after a pre-open read", async (openKind) => {
    let readRevision = 100;
    let restarted = false;
    const dependencies = createDependencies((resolve) => { resolve({
      ...authoritative,
      sessionId: oldSession.id,
      readRevision,
      links: restarted ? [] : authoritative.links.map((link) => ({ ...link, sessionId: oldSession.id })),
    }); });
    const links = new SessionLinksController(dependencies);
    const controller = sessionController(links);
    try {
      await controller.selectSession(oldSession, { updateUrl: false });
      if (openKind === "successful reconnect") socketAt(0).onopen?.();
      socketAt(0).onclose?.();
      await vi.advanceTimersByTimeAsync(500);
      await flush();
      expect(links.snapshot().links).toHaveLength(1);
      readRevision = 1;
      restarted = true;
      socketAt(1).onopen?.();
      await flush();
      expect(links.snapshot().links).toEqual([]);
      const afterRestart = links.snapshot();
      await links.refresh();
      expect(links.snapshot()).toBe(afterRestart);
    } finally {
      controller.dispose();
    }
  });

  it("keeps archived selections on incarnation zero and refuses a reset read revision", async () => {
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, sessionId: oldSession.id, readRevision: 100 }); });
    const links = new SessionLinksController(dependencies);
    const controller = sessionController(links);
    try {
      await controller.selectSession({ ...oldSession, archived: true }, { updateUrl: false });
      await flush();
      const revisions: unknown = Reflect.get(links, "readRevisions");
      expect(revisions instanceof Map ? [...revisions.keys()] : []).toEqual([`local\u0000${oldSession.id}\u00001\u00000`]);
      const established = links.snapshot();
      expect(RetryWebSocket.instances).toHaveLength(0);
      dependencies.links = () => Promise.resolve({ ...authoritative, sessionId: oldSession.id, readRevision: 1, links: [] });
      await links.refresh();
      expect(links.snapshot()).toBe(established);
    } finally {
      controller.dispose();
    }
  });
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve; });
  if (resolve === undefined) throw new Error("Expected deferred resolver");
  return { promise, resolve };
}

function resolveDeferred<T>(deferredValue: { resolve: (value: T) => void }, value: T): void {
  deferredValue.resolve(value);
}

function createDependencies(onRead: (resolve: (response: SessionLinksResponse) => void) => void): SessionLinksControllerDependencies {
  return {
    links: vi.fn(() => new Promise<SessionLinksResponse>((resolve) => { onRead(resolve); })),
    artifactProbe: vi.fn(),
    artifactRead: vi.fn(),
    urlProbe: vi.fn(),
    urlRead: vi.fn(),
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("session links regression coverage", () => {
  const target = { machineId: "local", sessionId: "session-1" };
  const select = { ...target, cwd: "/repo", selectionSeq: 1 };
  const graphLink = authoritative.links[0];
  if (graphLink === undefined) throw new Error("missing graph fixture");

  it("rejects links retained across deselection and a different machine", async () => {
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const artifactRead = vi.fn<SessionLinksControllerDependencies["artifactRead"]>((link) => Promise.resolve({ ok: false, link, error: { code: "not-found", message: "missing" } }));
    dependencies.artifactRead = artifactRead;
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const old = controller.snapshot().links[0];
    if (old === undefined) throw new Error("missing link");
    controller.deselected();
    controller.selected({ ...select, machineId: "remote", selectionSeq: 2 });
    await flush();
    expect(await controller.read(old)).toMatchObject({ ok: false, error: { code: "stale" } });
    expect(artifactRead).not.toHaveBeenCalled();
  });

  it("rejects a retained link after reselecting the same session on the same machine", async () => {
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const old = controller.snapshot().links[0];
    if (old === undefined) throw new Error("missing link");
    controller.deselected();
    controller.selected({ ...select, selectionSeq: 2 });
    await flush();
    expect(await controller.probe(old)).toMatchObject({ ok: false, error: { code: "stale" } });
  });

  it("settles an abort-aware feature adapter as stale after stream retirement", async () => {
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    dependencies.artifactProbe = vi.fn<SessionLinksControllerDependencies["artifactProbe"]>((_link, _bytes, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => { reject(new DOMException("Aborted", "AbortError")); }, { once: true });
    }));
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const link = controller.snapshot().links[0];
    if (link === undefined) throw new Error("missing link");
    const result = controller.probe(link);
    controller.joinOverflow(target);
    await expect(result).resolves.toMatchObject({ ok: false, error: { code: "stale" } });
  });

  it.each(["incarnation", "reconnect", "reconnect-same", "overflow", "discard"] as const)("retires in-flight artifact reads on %s", async (boundary) => {
    const pending = deferred<Awaited<ReturnType<SessionLinksControllerDependencies["artifactRead"]>>>();
    let signal: AbortSignal | undefined;
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    dependencies.artifactRead = vi.fn<SessionLinksControllerDependencies["artifactRead"]>((_link, _bypass, currentSignal) => { signal = currentSignal; return pending.promise; });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    controller.sessionLinksIncarnation({ ...target, socketIncarnation: 1 });
    await flush();
    const link = controller.snapshot().links[0];
    if (link === undefined) throw new Error("missing link");
    const result = controller.read(link);
    if (boundary === "incarnation") controller.sessionLinksIncarnation({ ...target, socketIncarnation: 2 });
    if (boundary === "reconnect") controller.reconnected({ ...target, socketIncarnation: 2 });
    if (boundary === "reconnect-same") controller.reconnected({ ...target, socketIncarnation: 1 });
    if (boundary === "overflow") controller.joinOverflow(target);
    if (boundary === "discard") controller.discarded(target);
    expect(signal?.aborted).toBe(true);
    pending.resolve({ ok: false, link, error: { code: "not-found", message: "old result" } });
    expect(await result).toMatchObject({ ok: false, error: { code: "stale" } });
  });

  it("does not admit an older daemon read into the first socket incarnation", async () => {
    const old = deferred<SessionLinksResponse>();
    const fresh = deferred<SessionLinksResponse>();
    const dependencies = createDependencies(() => undefined);
    const links = vi.fn<SessionLinksControllerDependencies["links"]>().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    dependencies.links = links;
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    controller.sessionLinksIncarnation({ ...target, socketIncarnation: 1 });
    old.resolve({ ...authoritative, readRevision: 100 });
    fresh.resolve({ ...authoritative, readRevision: 1 });
    await flush();
    expect(links).toHaveBeenCalledTimes(2);
    expect(controller.snapshot()).toMatchObject({ status: "ready", links: [{ target: "/tmp/graph.txt" }] });
  });

  it.each([100, 1])("refuses subscription revision %i within an established incarnation", async (revision) => {
    const first = deferred<SessionLinksResponse>();
    const preOpen = deferred<SessionLinksResponse>();
    const subscribed = deferred<SessionLinksResponse>();
    const dependencies = createDependencies(() => undefined);
    dependencies.links = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(preOpen.promise).mockReturnValueOnce(subscribed.promise);
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    controller.sessionLinksIncarnation({ ...target, socketIncarnation: 1 });
    preOpen.resolve({ ...authoritative, readRevision: 100, links: [] });
    await flush();
    const established = controller.snapshot();
    controller.subscribed(target);
    subscribed.resolve({ ...authoritative, readRevision: revision });
    first.resolve({ ...authoritative, readRevision: 101, links: [] });
    await flush();
    expect(controller.snapshot()).toBe(established);
  });

  it.each(["loading", "ready"] as const)("reports row eviction during %s", async (phase) => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies(() => undefined);
    dependencies.links = vi.fn(() => pending.promise);
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    if (phase === "ready") {
      pending.resolve({ ...authoritative, links: [] });
      await flush();
    }
    const text = Array.from({ length: 401 }, (_, index) => `/tmp/live-${String(index)}.txt`).join(" ");
    controller.liveEvent(target, {
      type: "message.end", message: { role: "assistant", content: text }, seq: 11,
    }, { socketIncarnation: 1, seq: 11 });
    if (phase === "loading") {
      pending.resolve({ ...authoritative, links: [] });
      await flush();
    }
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", truncated: true, incompleteReason: "scan-budget" });
    expect(controller.snapshot().links).toHaveLength(400);
    expect(controller.snapshot().links.some((link) => link.target === "/tmp/live-0.txt")).toBe(false);
  });

  it.each([1, 0])("settles refresh after refusing revision %i", async (revision) => {
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    dependencies.links = vi.fn(() => Promise.resolve({ ...authoritative, readRevision: revision, links: [] }));
    await controller.refresh();
    expect(controller.snapshot()).toMatchObject({ status: "ready", links: [{ target: "/tmp/graph.txt" }] });
  });

  it("keeps a live citation valid when the daemon supplies its SHA-256 id", async () => {
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const artifactRead = vi.fn<SessionLinksControllerDependencies["artifactRead"]>((link) => Promise.resolve({ ok: false, link, error: { code: "not-found", message: "missing" } }));
    dependencies.artifactRead = artifactRead;
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const event = { type: "message.end", message: { role: "assistant", content: "[graph](/tmp/graph.txt)" }, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    const link = controller.snapshot().links[0];
    if (link === undefined) throw new Error("missing live link");
    const daemonId = createHash("sha256").update("file\u0000/tmp/graph.txt").digest("hex");
    dependencies.links = vi.fn(() => Promise.resolve({ ...authoritative, seq: 11, readRevision: 2, links: [{ ...graphLink, id: daemonId }] }));
    await controller.refresh();
    expect(await controller.read(link)).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(artifactRead).toHaveBeenCalledOnce();
  });

  it("flattens live assistant parts into completion-local match ordinals", async () => {
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const event = { type: "message.end", message: { role: "assistant", content: [
      { type: "text", text: "prefix [a](/tmp/a) and [b](/tmp/b)" },
      { type: "text", text: "next [c](/tmp/c)" },
    ] }, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    expect(controller.snapshot().links.map((link) => link.lastOrdinal)).toEqual([
      { message: 4, part: 0, match: 0 },
      { message: 4, part: 0, match: 1 },
      { message: 4, part: 0, match: 2 },
    ]);
  });

  it("rebases multi-part completions and verification after a delayed authoritative read", async () => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies(() => undefined);
    dependencies.links = vi.fn(() => pending.promise);
    const controller = new SessionLinksController(dependencies);
    const digest = "d".repeat(64);
    const fingerprint = "f".repeat(64);
    const verifiedPath = `/tmp/report-${fingerprint}-${digest}.txt`;
    controller.selected(select);
    controller.liveEvent(target, {
      type: "message.end",
      message: { role: "assistant", content: [
        { type: "text", text: "[a](/tmp/a.txt) [b](/tmp/b.txt)" },
        { type: "text", text: `[verified](${verifiedPath})\nFingerprint: sha256:${fingerprint}` },
      ] },
      seq: 11,
    }, { socketIncarnation: 1, seq: 11 });
    controller.liveEvent(target, {
      type: "message.end", message: { role: "assistant", content: "[next](/tmp/next.txt)" }, seq: 12,
    }, { socketIncarnation: 1, seq: 12 });

    pending.resolve({ ...authoritative, links: [] });
    await flush();
    const expectedOrdinals = [
      { message: 4, part: 0, match: 0 },
      { message: 4, part: 0, match: 1 },
      { message: 4, part: 0, match: 2 },
      { message: 5, part: 0, match: 0 },
    ];
    expect(controller.snapshot().links.map((link) => link.lastOrdinal)).toEqual(expectedOrdinals);
    expect(controller.snapshot().links.find((link) => link.target === verifiedPath)?.verification).toEqual({
      digest, fingerprint, ordinal: { message: 4, part: 0, match: 2 },
    });
    dependencies.links = vi.fn(() => Promise.resolve({ ...authoritative, readRevision: 2, links: [] }));
    await controller.refresh();
    expect(controller.snapshot().links.map((link) => link.firstOrdinal)).toEqual(expectedOrdinals);
    expect(controller.snapshot().links.map((link) => link.occurrences)).toEqual([1, 1, 1, 1]);
  });

  it("projects and rebases assistant fingerprint evidence", async () => {
    const fingerprint = "f".repeat(64);
    const digest = "d".repeat(64);
    const path = `/abs/state/reports/progress-12-main-${fingerprint}-${digest}.txt`;
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const event = { type: "message.end", message: { role: "assistant", content: `[Progress graph](<${path}>)\nFingerprint: sha256:${fingerprint}\nRender: #12 | boundary: ready | mode: full` }, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    expect(controller.snapshot().links.find((link) => link.target === path)?.verification).toEqual({
      digest, fingerprint, ordinal: { message: 4, part: 0, match: 0 },
    });
  });

  it("joins assistant visible parts before extracting live fingerprint evidence", async () => {
    const fingerprint = "f".repeat(64);
    const digest = "d".repeat(64);
    const path = `/tmp/report-${fingerprint}-${digest}.txt`;
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();

    controller.liveEvent(target, {
      type: "message.end",
      message: { role: "assistant", content: [
        { type: "text", text: `[graph](${path})` },
        { type: "text", text: `Fingerprint: sha256:${fingerprint}` },
      ] },
      seq: 11,
    }, { socketIncarnation: 1, seq: 11 });

    expect(controller.snapshot().links[0]?.verification).toEqual({
      digest,
      fingerprint,
      ordinal: { message: 4, part: 0, match: 0 },
    });
  });

  it("discovers tool output only from tool.end", async () => {
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const toolResult = { type: "message.end", message: { role: "toolResult", toolCallId: "tool-1", toolName: "read", content: [{ type: "text", text: "[graph](/tmp/graph.txt)" }], details: { diff: "must not be projected" } }, seq: 11 } as const;
    controller.liveEvent(target, toolResult, { socketIncarnation: 1, seq: toolResult.seq });
    expect(controller.snapshot().links).toHaveLength(0);
    const toolEnd = { type: "tool.end", toolName: "read", toolCallId: "tool-1", text: "[graph](/tmp/graph.txt)", isError: false, seq: 12 } as const;
    controller.liveEvent(target, toolEnd, { socketIncarnation: 1, seq: toolEnd.seq });
    expect(controller.snapshot().links).toHaveLength(1);
  });

  it("matches restored bash discovery and canonicalizes local file URLs once", async () => {
    const bashExecution = {
      role: "bashExecution", command: "cat /tmp/full-output.log", excludeFromContext: false,
      output: "", exitCode: 0, cancelled: false, truncated: false, fullOutputPath: "/tmp/full-output.log",
    };
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    controller.liveEvent(target, { type: "shell.start", command: bashExecution.command, excludeFromContext: false, seq: 11 }, { socketIncarnation: 1, seq: 11 });
    controller.liveEvent(target, { type: "shell.end", output: "", exitCode: 0, cancelled: false, truncated: false, fullOutputPath: bashExecution.fullOutputPath, seq: 12 }, { socketIncarnation: 1, seq: 12 });
    const restored = projectVisibleParts(bashExecution).flatMap((part) => extractSessionLinks(part.text)).map((match) => canonicalSessionLinkTarget(match.target)?.identity);
    const bashLink = controller.snapshot().links.find((link) => link.target === "/tmp/full-output.log");
    expect(restored.filter((identity) => identity === "file\u0000/tmp/full-output.log")).toHaveLength(bashLink?.occurrences ?? 0);
    const content = "[build](/tmp/non-pm-graph) [latest](/tmp/latest-graph) [local](file://localhost/tmp/a.txt) [space](file:///tmp/a%2520b.txt) [external](/outside/denied.txt)";
    controller.liveEvent(target, { type: "message.end", message: { role: "assistant", content }, seq: 13 }, { socketIncarnation: 1, seq: 13 });
    expect(controller.snapshot().links.map((link) => link.target)).toEqual(expect.arrayContaining([
      "/tmp/non-pm-graph", "/tmp/latest-graph", "file://localhost/tmp/a.txt", "file:///tmp/a%20b.txt", "/outside/denied.txt",
    ]));
    const denied = controller.snapshot().links.find((link) => link.target === "/outside/denied.txt");
    if (denied === undefined) throw new Error("missing denied fixture");
    dependencies.artifactRead = vi.fn<SessionLinksControllerDependencies["artifactRead"]>((link) => Promise.resolve({ ok: false, link, error: { code: "denied", message: "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access." } }));
    expect(await controller.read(denied)).toMatchObject({ ok: false, error: { code: "denied" } });
  });

  it("keeps the later ordinal when merging authoritative and live rows in either order", async () => {
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    controller.liveEvent(target, { type: "message.end", message: { role: "assistant", content: "[graph](/tmp/graph.txt)" }, seq: 11 }, { socketIncarnation: 1, seq: 11 });
    const later = controller.snapshot().links.find((link) => link.target === "/tmp/graph.txt");
    expect(later).toMatchObject({ firstOrdinal: { message: 3 }, lastOrdinal: { message: 4 }, occurrences: 2 });

    const olderLiveBase = { ...authoritative, links: [{ ...graphLink, firstOrdinal: { message: 20, part: 0, match: 0 }, lastOrdinal: { message: 20, part: 0, match: 0 } }] };
    const secondDependencies = createDependencies((resolve) => { resolve(olderLiveBase); });
    const second = new SessionLinksController(secondDependencies);
    second.selected(select);
    await flush();
    second.liveEvent(target, { type: "message.end", message: { role: "assistant", content: "[graph](/tmp/graph.txt)" }, seq: 11 }, { socketIncarnation: 1, seq: 11 });
    expect(second.snapshot().links.find((link) => link.target === "/tmp/graph.txt")).toMatchObject({ firstOrdinal: { message: 4 }, lastOrdinal: { message: 20 }, occurrences: 2 });
  });

  it("retains the strongest verification evidence across merge order", async () => {
    const fingerprint = "f".repeat(64);
    const digest = "d".repeat(64);
    const path = `/abs/state/reports/progress-12-main-${fingerprint}-${digest}.txt`;

    for (const [initialMessage, expectedMessage] of [[5, 5], [3, 4]] as const) {
      const initial = {
        ...graphLink,
        target: path,
        id: `file\u0000${path}`,
        occurrences: 1,
        firstOrdinal: { message: initialMessage, part: 0, match: 0 },
        lastOrdinal: { message: initialMessage, part: 0, match: 0 },
        verification: { digest, fingerprint, ordinal: { message: initialMessage, part: 0, match: 0 } },
      };
      const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [initial] }); });
      const controller = new SessionLinksController(dependencies);
      controller.selected(select);
      await flush();
      controller.liveEvent(target, { type: "message.end", message: { role: "assistant", content: `[graph](${path})\nFingerprint: sha256:${fingerprint}` }, seq: 11 }, { socketIncarnation: 1, seq: 11 });

      const merged = controller.snapshot().links.find((candidate) => candidate.target === path);
      expect(merged).toMatchObject({
        occurrences: 2,
        firstOrdinal: { message: Math.min(initialMessage, 4), part: 0, match: 0 },
        lastOrdinal: { message: Math.max(initialMessage, 4), part: 0, match: 0 },
        verification: { digest, fingerprint, ordinal: { message: expectedMessage, part: 0, match: 0 } },
      });
    }
  });

  it("publishes verification-ordinal changes between otherwise identical merged aggregates and verifies their bytes", async () => {
    const text = "Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4";
    const digest = createHash("sha256").update(text).digest("hex");
    const path = `/tmp/graph-${digest}.txt`;
    const earlier = {
      ...graphLink,
      id: `file\u0000${path}`,
      target: path,
      occurrences: 2,
      firstOrdinal: { message: 1, part: 0, match: 0 },
      lastOrdinal: { message: 6, part: 0, match: 0 },
      verification: { digest, ordinal: { message: 1, part: 0, match: 0 } },
    };
    const later = { ...earlier, verification: { digest, ordinal: { message: 5, part: 0, match: 0 } } };
    expect(later).toEqual({ ...earlier, verification: { ...earlier.verification, ordinal: later.verification.ordinal } });
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [earlier] }); });
    dependencies.artifactProbe = vi.fn<SessionLinksControllerDependencies["artifactProbe"]>((link) => Promise.resolve({ ok: true, link, text, bytes: Buffer.byteLength(text), truncated: true }));
    const read = vi.fn<SessionLinksControllerDependencies["artifactRead"]>((link) => Promise.resolve({ ok: true, link, text, size: Buffer.byteLength(text), sha256: digest, fetchedAt: "2026-11-22T00:00:00.000Z" }));
    dependencies.artifactRead = read;
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    // Replay the same live evidence against both authoritative aggregates without changing their totals or bounds.
    controller.liveEvent(target, { type: "message.end", message: { role: "assistant", content: `[graph](${path})` }, seq: 11 }, { socketIncarnation: 1, seq: 11 });
    const before = controller.snapshot().links[0];
    if (before === undefined) throw new Error("Expected the earlier merged aggregate");
    expect(before).toMatchObject({ occurrences: 3, firstOrdinal: { message: 1 }, lastOrdinal: { message: 6 }, verification: { digest, ordinal: { message: 4, part: 0, match: 0 } } });

    dependencies.links = vi.fn(() => Promise.resolve({ ...authoritative, readRevision: 2, links: [later] }));
    await controller.refresh();
    const after = controller.snapshot().links[0];
    if (after === undefined) throw new Error("Expected the later merged aggregate");
    expect(after).toEqual({ ...before, verification: later.verification });
    expect(after.verification?.ordinal).toEqual({ message: 5, part: 0, match: 0 });

    const resolved = await resolveLatestGraph(controller.snapshot(), controller.probe.bind(controller), controller.read.bind(controller));
    expect(read).toHaveBeenLastCalledWith(after, false, expect.any(AbortSignal));
    expect(resolved).toMatchObject({ status: "ready", link: after, verified: true, artifact: { sha256: digest } });

    const mismatched = { ...later, verification: { ...later.verification, digest: "b".repeat(64) } };
    dependencies.links = vi.fn(() => Promise.resolve({ ...authoritative, readRevision: 3, links: [mismatched] }));
    await controller.refresh();
    const wrongBytes = await resolveLatestGraph(controller.snapshot(), controller.probe.bind(controller), controller.read.bind(controller));
    expect(wrongBytes).toMatchObject({ status: "ready", verified: false, link: { verification: mismatched.verification }, artifact: { sha256: digest } });
    controller.deselected();
  });

  it("uses the newest verification evidence when an assistant repeats a citation", async () => {
    const fingerprint = "f".repeat(64);
    const digest = "d".repeat(64);
    const path = `/abs/state/reports/progress-12-main-${fingerprint}-${digest}.txt`;
    const prior = { ...graphLink, id: "real-id", target: path, verification: { digest, fingerprint: "a".repeat(64), ordinal: graphLink.lastOrdinal } };
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [prior] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const content = `[graph](${path})\nFingerprint: sha256:${fingerprint}`;
    controller.liveEvent(target, { type: "message.end", message: { role: "assistant", content }, seq: 11 }, { socketIncarnation: 1, seq: 11 });
    expect(controller.snapshot().links[0]?.verification).toMatchObject({ digest, fingerprint, ordinal: { message: 4, part: 0, match: 0 } });
    const newest = { ...prior, verification: { digest, fingerprint: "b".repeat(64), ordinal: { message: 4, part: 0, match: 0 } } };
    dependencies.links = vi.fn(() => Promise.resolve({ ...authoritative, seq: 11, readRevision: 2, links: [newest] }));
    await controller.refresh();
    expect(controller.snapshot().links[0]?.verification?.fingerprint).toBe("b".repeat(64));
  });

  it("rescans an unmatched shell completion", async () => {
    const rescan = deferred<SessionLinksResponse>();
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const links = vi.fn(() => rescan.promise);
    dependencies.links = links;
    const event = { type: "shell.end", output: "[graph](/tmp/graph.txt)", exitCode: 0, cancelled: false, truncated: false, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    expect(links).toHaveBeenCalledOnce();
    rescan.resolve({ ...authoritative, seq: 11, readRevision: 2 });
    await flush();
    expect(controller.snapshot().links[0]?.target).toBe("/tmp/graph.txt");
  });

  it("starts exactly one subscription refresh while preserving the current snapshot", async () => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const previous = controller.snapshot();
    const links = vi.fn(() => pending.promise);
    dependencies.links = links;
    controller.subscribed(target);
    expect(links).toHaveBeenCalledOnce();
    expect(controller.snapshot()).toBe(previous);
    pending.resolve({ ...authoritative, readRevision: 2 });
    await flush();
    expect(controller.snapshot().status).toBe("ready");
  });

  it("keeps revision bookkeeping bounded across repeated socket incarnations", async () => {
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    for (let incarnation = 1; incarnation <= 100; incarnation += 1) {
      controller.sessionLinksIncarnation({ ...target, socketIncarnation: incarnation });
      await flush();
    }
    const revisions: unknown = Reflect.get(controller, "readRevisions");
    expect(revisions instanceof Map ? revisions.size : 1).toBeLessThanOrEqual(1);
  });

  it("retires bounded bookkeeping across repeated journal overflows", async () => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const reads = vi.fn(() => pending.promise);
    dependencies.links = reads;
    for (let index = 0; index < 4_002; index += 1) {
      const seq = 11 + index;
      controller.liveEvent(target, { type: "message.end", message: { role: "assistant", content: "text" }, seq }, { socketIncarnation: 1, seq });
    }
    expect(reads).toHaveBeenCalledTimes(2);
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "journal-overflow" });
    const seen: unknown = Reflect.get(controller, "seenEventKeys");
    expect(seen instanceof Set && seen.size <= 2_000).toBe(true);
  });

  it("bounds shell chunk accumulation while a shell remains open", async () => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    dependencies.links = vi.fn(() => pending.promise);
    controller.liveEvent(target, { type: "shell.start", command: "cat huge", excludeFromContext: false, seq: 11 }, { socketIncarnation: 1, seq: 11 });
    for (let index = 0; index < 70; index += 1) {
      const seq = 12 + index;
      controller.liveEvent(target, { type: "shell.chunk", chunk: "x".repeat(65_536), seq }, { socketIncarnation: 1, seq });
    }
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "journal-overflow", truncated: true });
  });

  it("applies the UTF-8 projected message budget before discovering live links", async () => {
    const dependencies = createDependencies((resolve) => { resolve({ ...authoritative, links: [] }); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    const event = { type: "message.end", message: { role: "assistant", content: `${"é".repeat(131_072)}[late](/tmp/late)` }, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "scan-budget", truncated: true, links: [] });
  });

  it("preserves the live scan-budget status through an in-flight authoritative read", async () => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies(() => undefined);
    dependencies.links = vi.fn(() => pending.promise);
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    const event = { type: "message.end", message: { role: "assistant", content: `${"x".repeat(256 * 1024)} [late](/tmp/late)` }, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    pending.resolve({ ...authoritative, links: [] });
    await flush();
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "scan-budget", truncated: true, links: [] });
  });

  it("keeps journal-overflow visible when a later live completion is truncated", async () => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    dependencies.links = vi.fn(() => pending.promise);
    controller.joinOverflow(target);
    const event = { type: "message.end", message: { role: "assistant", content: "x".repeat(300_000) }, seq: 11 } as const;
    controller.liveEvent(target, event, { socketIncarnation: 1, seq: event.seq });
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "journal-overflow", truncated: true });
  });

  it.each(["joinOverflow", "discarded"] as const)("publishes incomplete while %s recovers", async (method) => {
    const pending = deferred<SessionLinksResponse>();
    const dependencies = createDependencies((resolve) => { resolve(authoritative); });
    const controller = new SessionLinksController(dependencies);
    controller.selected(select);
    await flush();
    dependencies.links = vi.fn(() => pending.promise);
    controller[method](target);
    expect(controller.snapshot()).toMatchObject({ status: "incomplete", incompleteReason: "journal-overflow", truncated: true });
  });

  it.each(["probe", "read"] as const)("propagates caller cancellation for URL %s", async (kind) => {
    const link = { ...graphLink, target: "https://example.test/a", kind: "url" as const, branchEpoch: 1 };
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted === true) reject(new DOMException("Aborted", "AbortError"));
        else signal?.addEventListener("abort", () => { reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      });
    }));
    const caller = new AbortController();
    caller.abort();
    const result = kind === "probe" ? probeSessionLinkUrl(link, 100, { signal: caller.signal }) : readSessionLinkUrl(link, false, caller.signal);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    vi.unstubAllGlobals();
  });

  it.each(["probe", "read"] as const)("propagates URL cancellation while reading a body for %s", async (kind) => {
    const link = { ...graphLink, target: "https://example.test/a", kind: "url" as const, branchEpoch: 1 };
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          init?.signal?.addEventListener("abort", () => { stream.error(new DOMException("Aborted", "AbortError")); }, { once: true });
        },
      });
      return Promise.resolve(new Response(body, { headers: { "content-type": "text/plain" } }));
    }));
    const caller = new AbortController();
    const result = kind === "probe" ? probeSessionLinkUrl(link, 100, { signal: caller.signal }) : readSessionLinkUrl(link, false, caller.signal);
    await flush();
    caller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });

  it("maps URL header deadlines to network failures", async () => {
    vi.useFakeTimers();
    try {
      const link = { ...graphLink, target: "https://example.test/a", kind: "url" as const, branchEpoch: 1 };
      vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => { reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      })));
      const result = probeSessionLinkUrl(link, 100);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(result).resolves.toMatchObject({ ok: false, error: { code: "network" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps URL total body deadlines to network failures", async () => {
    vi.useFakeTimers();
    try {
      const link = { ...graphLink, target: "https://example.test/a", kind: "url" as const, branchEpoch: 1 };
      vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
          start(stream) {
            init?.signal?.addEventListener("abort", () => { stream.error(new DOMException("Aborted", "AbortError")); }, { once: true });
          },
        });
        return Promise.resolve(new Response(body, { headers: { "content-type": "text/plain" } }));
      }));
      const result = readSessionLinkUrl(link, false);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toMatchObject({ ok: false, error: { code: "network" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects unsupported redirects, media types, invalid UTF-8, and oversized URL bodies", async () => {
    const link = { ...graphLink, target: "https://example.test/a", kind: "url" as const, branchEpoch: 1 };
    const redirect = new Response("hello", { headers: { "content-type": "text/plain" } });
    Object.defineProperty(redirect, "url", { value: "file:///tmp/secret" });
    const fetchMock = vi.fn<(_url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(redirect)
      .mockResolvedValueOnce(new Response("image", { headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(new Response(Uint8Array.of(255), { headers: { "content-type": "text/plain" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers: { "content-type": "text/plain" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(probeSessionLinkUrl(link, 100)).resolves.toMatchObject({ ok: false, error: { code: "unsupported" } });
    await expect(readSessionLinkUrl(link, false)).resolves.toMatchObject({ ok: false, error: { code: "unsupported" } });
    await expect(readSessionLinkUrl(link, false)).resolves.toMatchObject({ ok: false, error: { code: "malformed" } });
    await expect(readSessionLinkUrl(link, false)).resolves.toMatchObject({ ok: false, error: { code: "too-large" } });
  });

  it.each([undefined, "application/octet-stream"])("reports non-2xx probe status with media type %s", async (mediaType) => {
    const link = { ...graphLink, target: "https://example.test/a", kind: "url" as const, branchEpoch: 1 };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 404, headers: mediaType === undefined ? {} : { "content-type": mediaType } }))));
    await expect(probeSessionLinkUrl(link, 100)).resolves.toMatchObject({ ok: false, error: { code: "status", status: 404 } });
    vi.unstubAllGlobals();
  });
});
