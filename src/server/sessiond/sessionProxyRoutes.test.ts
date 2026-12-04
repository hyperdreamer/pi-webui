import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import { EventEmitter } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelsConfigErrorResponse, ModelsConfigLimitsStatusResponse } from "../../shared/apiTypes.js";
import { proxySessionDaemonRequest, registerSessionProxyRoutes, type SessionProxyDaemon } from "./sessionProxyRoutes";

describe("machine-scoped session proxy routes", () => {
  let app: FastifyInstance;
  let daemon: FakeSessionDaemon;

  beforeEach(async () => {
    app = Fastify({ logger: false });
    await app.register(fastifyWebsocket);
    daemon = await FakeSessionDaemon.create();
    registerSessionProxyRoutes(app, daemon, "/api/machines/local");
  });

  afterEach(async () => {
    await app.close();
    await daemon.close();
  });

  it("strips the machine prefix before forwarding session requests", async () => {
    const response = await app.inject({ method: "GET", url: "/api/machines/local/sessions?cwd=/repo" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    expect(daemon.requests).toEqual([{ method: "GET", path: "/sessions?cwd=/repo", body: undefined }]);
  });

  it("strips the local machine prefix when forwarding active session skill resources", async () => {
    const cwd = "/repo with spaces";
    const responseBody = {
      sessionId: "session 1",
      runtimeGeneration: 3,
      runtimeStatus: "ready",
      ready: true,
      skills: [],
    };
    daemon.respondWith({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(responseBody),
    });

    const response = await app.inject({
      method: "GET",
      url: `/api/machines/local/sessions/session%201/skill-resources?cwd=${encodeURIComponent(cwd)}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(responseBody);
    expect(daemon.requests).toEqual([{
      method: "GET",
      path: `/sessions/session%201/skill-resources?cwd=${encodeURIComponent(cwd)}`,
      body: undefined,
    }]);
  });

  it("forwards session-default reads and writes without a session id", async () => {
    const read = await app.inject({
      method: "GET",
      url: "/api/machines/local/session-defaults?cwd=%2Frepo%20one&starterModelPolicyContract=2",
    });
    const update = await app.inject({
      method: "PUT",
      url: "/api/machines/local/session-defaults",
      payload: { cwd: "/repo", thinkingLevel: "high" },
    });
    const preferenceUpdate = await app.inject({
      method: "PUT",
      url: "/api/machines/local/session-defaults",
      payload: {
        cwd: "/repo",
        starterModelPolicyPreference: { mode: "tiered", tier: "advanced" },
      },
    });

    expect([read.statusCode, update.statusCode, preferenceUpdate.statusCode]).toEqual([200, 200, 200]);
    expect(daemon.requests[0]).toEqual({
      method: "GET",
      path: "/session-defaults?cwd=%2Frepo%20one&starterModelPolicyContract=2",
      body: undefined,
    });
    expect(daemon.requests.slice(1)).toEqual([
      { method: "PUT", path: "/session-defaults", body: { cwd: "/repo", thinkingLevel: "high" } },
      {
        method: "PUT",
        path: "/session-defaults",
        body: {
          cwd: "/repo",
          starterModelPolicyPreference: { mode: "tiered", tier: "advanced" },
        },
      },
    ]);
  });

  it("forwards utility-model reads and updates through the session daemon", async () => {
    const read = await app.inject({ method: "GET", url: "/api/machines/local/utility-models" });
    const update = await app.inject({
      method: "PUT",
      url: "/api/machines/local/utility-models",
      payload: { settings: { lightweight: null, context: { provider: "acme", id: "large" } } },
    });

    expect([read.statusCode, update.statusCode]).toEqual([200, 200]);
    expect(daemon.requests).toEqual([
      { method: "GET", path: "/utility-models", body: undefined },
      {
        method: "PUT",
        path: "/utility-models",
        body: { settings: { lightweight: null, context: { provider: "acme", id: "large" } } },
      },
    ]);
  });

  it("forwards model-tier reads and complete-ladder replacements", async () => {
    const ladder = {
      economy: { model: { provider: "acme", id: "small" }, thinkingLevel: "low" },
      fast: { model: { provider: "acme", id: "small" }, thinkingLevel: "medium" },
      standard: { model: { provider: "acme", id: "large" }, thinkingLevel: "medium" },
      advanced: { model: { provider: "acme", id: "large" }, thinkingLevel: "high" },
      capable: { model: { provider: "acme", id: "large" }, thinkingLevel: "xhigh" },
      frontier: { model: { provider: "acme", id: "large" }, thinkingLevel: "max" },
    };
    const read = await app.inject({ method: "GET", url: "/api/machines/local/model-tiers" });
    const update = await app.inject({ method: "PUT", url: "/api/machines/local/model-tiers", payload: { ladder } });

    expect([read.statusCode, update.statusCode]).toEqual([200, 200]);
    expect(daemon.requests).toEqual([
      { method: "GET", path: "/model-tiers", body: undefined },
      { method: "PUT", path: "/model-tiers", body: { ladder } },
    ]);
  });

  it("forwards policy remember requests with cwd query context and no body", async () => {
    const preference = {
      mode: "tiered",
      exact: {
        model: { provider: "openai", id: "gpt-confirmed" },
        thinkingLevel: "high",
      },
      tier: "advanced",
    };
    daemon.respondWith({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(preference),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/machines/local/sessions/session-1/model-policy/remember?cwd=%2Frepo%20one",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(preference);
    expect(daemon.requests).toEqual([{
      method: "POST",
      path: "/sessions/session-1/model-policy/remember?cwd=%2Frepo%20one",
      body: undefined,
    }]);
  });

  it("forwards queue-clear mutations and their status through the session daemon", async () => {
    const status = { sessionId: "session-1", pendingMessageCount: 0, queuedMessages: [] };
    daemon.respondWith({ statusCode: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(status) });

    const response = await app.inject({ method: "POST", url: "/api/machines/local/sessions/session-1/queue/clear", payload: { cwd: "/repo" } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(status);
    expect(daemon.requests).toEqual([{ method: "POST", path: "/sessions/session-1/queue/clear", body: { cwd: "/repo" } }]);
  });

  it("forwards session reorder bodies unchanged through the session daemon", async () => {
    const body = {
      cwd: "/repo",
      scope: { kind: "root", cwd: "/repo" },
      pinned: false,
      catalogCwds: ["/repo"],
      orderedSessions: [
        { id: "s-2", cwd: "/repo" },
        { id: "s-1", cwd: "/repo" },
      ],
    };

    const response = await app.inject({
      method: "POST",
      url: "/api/machines/local/sessions/s-1/reorder",
      payload: body,
    });

    expect(response.statusCode).toBe(200);
    expect(daemon.requests).toEqual([{
      method: "POST",
      path: "/sessions/s-1/reorder",
      body,
    }]);
  });

  it("forwards unread snapshots and acknowledgement cutoffs unchanged", async () => {
    const catalog = await app.inject({ method: "GET", url: "/api/machines/local/sessions/unread" });
    const acknowledge = await app.inject({
      method: "POST",
      url: "/api/machines/local/sessions/session-1/unread/acknowledge",
      payload: { cwd: "/repo", catalogId: "catalog-test", throughCompletionOrder: 9 },
    });

    expect([catalog.statusCode, acknowledge.statusCode]).toEqual([200, 200]);
    expect(daemon.requests).toEqual([
      { method: "GET", path: "/sessions/unread", body: undefined },
      { method: "POST", path: "/sessions/session-1/unread/acknowledge", body: { cwd: "/repo", catalogId: "catalog-test", throughCompletionOrder: 9 } },
    ]);
  });

  it("forwards notification snapshots and dismissal bodies unchanged", async () => {
    const catalog = await app.inject({ method: "GET", url: "/api/machines/local/sessions/notifications" });
    const inbox = await app.inject({ method: "GET", url: `/api/machines/local/sessions/session-1/notifications?cwd=${encodeURIComponent("/repo")}` });
    const dismiss = await app.inject({
      method: "POST",
      url: "/api/machines/local/sessions/session-1/notifications/dismiss",
      payload: { cwd: "/repo", daemonInstanceId: "daemon-test", notificationId: "notice-1" },
    });
    const dismissAll = await app.inject({
      method: "POST",
      url: "/api/machines/local/sessions/session-1/notifications/dismiss-all",
      payload: { cwd: "/repo", daemonInstanceId: "daemon-test", throughOrder: 7, throughOverflowWatermark: 2 },
    });

    expect([catalog.statusCode, inbox.statusCode, dismiss.statusCode, dismissAll.statusCode]).toEqual([200, 200, 200, 200]);
    expect(daemon.requests).toEqual([
      { method: "GET", path: "/sessions/notifications", body: undefined },
      { method: "GET", path: "/sessions/session-1/notifications?cwd=%2Frepo", body: undefined },
      { method: "POST", path: "/sessions/session-1/notifications/dismiss", body: { cwd: "/repo", daemonInstanceId: "daemon-test", notificationId: "notice-1" } },
      { method: "POST", path: "/sessions/session-1/notifications/dismiss-all", body: { cwd: "/repo", daemonInstanceId: "daemon-test", throughOrder: 7, throughOverflowWatermark: 2 } },
    ]);
  });

  it("does not forward browser cancellation to notification mutations", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/machines/local/sessions/session-1/notifications/dismiss-all",
      payload: { cwd: "/repo", daemonInstanceId: "daemon-test", throughOrder: 7, throughOverflowWatermark: 2 },
    });

    expect(response.statusCode).toBe(200);
    expect(daemon.requestSignals).toEqual([undefined]);
  });

  it("strips the machine prefix before forwarding auth requests", async () => {
    const response = await app.inject({ method: "POST", url: "/api/machines/local/auth/api-key", payload: { providerId: "p", key: "k" } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    expect(daemon.requests).toEqual([{ method: "POST", path: "/auth/api-key", body: { providerId: "p", key: "k" } }]);
  });

  it("does not forward Fastify lifecycle cancellation to generic daemon requests", async () => {
    const response = await app.inject({ method: "GET", url: "/api/machines/local/sessions" });

    expect(response.statusCode).toBe(200);
    expect(daemon.requests).toEqual([{ method: "GET", path: "/sessions", body: undefined }]);
    expect(daemon.requestSignals).toEqual([undefined]);
  });

  it("forwards sessiond health and runtime aliases to daemon endpoints", async () => {
    const healthResponse = await app.inject({ method: "GET", url: "/api/machines/local/sessiond/health" });
    const runtimeResponse = await app.inject({ method: "GET", url: "/api/machines/local/sessiond/runtime" });

    expect(healthResponse.statusCode).toBe(200);
    expect(healthResponse.json()).toEqual({ ok: true });
    expect(runtimeResponse.statusCode).toBe(200);
    expect(runtimeResponse.json()).toEqual({ ok: true });
    expect(daemon.requests).toEqual([
      { method: "GET", path: "/health", body: undefined },
      { method: "GET", path: "/runtime", body: undefined },
    ]);
  });

  it("forwards full-history HTML and its browser-safety headers without JSON parsing", async () => {
    const history = "<!doctype html><title>Full history</title>";
    daemon.respondWith({
      statusCode: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "sandbox allow-scripts",
        "x-content-type-options": "nosniff",
      },
      body: history,
    });

    const response = await app.inject({ method: "GET", url: `/api/machines/local/sessions/session-1/export?cwd=${encodeURIComponent("/repo")}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-security-policy"]).toBe("sandbox allow-scripts");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.body).toBe(history);
    expect(daemon.requests).toEqual([{ method: "GET", path: "/sessions/session-1/export?cwd=%2Frepo", body: undefined }]);
  });

  it("forwards empty upstream responses without parsing a body", async () => {
    daemon.respondWith({ statusCode: 204, headers: {}, body: "" });

    const response = await app.inject({ method: "DELETE", url: "/api/machines/local/sessions/session-1" });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    expect(daemon.requests).toEqual([{ method: "DELETE", path: "/sessions/session-1", body: undefined }]);
  });

  it("returns a 502 response when the daemon request fails", async () => {
    daemon.failWith(new Error("connection refused"));

    const response = await app.inject({ method: "GET", url: "/api/machines/local/sessions" });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ error: "Session daemon unavailable: connection refused" });
    expect(daemon.requests).toEqual([{ method: "GET", path: "/sessions", body: undefined }]);
  });

  it("proxies the models-config limits sidecar for the selected machine", async () => {
    const status: ModelsConfigLimitsStatusResponse = { contractVersion: 1, revision: 3, admission: "ready", source: "accepted-document" };
    daemon.respondWith({ statusCode: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(status) });

    const response = await app.inject({ method: "GET", url: "/api/machines/local/models-config/limits" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(status);
    expect(daemon.requests).toEqual([{ method: "GET", path: "/models-config/limits", body: undefined }]);
  });

  it("forwards a structured models-config error body unchanged", async () => {
    const errorBody: ModelsConfigErrorResponse = {
      error: "Model limits are invalid",
      code: "MODELS_CONFIG_INVALID_LIMITS",
      file: "models.json",
      provider: "openai",
      modelId: "gpt-5",
      field: "tpm",
      reason: "negative",
      occurrence: 1,
    };
    daemon.respondWith({ statusCode: 422, headers: { "content-type": "application/json" }, body: JSON.stringify(errorBody) });

    const response = await app.inject({ method: "PUT", url: "/api/machines/local/models-config", payload: { providers: {} } });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual(errorBody);
    expect(daemon.requests).toEqual([{ method: "PUT", path: "/models-config", body: { providers: {} } }]);
  });

  it("preserves cwd query context when forwarding session event websockets", async () => {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const socket = new WebSocket(`${serverUrl(app)}/api/machines/local/sessions/session-1/events?cwd=${encodeURIComponent("/repo")}`);

    try {
      await waitForOpen(socket);
      expect(daemon.websocketPaths).toEqual(["/sessions/session-1/events?cwd=%2Frepo"]);
    } finally {
      socket.close();
    }
  });
});

interface FakeSessionDaemonResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

describe("receiving gateway cancellable session reads", () => {
  it("forwards disconnect cancellation only to selected session reads", async () => {
    const pending = pendingSessionDaemon();
    const listReply = makeObservedReply();
    const list = proxySessionDaemonRequest(pending.daemon, "/api", { method: "GET", url: "/sessions?cwd=%2Frepo" }, listReply.reply);

    expect(pending.calls[0]?.method).toBe("GET");
    expect(pending.calls[0]?.path).toBe("/sessions?cwd=%2Frepo");
    expect(pending.calls[0]?.body).toBeUndefined();
    expect(pending.calls[0]?.signal).toBeInstanceOf(AbortSignal);

    listReply.raw.emit("close");

    await expect(list).resolves.toBe(listReply.reply);
    expect(pending.calls[0]?.signal?.aborted).toBe(true);
    expect(listReply.writes).toEqual([]);

    const cancellable = [
      ["/api", "/api/sessions?cwd=%2Frepo"],
      ["/api", "/api/sessions/s1/links?cwd=%2Frepo"],
      ["/api", "/api/sessions/s1/locator?cwd=%2Frepo"],
      ["/api", "/api/sessions/s1/skill-resources?cwd=%2Frepo"],
      ["/api/machines/local", "/api/machines/local/sessions?cwd=%2Frepo"],
      ["/api/machines/local", "/api/machines/local/sessions/s1/links?cwd=%2Frepo"],
      ["/api/machines/local", "/api/machines/local/sessions/s1/locator?cwd=%2Frepo"],
      ["/api/machines/local", "/api/machines/local/sessions/s1/skill-resources?cwd=%2Frepo"],
    ] as const;
    for (const [prefix, url] of cancellable) {
      const reply = makeObservedReply();
      pending.calls.length = 0;
      const run = proxySessionDaemonRequest(pending.daemon, prefix, { method: "GET", url }, reply.reply);
      expect(pending.calls[0]?.signal).toBeInstanceOf(AbortSignal);
      pending.calls[0]?.resolve(okDaemonResponse("{\"ok\":true}"));
      await expect(run).resolves.toBe(reply.reply);
    }

    const unsignalled: { prefix?: string; request: { method: string; url: string; body?: unknown } }[] = [
      { request: { method: "GET", url: "/sessions" } },
      { request: { method: "GET", url: "/sessions/s1/status?cwd=%2Frepo" } },
      { request: { method: "GET", url: "/sessions/s1/skill-resources" } },
      { request: { method: "GET", url: "/sessions/s1/skill-resources?cwd=" } },
      { request: { method: "POST", url: "/sessions/s1/prompt", body: { text: "hi" } } },
      { request: { method: "GET", url: "/sessions?cwd=" } },
      { request: { method: "GET", url: "/sessions/unread?cwd=%2Frepo" } },
      { request: { method: "GET", url: "/sessiond/health" } },
      { request: { method: "GET", url: "/activity" } },
      { request: { method: "POST", url: "/sessions/%2Frepo/notifications/dismiss", body: { cwd: "/repo", notificationId: "notice-1" } } },
    ];
    for (const entry of unsignalled) {
      const reply = makeObservedReply();
      pending.calls.length = 0;
      const run = proxySessionDaemonRequest(pending.daemon, entry.prefix ?? "/api", entry.request, reply.reply);
      expect(pending.calls[0]?.signal).toBeUndefined();
      pending.calls[0]?.resolve(okDaemonResponse("{\"ok\":true}"));
      await expect(run).resolves.toBe(reply.reply);
    }
  });

  it("aborts a skill-resource daemon read when the browser disconnects", async () => {
    const pending = pendingSessionDaemon();
    const reply = makeObservedReply();
    const run = proxySessionDaemonRequest(pending.daemon, "/api/machines/local", {
      method: "GET",
      url: "/api/machines/local/sessions/session-1/skill-resources?cwd=%2Frepo",
    }, reply.reply);

    expect(pending.calls[0]?.path).toBe("/sessions/session-1/skill-resources?cwd=%2Frepo");
    expect(pending.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    reply.raw.emit("close");

    await expect(run).resolves.toBe(reply.reply);
    expect(pending.calls[0]?.signal?.aborted).toBe(true);
    expect(reply.writes).toEqual([]);
  });

  it("forwards the daemon locator call with its browser-owned cancellation signal", async () => {
    const pending = pendingSessionDaemon();
    const reply = makeObservedReply();
    const run = proxySessionDaemonRequest(pending.daemon, "/api/machines/local", {
      method: "GET",
      url: "/api/machines/local/sessions/session%20full/locator?cwd=%2Frepo",
    }, reply.reply);

    expect(pending.calls[0]?.method).toBe("GET");
    expect(pending.calls[0]?.path).toBe("/sessions/session%20full/locator?cwd=%2Frepo");
    expect(pending.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    pending.calls[0]?.resolve(okDaemonResponse(JSON.stringify({ contractVersion: 1, sessionId: "session full", cwd: "/repo" })));

    await expect(run).resolves.toBe(reply.reply);
    expect(reply.writes).toHaveLength(1);
    expect(reply.writes[0]?.body).toEqual({ contractVersion: 1, sessionId: "session full", cwd: "/repo" });
  });

  it("does not turn a cancelled list transport into a daemon error response", async () => {
    const pending = pendingSessionDaemon();
    const reply = makeObservedReply({ destroyed: true, writableFinished: false });

    const run = proxySessionDaemonRequest(pending.daemon, "/api", { method: "GET", url: "/sessions?cwd=%2Frepo" }, reply.reply);
    reply.raw.emit("close");

    await expect(run).resolves.toBe(reply.reply);
    expect(pending.calls[0]?.signal?.aborted).toBe(true);
    expect(reply.writes).toEqual([]);
  });

  it("cancelling a list does not cancel an accepted notification mutation", async () => {
    const pending = pendingSessionDaemon();
    const listReply = makeObservedReply();
    const mutationReply = makeObservedReply();
    const list = proxySessionDaemonRequest(pending.daemon, "/api", { method: "GET", url: "/sessions?cwd=%2Frepo" }, listReply.reply);
    const mutation = proxySessionDaemonRequest(pending.daemon, "/api", {
      method: "POST",
      url: "/sessions/%2Frepo/notifications/dismiss",
      body: { cwd: "/repo", notificationId: "notice-1" },
    }, mutationReply.reply);
    const mutationCall = pending.calls[1];

    listReply.raw.emit("close");
    expect(mutationCall?.signal).toBeUndefined();
    mutationCall?.resolve(okDaemonResponse("{\"dismissed\":true}"));

    await expect(mutation).resolves.toBe(mutationReply.reply);
    expect(mutationCall?.signal).toBeUndefined();
    expect(mutationReply.writes).toHaveLength(1);
    await expect(list).resolves.toBe(listReply.reply);
  });
});

interface ObservedReply {
  readonly reply: FastifyReply;
  readonly raw: EventEmitter & { writableFinished: boolean; destroyed: boolean };
  readonly writes: { statusCode: number | undefined; body: unknown }[];
}

function makeObservedReply(options: { destroyed?: boolean; writableFinished?: boolean } = {}): ObservedReply {
  const emitter = new EventEmitter();
  const raw = Object.assign(emitter, {
    writableFinished: options.writableFinished ?? false,
    destroyed: options.destroyed ?? false,
  });
  const writes: { statusCode: number | undefined; body: unknown }[] = [];
  let statusCode: number | undefined;
  const reply = {
    raw,
    code(status: number) {
      statusCode = status;
      return reply;
    },
    header() {
      return reply;
    },
    send(body?: unknown) {
      writes.push({ statusCode, body });
      raw.writableFinished = true;
      return reply;
    },
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the outgoing ServerResponse only needs the flags and events this proxy observes.
  return { reply: reply as unknown as FastifyReply, raw, writes };
}

interface PendingDaemonCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly signal: AbortSignal | undefined;
  resolve(response: FakeSessionDaemonResponse): void;
  reject(error: Error): void;
}

/** Daemon whose every request stays pending until the test settles it. */
function pendingSessionDaemon(): { daemon: SessionProxyDaemon; calls: PendingDaemonCall[] } {
  const calls: PendingDaemonCall[] = [];
  return {
    calls,
    daemon: {
      request: (method, path, body, signal) => new Promise<FakeSessionDaemonResponse>((resolve, reject) => {
        calls.push({ method, path, body, signal, resolve, reject });
        if (signal?.aborted === true) {
          reject(signalReason(signal));
          return;
        }
        signal?.addEventListener("abort", () => { reject(signalReason(signal)); }, { once: true });
      }),
      connectWebSocket: () => { throw new Error("WebSocket is not used by these tests"); },
    },
  };
}

function okDaemonResponse(body: string): FakeSessionDaemonResponse {
  return { statusCode: 200, headers: { "content-type": "application/json" }, body };
}

function signalReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted", "AbortError");
}

class FakeSessionDaemon {
  readonly requests: { method: string; path: string; body: unknown }[] = [];
  readonly requestSignals: (AbortSignal | undefined)[] = [];
  readonly websocketPaths: string[] = [];
  private readonly queuedResponses: (FakeSessionDaemonResponse | Error)[] = [];
  private readonly sockets = new Set<WebSocket>();

  private constructor(private readonly upstream: WebSocketServer) {
    this.upstream.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => { this.sockets.delete(socket); });
    });
  }

  static async create(): Promise<FakeSessionDaemon> {
    const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await waitForListening(upstream);
    return new FakeSessionDaemon(upstream);
  }

  respondWith(response: FakeSessionDaemonResponse): void {
    this.queuedResponses.push(response);
  }

  failWith(error: Error): void {
    this.queuedResponses.push(error);
  }

  request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<FakeSessionDaemonResponse> {
    this.requests.push({ method, path, body });
    this.requestSignals.push(signal);
    const queuedResponse = this.queuedResponses.shift();
    if (queuedResponse instanceof Error) return Promise.reject(queuedResponse);
    return Promise.resolve(queuedResponse ?? { statusCode: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ ok: true }) });
  }

  connectWebSocket(path: string): WebSocket {
    this.websocketPaths.push(path);
    return new WebSocket(`${webSocketServerUrl(this.upstream)}${path}`);
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.terminate();
    await closeWebSocketServer(this.upstream);
  }
}

function serverUrl(instance: FastifyInstance): string {
  const address = instance.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected TCP server address");
  return `ws://127.0.0.1:${String(address.port)}`;
}

function webSocketServerUrl(server: WebSocketServer): string {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected TCP server address");
  return `ws://127.0.0.1:${String(address.port)}`;
}

function waitForListening(server: WebSocketServer): Promise<void> {
  return new Promise((resolve) => {
    server.once("listening", () => { resolve(); });
  });
}

function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) reject(error);
      else resolve();
    });
  });
}

function waitForOpen(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise((resolve, reject) => {
    socket.once("open", () => { resolve(); });
    socket.once("error", reject);
    socket.once("close", () => { reject(new Error("WebSocket closed before opening")); });
  });
}
