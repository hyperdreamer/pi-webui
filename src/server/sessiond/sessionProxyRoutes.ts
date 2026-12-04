import type { FastifyInstance, FastifyReply } from "fastify";
import { WebSocket, type RawData } from "ws";
import type { SkillCatalogInvalidationRequest, SkillCatalogInvalidationResponse } from "../../shared/apiTypes.js";
import { SessionDaemonClient } from "../../sessiond/sessionDaemonClient.js";
import { createReplyDisconnectScope } from "../http/replyDisconnect.js";
import { SlowConsumerGuard } from "../realtime/slowConsumerGuard.js";

export interface SessionProxyDaemon {
  request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<{ statusCode: number; headers: Record<string, string>; body: string }>;
  acknowledgeSkillCatalogMutation?(request: SkillCatalogInvalidationRequest): Promise<SkillCatalogInvalidationResponse>;
  connectWebSocket(path: string): WebSocket;
}

export interface SessionProxyRequest {
  method: string;
  url: string;
  body?: unknown;
}

export interface SessionProxyCatalogReadGate {
  prepare(cwd: string): Promise<unknown>;
  verify(snapshot: unknown): Promise<void>;
}

export interface SessionProxyRouteOptions {
  catalogReadGate?: SessionProxyCatalogReadGate;
  onSessionDaemonConnected?: () => void | Promise<void>;
  onSessionDaemonUnavailable?: () => void;
}

type CancellableSessionReadPath =
  | "/sessions"
  | "/sessions/:sessionId/links"
  | "/sessions/:sessionId/locator"
  | "/sessions/:sessionId/skill-resources";

const CANCELLABLE_SESSION_PROXY_PREFIXES = new Set(["/api", "/api/machines/local"]);

const CANCELLABLE_SESSION_READ_ROUTES = [
  { method: "GET", path: "/sessions" },
  { method: "GET", path: "/sessions/:sessionId/links" },
  { method: "GET", path: "/sessions/:sessionId/locator" },
  { method: "GET", path: "/sessions/:sessionId/skill-resources" },
] as const satisfies readonly { method: "GET"; path: CancellableSessionReadPath }[];

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
] as const;

