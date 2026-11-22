import { describe, expect, it, vi } from "vitest";
import type { SessionLinksResponse, SessionUiEvent } from "../../../shared/apiTypes";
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