export function registerSessionProxyRoutes(app: FastifyInstance, daemon: SessionProxyDaemon = new SessionDaemonClient(), prefix = "/api", options: SessionProxyRouteOptions = {}): void {
  const proxy = (request: SessionProxyRequest, reply: FastifyReply) => proxySessionDaemonRequest(daemon, prefix, request, reply, options);

  app.get(`${prefix}/sessiond/health`, (_request, reply) => proxy({ method: "GET", url: `${prefix}/health` }, reply));
  app.get(`${prefix}/sessiond/runtime`, (_request, reply) => proxy({ method: "GET", url: `${prefix}/runtime` }, reply));

  app.get<{ Params: { sessionId: string } }>(`${prefix}/sessions/:sessionId/events`, { websocket: true }, (socket, request) => {
    bridgeSockets(socket, daemon.connectWebSocket(stripPrefix(request.url, prefix)));
  });

  app.get(`${prefix}/sessions/events`, { websocket: true }, (socket) => {
    bridgeSockets(socket, daemon.connectWebSocket("/sessions/events"));
  });

  app.get(`${prefix}/events`, { websocket: true }, (socket) => {
    bridgeSockets(socket, daemon.connectWebSocket("/events"));
  });

  app.all(`${prefix}/activity`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/auth`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/auth/*`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/models-config`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/models-config/test`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/models-config/discover`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/models-config/limits`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/session-defaults`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/model-tiers`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/utility-models`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/skills`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/skills/*`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/sessions`, (request, reply) => proxy(request, reply));
  app.all(`${prefix}/sessions/*`, (request, reply) => proxy(request, reply));
}

/**
 * Forwards one browser request to the session daemon. The receiving gateway's
 * own session-list, link-index, locator, and skill-resource reads (each with a nonempty
 * `cwd`) take the browser's lifecycle signal, so a dropped browser stops the daemon
 * transport and its buffering without touching accepted mutations or enumeration.
 */
export async function proxySessionDaemonRequest(
  daemon: SessionProxyDaemon,
  prefix: string,
  request: SessionProxyRequest,
  reply: FastifyReply,
  options: SessionProxyRouteOptions = {},
): Promise<FastifyReply | undefined> {
  const disconnect = isCancellableRemoteSessionRead(prefix, request) ? createReplyDisconnectScope(reply) : undefined;
  const catalogRead = prepareCatalogRead(options.catalogReadGate, prefix, request);
  let catalogReadSnapshot: unknown;
  const signal = disconnect?.signal;
  try {
    if (catalogRead !== undefined) catalogReadSnapshot = await catalogRead;
    const upstream = await daemon.request(request.method, stripPrefix(request.url, prefix), request.body, signal).catch((error: unknown) => {
      options.onSessionDaemonUnavailable?.();
      throw error;
    });
    const connected = options.onSessionDaemonConnected?.();
    if (connected !== undefined) {
      void connected.catch((error: unknown) => {
        reply.log.error({ err: error }, "session daemon reconnect callback failed");
      });
    }
    if (catalogRead !== undefined) await options.catalogReadGate?.verify(catalogReadSnapshot);
    if (isDisconnected(signal, reply)) return await reply;
    reply.code(upstream.statusCode);
    forwardResponseHeaders(reply, upstream.headers);
    if (upstream.body === "") return await reply.send();
    const body = isJsonContentType(upstream.headers["content-type"])
      ? parseJson(upstream.body)
      : upstream.body;
    return await reply.send(body);
  } catch (error) {
    // A disconnected browser is not a gateway failure, and nobody is left to answer it.
    if (isDisconnected(signal, reply)) return await reply;
    requestFailed(reply, error);
    return undefined;
  } finally {
    // The daemon body is fully buffered by now, so the signal has no work left.
    disconnect?.dispose();
  }
}

function prepareCatalogRead(gate: SessionProxyCatalogReadGate | undefined, prefix: string, request: SessionProxyRequest): Promise<unknown> | undefined {
  if (gate === undefined || request.method !== "GET") return undefined;
  const target = new URL(stripPrefix(request.url, prefix), "http://sessiond.invalid");
  if (target.pathname !== "/skills") return undefined;
  const cwd = target.searchParams.get("cwd");
  if (cwd === null || cwd === "") return undefined;
  return gate.prepare(cwd);
}

function isCancellableRemoteSessionRead(prefix: string, request: SessionProxyRequest): boolean {
  if (!CANCELLABLE_SESSION_PROXY_PREFIXES.has(prefix) || request.method !== "GET") return false;
  const target = new URL(stripPrefix(request.url, prefix), "http://sessiond.invalid");
  const hasCwd = target.searchParams.get("cwd") !== null && target.searchParams.get("cwd") !== "";
  if (!hasCwd) return false;

  return CANCELLABLE_SESSION_READ_ROUTES.some((route) => {
    if (route.method !== request.method) return false;
    const routeSegments = route.path.split("/");
    const targetSegments = target.pathname.split("/");
    if (routeSegments.length !== targetSegments.length) return false;
    return routeSegments.every((segment, index) =>
      segment.startsWith(":")
        ? (targetSegments[index] ?? "") !== ""
        : targetSegments[index] === segment,
    );
  });
}

function isDisconnected(signal: AbortSignal | undefined, reply: FastifyReply): boolean {
  return signal?.aborted === true || reply.raw.destroyed;
}

function stripPrefix(url: string, prefix: string): string {
  const path = url.split("?", 1)[0] ?? url;
  const query = url.slice(path.length);
  const stripped = path.startsWith(prefix) ? `${path.slice(prefix.length)}${query}` : url;
  return stripped === "" ? "/" : stripped;
}

function forwardResponseHeaders(reply: FastifyReply, headers: Record<string, string>): void {
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = headers[name];
    if (value !== undefined && value !== "") reply.header(name, value);
  }
}

function isJsonContentType(contentType: string | undefined): boolean {
  return contentType?.toLowerCase().includes("application/json") === true;
}

function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requestFailed(reply: FastifyReply, error: unknown): void {
  if (isRecord(error) && typeof error["statusCode"] === "number" && error["statusCode"] >= 400 && error["statusCode"] < 500) {
    reply.code(error["statusCode"]).send({ error: errorMessage(error) });
    return;
  }
  if (isRecord(error) && error["statusCode"] === 503 && typeof error["code"] === "string") {
    reply.code(503).send({
      error: errorMessage(error),
      code: error["code"],
      ...(typeof error["mutationId"] === "string" ? { mutationId: error["mutationId"] } : {}),
      retryable: error["retryable"] === true,
    });
    return;
  }
  reply.code(502).send({ error: `Session daemon unavailable: ${errorMessage(error)}` });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Unknown error";
}

function bridgeSockets(client: WebSocket, upstream: WebSocket): void {
  // Guard only the upstream-to-browser direction: browser-to-server traffic is
  // small and control-only, but the browser event queue can grow without bound
  // when a tab stops reading (a 125.9 MB queue was observed on a /events bridge).
  // On breach the one offending connection is terminated; its queued backlog is
  // never replayed, so order-sensitive streams are not corrupted.
  const guard = new SlowConsumerGuard(client);
  client.on("message", (data) => { sendIfOpen(upstream, data); });
  upstream.on("message", (data) => {
    sendIfOpen(client, data);
    if (guard.afterSend()) {
      // The browser consumer is not draining: release the daemon subscription.
      upstream.close();
    }
  });
  client.on("close", () => { upstream.close(); });
  upstream.on("close", () => { client.close(); });
  upstream.on("error", () => { client.close(); });
  client.on("error", () => { upstream.close(); });
}

function sendIfOpen(socket: WebSocket, data: RawData): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(data);
  }
}
