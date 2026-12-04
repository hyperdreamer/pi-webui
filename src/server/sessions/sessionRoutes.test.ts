import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";
import {
  SESSION_REORDER_CWD_MAX_LENGTH,
  SESSION_REORDER_LIMIT,
  SESSION_REORDER_PARENT_PATH_MAX_LENGTH,
  SESSION_REORDER_SESSION_ID_MAX_LENGTH,
  SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH,
  SESSION_UNREAD_CATALOG_ID_MAX_LENGTH,
  type SessionLocatorResponse,
  type SessionLinksResponse,
  type SessionModelPolicyResponse,
  type SessionModelPolicyUpdate,
  type SessionSkillResourcesResponse,
  type SessionStartOptions,
  type StarterModelPolicyPreference,
  type SessionReorderRequest,
  type SessionReorderResponse,
} from "../../shared/apiTypes.js";
import type {
  MessagePage,
  SessionBulkArchiveResponse,
  SessionBulkDeleteArchivedResponse,
  SessionBulkMutationRef,
  SessionCleanupExecuteResponse,
  SessionCleanupPreviewResponse,
  SessionExtensionEntry,
  SessionInfo,
  SessionMessageForkResult,
  SessionNotificationDismissAllRequest,
  SessionNotificationDismissRequest,
  SessionNotificationInboxSnapshot,
  SessionRef,
  SessionStatus,
  SessionStreamSnapshot,
  SessionTreeNavigateRequest,
  SessionUnreadAcknowledgeRequest,
  SessionUnreadCatalogSnapshot,
  SessionTreeNavigateResult,
} from "../../shared/apiTypes.js";
import { SessionEventHub } from "../realtime/sessionEventHub.js";
import { SessionReorderDomainError } from "./sessionReorder.js";
import { PiSessionService, type PiSessionManagerGateway } from "./piSessionService.js";
import { testModelRuntime } from "./piSessionService.testSupport.js";
import { SessionNotificationStore } from "./sessionNotificationStore.js";
import { sessionRouteFastifyOptions } from "./sessionRouteFastifyOptions.js";
import type { SessionRouteLookup, SessionRouteRef, SessionRouteService } from "./sessionService.js";
import { SessionIdentityMismatchError } from "./sessionService.js";
import { registerSessionRoutes } from "./sessionRoutes.js";
import { RememberCurrentModelPolicyConflictError } from "./rememberCurrentModelPolicy.js";
import type { NormalizedSessionCleanupRequest } from "./sessionCleanup.js";

const TEST_AGENT_DIR = "/tmp/pi-webui-test-agent";

let app: FastifyInstance;
let service: PiSessionService;
let sessionManager: RejectingSessionManager;

beforeEach(async () => {
  app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);
  sessionManager = new RejectingSessionManager();
  const eventHub = new SessionEventHub();
  service = new PiSessionService(eventHub, { agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime, sessionManager, heartbeatIntervalMs: 60_000 });
  registerSessionRoutes(app, service, eventHub);
});

afterEach(async () => {
  await service.dispose();
  await app.close();
});

describe("session routes", () => {
  it("announces a live subscription so the client can re-read extension state", async () => {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const socket = new WebSocket(`${serverUrl(app)}/sessions/s1/events`);

    try {
      await expect(nextMessage(socket)).resolves.toBe(JSON.stringify({ type: "session.subscribed" }));
    } finally {
      socket.close();
    }
  });

  it("forwards strict legacy and plus session-start shapes", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const policy = { mode: "tiered", tier: "advanced" } as const;
    const initialModelPolicy = {
      mode: "exact",
      exact: {
        model: { provider: "openai", id: "gpt-exact" },
        thinkingLevel: "high",
      },
      tier: "standard",
    } as const;

    try {
      const legacy = await routeApp.inject({ method: "POST", url: "/sessions", payload: { cwd: "/legacy" } });
      const withPolicy = await routeApp.inject({ method: "POST", url: "/sessions", payload: { cwd: "/work", modelPolicy: policy } });
      const plus = await routeApp.inject({
        method: "POST",
        url: "/sessions",
        payload: {
          cwd: "/plus",
          creationSource: "session-list-plus",
          initialModelPolicy,
        },
      });

      expect(legacy.statusCode).toBe(200);
      expect(withPolicy.statusCode).toBe(200);
      expect(plus.statusCode).toBe(200);
      expect(routeService.startCalls).toEqual([
        { cwd: resolve("/legacy") },
        { cwd: resolve("/work"), options: { modelPolicy: policy } },
        {
          cwd: resolve("/plus"),
          options: { creationSource: "session-list-plus", initialModelPolicy },
        },
      ]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("routes model policy inspection and mutation with their required workspace lookups", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const exactPolicy = {
      mode: "exact",
      exact: { model: { provider: "openai", id: "org/gpt" }, thinkingLevel: "high" },
    } as const;

    try {
      const inspection = await routeApp.inject({ method: "GET", url: "/sessions/s-1/model-policy?cwd=%2Fwork%2F.%2F" });
      const mutation = await routeApp.inject({
        method: "PUT",
        url: "/sessions/s-1/model-policy",
        payload: { cwd: "/work/./", policy: exactPolicy },
      });

      expect(inspection.statusCode).toBe(200);
      expect(inspection.json()).toEqual(modelPolicyResponse("s-1"));
      expect(mutation.statusCode).toBe(200);
      expect(mutation.json()).toEqual(modelPolicyResponse("s-1"));
      expect(routeService.modelPolicyCalls).toEqual([{ id: "s-1", cwd: resolve("/work") }]);
      expect(routeService.setModelPolicyCalls).toEqual([{
        lookup: { id: "s-1", cwd: resolve("/work") },
        update: exactPolicy,
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("remembers the current model policy from a normalized cwd query without a request body", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/s-1/model-policy/remember?cwd=%2Fwork%2F.%2F",
      });
      const idOnlyResponse = await routeApp.inject({
        method: "POST",
        url: "/sessions/s-2/model-policy/remember",
      });

      expect(response.statusCode).toBe(200);
      expect(idOnlyResponse.statusCode).toBe(200);
      expect(response.json()).toEqual(routeService.rememberedPreference);
      expect(routeService.rememberCurrentModelPolicyCalls).toEqual([
        { id: "s-1", cwd: resolve("/work") },
        "s-2",
      ]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects remember-policy bodies and malformed queries before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const responses = await Promise.all([
        routeApp.inject({
          method: "POST",
          url: "/sessions/s-1/model-policy/remember?cwd=%2Fwork",
          payload: { policy: { mode: "tiered", tier: "advanced" } },
        }),
        routeApp.inject({
          method: "POST",
          url: "/sessions/s-1/model-policy/remember?cwd=relative",
        }),
        routeApp.inject({
          method: "POST",
          url: "/sessions/s-1/model-policy/remember?cwd=%2Fwork&policy=tiered",
        }),
      ]);

      expect(responses.map((response) => response.statusCode)).toEqual([400, 400, 400]);
      expect(routeService.rememberCurrentModelPolicyCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps remember-policy service failures to 404, 409, and 500", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const cases = [
        [new Error("Session not found"), 404],
        [new RememberCurrentModelPolicyConflictError("Only a durable top-level root created from SESSIONS + can be remembered"), 409],
        [new RememberCurrentModelPolicyConflictError("Cannot remember a session before its transcript is durably persisted"), 409],
        [new Error("preference store unavailable"), 500],
      ] as const;
      for (const [error, statusCode] of cases) {
        routeService.rememberCurrentModelPolicyError = error;
        const response = await routeApp.inject({
          method: "POST",
          url: "/sessions/s-1/model-policy/remember?cwd=%2Fwork",
        });
        expect(response.statusCode).toBe(statusCode);
        expect(response.json()).toEqual({ error: error.message });
      }
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed session model policy requests before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const exact = {
      mode: "exact",
      exact: { model: { provider: "openai", id: "org/gpt" }, thinkingLevel: "high" },
    } as const;
    const oversized = "x".repeat(513);
    const initialExact = {
      mode: "exact",
      exact: { model: { provider: "openai", id: "org/gpt" }, thinkingLevel: "high" },
      tier: "standard",
    } as const;
    const malformed: { method: "POST" | "PUT"; url: string; payload: Record<string, unknown>; error: string }[] = [
      { method: "POST", url: "/sessions", payload: { modelPolicy: { mode: "tiered", tier: "advanced" } }, error: "cwd field must be a string" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", unexpected: true }, error: "session start field contains unsupported property" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "unknown", initialModelPolicy: initialExact }, error: "unknown session creation source" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "session-list-plus" }, error: "initialModelPolicy field is required" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", initialModelPolicy: initialExact }, error: "creationSource field is required" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "session-list-plus", initialModelPolicy: initialExact, modelPolicy: { mode: "tiered", tier: "advanced" } }, error: "session start field contains unsupported property" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "session-list-plus", initialModelPolicy: { ...initialExact, exact: { ...initialExact.exact, model: { ...initialExact.exact.model, provider: "   " } } } }, error: "provider field must be a non-blank string" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "session-list-plus", initialModelPolicy: { ...initialExact, exact: { ...initialExact.exact, model: { ...initialExact.exact.model, id: "" } } } }, error: "model id field must be a non-blank string" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "session-list-plus", initialModelPolicy: { ...initialExact, exact: { ...initialExact.exact, thinkingLevel: " " } } }, error: "thinkingLevel field must be a non-blank string" },
      { method: "POST", url: "/sessions", payload: { cwd: "/work", creationSource: "session-list-plus", initialModelPolicy: { mode: "tiered", exact: initialExact.exact } }, error: "tier field is required" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { policy: exact }, error: "cwd field must be a string" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "", policy: exact }, error: "cwd is required" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "   ", policy: exact }, error: "cwd must be an absolute path" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: "openai" }, thinkingLevel: "high" } } }, error: "model id field must be a non-blank string" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "tiered" } }, error: "tier field is required" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { ...exact, tier: "advanced" } }, error: "model policy field contains unsupported property" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "tiered", tier: "unsupported" } }, error: "tier must be one of" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { ...exact, unexpected: true } }, error: "model policy field contains unsupported property" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "tiered", tier: "advanced", exact: exact.exact } }, error: "model policy field contains unsupported property" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { ...exact.exact, unexpected: true } } }, error: "exact selection field contains unsupported property" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { ...exact.exact, model: { ...exact.exact.model, unexpected: true } } } }, error: "model reference field contains unsupported property" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: "   ", id: "org/gpt" }, thinkingLevel: "high" } } }, error: "provider field must be a non-blank string" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: "openai", id: "   " }, thinkingLevel: "high" } } }, error: "model id field must be a non-blank string" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: "openai", id: "org/gpt" }, thinkingLevel: "" } } }, error: "thinkingLevel field must be a non-blank string" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: oversized, id: "org/gpt" }, thinkingLevel: "high" } } }, error: "provider field is too long" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: "openai", id: oversized }, thinkingLevel: "high" } } }, error: "model id field is too long" },
      { method: "PUT", url: "/sessions/s-1/model-policy", payload: { cwd: "/work", policy: { mode: "exact", exact: { model: { provider: "openai", id: "org/gpt" }, thinkingLevel: oversized } } }, error: "thinkingLevel field is too long" },
    ];

    try {
      for (const request of malformed) {
        const response = await routeApp.inject({ method: request.method, url: request.url, payload: request.payload });
        expect(response.statusCode).toBe(400);
        expect(response.body).toContain(request.error);
      }
      expect(routeService.startCalls).toEqual([]);
      expect(routeService.setModelPolicyCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps model policy mutation failures through the existing mutation status family", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.setModelPolicyError = new Error("Session not found");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({
        method: "PUT",
        url: "/sessions/s-1/model-policy",
        payload: {
          cwd: "/work",
          policy: { mode: "tiered", tier: "advanced" },
        },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Session not found" });
      expect(routeService.setModelPolicyCalls).toEqual([{
        lookup: { id: "s-1", cwd: resolve("/work") },
        update: { mode: "tiered", tier: "advanced" },
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("uses the cwd query for model policy inspection without requiring a body", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: "/sessions/s-1/model-policy?cwd=%2Fother" });

      expect(response.statusCode).toBe(200);
      expect(routeService.modelPolicyCalls).toEqual([{ id: "s-1", cwd: resolve("/other") }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns notification catalog and selected-inbox snapshots with required cwd context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const catalog = await routeApp.inject({ method: "GET", url: "/sessions/notifications" });
      const inbox = await routeApp.inject({ method: "GET", url: `/sessions/session-1/notifications?cwd=${encodeURIComponent(requestCwd)}` });

      expect(catalog.statusCode).toBe(200);
      expect(catalog.json()).toEqual({ daemonInstanceId: "daemon-test", catalogRevision: 0, sessions: [] });
      expect(inbox.statusCode).toBe(200);
      expect(inbox.json()).toMatchObject({ daemonInstanceId: "daemon-test", summary: { sessionId: "session-1", cwd: requestCwd } });
      expect(routeService.notificationInboxCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns unread snapshots and validates race-safe acknowledgement cutoffs", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const catalog = await routeApp.inject({ method: "GET", url: "/sessions/unread" });
      const acknowledged = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: requestCwd, catalogId: "catalog-test", throughCompletionOrder: 7 },
      });
      const invalid = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: requestCwd, catalogId: "catalog-test", throughCompletionOrder: 0 },
      });
      const oversized = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: {
          cwd: requestCwd,
          catalogId: "x".repeat(SESSION_UNREAD_CATALOG_ID_MAX_LENGTH + 1),
          throughCompletionOrder: 7,
        },
      });

      expect(catalog.statusCode).toBe(200);
      expect(catalog.json()).toEqual(routeService.unreadCatalogResponse);
      expect(acknowledged.statusCode).toBe(200);
      expect(acknowledged.json()).toEqual(routeService.unreadCatalogResponse);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: "throughCompletionOrder field must be positive" });
      expect(oversized.statusCode).toBe(400);
      expect(oversized.json()).toEqual({ error: "catalogId field is too long" });
      expect(routeService.acknowledgeUnreadCalls).toEqual([{
        sessionId: "session-1",
        request: { cwd: requestCwd, catalogId: "catalog-test", throughCompletionOrder: 7 },
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("reports unread backend failures as unavailable while keeping validation errors at 400", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.unreadError = new Error("unread persistence unavailable");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const catalog = await routeApp.inject({ method: "GET", url: "/sessions/unread" });
      const acknowledgement = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: resolve("/repo"), catalogId: "catalog-test", throughCompletionOrder: 7 },
      });
      const invalid = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: "relative", catalogId: "catalog-test", throughCompletionOrder: 7 },
      });

      expect(catalog.statusCode).toBe(503);
      expect(acknowledgement.statusCode).toBe(503);
      expect(catalog.json()).toEqual({ error: "unread persistence unavailable" });
      expect(acknowledgement.json()).toEqual({ error: "unread persistence unavailable" });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("validates and forwards idempotent notification dismissal cutoffs", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const dismiss = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss",
        payload: { cwd: requestCwd, daemonInstanceId: "daemon-test", notificationId: "notice-1" },
      });
      const dismissAll = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss-all",
        payload: { cwd: requestCwd, daemonInstanceId: "daemon-test", throughOrder: 12, throughOverflowWatermark: 3 },
      });

      expect(dismiss.statusCode).toBe(200);
      expect(dismissAll.statusCode).toBe(200);
      expect(routeService.dismissNotificationCalls).toEqual([{
        ref: { id: "session-1", cwd: requestCwd },
        request: { daemonInstanceId: "daemon-test", notificationId: "notice-1" },
      }]);
      expect(routeService.dismissAllNotificationCalls).toEqual([{
        ref: { id: "session-1", cwd: requestCwd },
        request: { daemonInstanceId: "daemon-test", throughOrder: 12, throughOverflowWatermark: 3 },
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("keeps stale notification mutations harmless and rejects mismatched ownership", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const requestCwd = resolve("/repo");
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-current" });
    const registration = notificationStore.registerSession("session-1", requestCwd);
    notificationStore.addNotification(registration.generation, "keep", "warning");
    const routeService = new PiSessionService(eventHub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      sessionManager: new RejectingSessionManager(),
      heartbeatIntervalMs: 60_000,
    });
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const stale = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss-all",
        payload: { cwd: requestCwd, daemonInstanceId: "daemon-old", throughOrder: Number.MAX_SAFE_INTEGER, throughOverflowWatermark: Number.MAX_SAFE_INTEGER },
      });
      const mismatch = await routeApp.inject({ method: "GET", url: `/sessions/session-1/notifications?cwd=${encodeURIComponent(resolve("/other"))}` });
      const missing = await routeApp.inject({ method: "GET", url: `/sessions/missing/notifications?cwd=${encodeURIComponent(requestCwd)}` });

      expect(stale.statusCode).toBe(200);
      expect(stale.json()).toMatchObject({ summary: { retainedCount: 1, inboxRevision: 1 } });
      expect(mismatch.statusCode).toBe(400);
      expect(mismatch.json()).toEqual({ error: "Session cwd mismatch" });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed notification requests before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const missingCwd = await routeApp.inject({ method: "GET", url: "/sessions/session-1/notifications" });
      const unsafeCutoff = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss-all",
        payload: { cwd: "/repo", daemonInstanceId: "daemon-test", throughOrder: Number.MAX_SAFE_INTEGER + 1, throughOverflowWatermark: 0 },
      });

      expect(missingCwd.statusCode).toBe(400);
      expect(missingCwd.json()).toEqual({ error: "cwd field must be a string" });
      expect(unsafeCutoff.statusCode).toBe(400);
      expect(unsafeCutoff.json()).toEqual({ error: "throughOrder field must be a non-negative safe integer" });
      expect(routeService.notificationInboxCalls).toEqual([]);
      expect(routeService.dismissAllNotificationCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("strictly parses cwd-scoped session tree navigation requests", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: {
          cwd: "/repo/./",
          targetId: "entry-2",
          expectedLeafId: null,
          summary: { mode: "custom", instructions: "  focus on tests  " },
        },
      });

      const withoutSummary = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: { cwd: "/repo", targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" } },
      });
      const withDefaultSummary = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: { cwd: "/repo", targetId: "entry-3", expectedLeafId: "leaf-2", summary: { mode: "default" } },
      });

      expect([response.statusCode, withoutSummary.statusCode, withDefaultSummary.statusCode]).toEqual([200, 200, 200]);
      expect(response.json()).toEqual({ cancelled: false, editorText: "edit this" });
      expect(routeService.navigateTreeCalls).toEqual([
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { targetId: "entry-2", expectedLeafId: null, summary: { mode: "custom", instructions: "focus on tests" } },
        },
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" } },
        },
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { targetId: "entry-3", expectedLeafId: "leaf-2", summary: { mode: "default" } },
        },
      ]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("routes cwd-scoped per-message edit and fork actions", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const edit = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/messages/edit-from-here",
        payload: { cwd: "/repo/./", entryId: "assistant-1" },
      });
      const fork = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/messages/fork",
        payload: { cwd: "/repo/./", entryId: "user-2" },
      });

      expect(edit.statusCode).toBe(200);
      expect(edit.json()).toEqual({ cancelled: false });
      expect(fork.statusCode).toBe(200);
      expect(fork.json()).toMatchObject({ cancelled: false, session: { id: "session-1" } });
      expect(routeService.editFromHereCalls).toEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, entryId: "assistant-1" }]);
      expect(routeService.forkFromHereCalls).toEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, entryId: "user-2" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed session tree navigation unions before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const base = { targetId: "entry-2", expectedLeafId: "leaf-1", summary: { mode: "none" } };
    const malformed: Record<string, unknown>[] = [
      { targetId: "entry-2", summary: { mode: "none" } },
      { ...base, expectedLeafId: 1 },
      { ...base, summary: { mode: "future" } },
      { ...base, summary: { mode: "none", instructions: "not allowed" } },
      { ...base, summary: { mode: "default", instructions: "not allowed" } },
      { ...base, summary: { mode: "custom" } },
      { ...base, summary: { mode: "custom", instructions: "   " } },
      { ...base, summary: { mode: "custom", instructions: "x".repeat(SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH + 1) } },
      { ...base, summary: { mode: "custom", instructions: "focus", extra: true } },
    ];

    try {
      for (const payload of malformed) {
        const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/tree/navigate", payload });
        expect(response.statusCode).toBe(400);
      }
      expect(routeService.navigateTreeCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects prompt payloads that omit text without opening a session", async () => {
    const response = await app.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { body: "Build the thing" } });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Prompt text is required" });
    expect(sessionManager.calls).toEqual({ create: 0, list: 0, listAll: 0, open: 0 });
  });

  it("returns a cwd-scoped list of extension entries", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.extensionEntriesResponse = [
      { customType: "task-plan", data: { revision: 2 }, entryId: "e1", timestamp: "2026-01-01T00:00:00.000Z" },
    ];
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: "/sessions/session-1/extension-entries?cwd=%2Frepo%2F.%2F" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        entries: [{ customType: "task-plan", data: { revision: 2 }, entryId: "e1", timestamp: "2026-01-01T00:00:00.000Z" }],
        seq: 7,
        readRevision: 1,
      });
      expect(routeService.extensionEntriesCalls).toEqual([{ id: "session-1", cwd: resolve("/repo") }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns a cwd-scoped system prompt without mutating the session", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: "/sessions/session-1/system-prompt?cwd=%2Frepo%2F.%2F" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ systemPrompt: "Use the project conventions." });
      expect(routeService.systemPromptCalls).toEqual([{ id: "session-1", cwd: resolve("/repo") }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns active session skill resources for a required normalized cwd", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.skillResourcesResponse = {
      sessionId: "session-1",
      runtimeGeneration: 4,
      runtimeStatus: "ready",
      ready: true,
      skills: [],
    };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({
        method: "GET",
        url: `/sessions/session-1/skill-resources?cwd=${encodeURIComponent("/repo/./")}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(routeService.skillResourcesResponse);
      expect(routeService.skillResourcesCalls).toEqual([{ id: "session-1", cwd: resolve("/repo") }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("requires one non-empty skill-resource cwd and maps service identity mismatches", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const missing = await routeApp.inject({ method: "GET", url: "/sessions/session-1/skill-resources" });
      const empty = await routeApp.inject({ method: "GET", url: "/sessions/session-1/skill-resources?cwd=" });
      const malformed = await routeApp.inject({ method: "GET", url: "/sessions/session-1/skill-resources?cwd=%2Frepo&cwd=%2Fother" });

      expect([missing.statusCode, empty.statusCode, malformed.statusCode]).toEqual([400, 400, 400]);
      expect(routeService.skillResourcesCalls).toEqual([]);

      routeService.skillResourcesError = new SessionIdentityMismatchError();
      const mismatch = await routeApp.inject({
        method: "GET",
        url: `/sessions/session-1/skill-resources?cwd=${encodeURIComponent("/other/./")}`,
      });

      expect(mismatch.statusCode).toBe(409);
      expect(mismatch.json()).toEqual({ error: { code: "session-mismatch", message: "The requested session identity did not match." } });
      expect(routeService.skillResourcesCalls).toEqual([{ id: "session-1", cwd: resolve("/other") }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("keeps legacy per-session routes usable without cwd", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const statusResponse = await routeApp.inject({ method: "GET", url: "/sessions/session-1/status" });
      const promptResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { text: "hello" } });

      expect(statusResponse.statusCode).toBe(200);
      expect(promptResponse.statusCode).toBe(200);
      expect(routeService.calls).toEqual(["session-1", { lookup: "session-1", text: "hello" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("omits thinking signatures from browser history without mutating service messages", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    const thinkingBlock = { type: "thinking", thinking: "private chain", thinkingSignature: "opaque-provider-payload", redacted: true };
    const message = { role: "assistant", content: [thinkingBlock, { type: "text", text: "visible answer" }] };
    routeService.messagesResponse = { messages: [message], start: 0, total: 1 };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: "/sessions/session-1/messages?limit=20" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        messages: [{ role: "assistant", content: [{ type: "thinking", thinking: "private chain", redacted: true }, { type: "text", text: "visible answer" }] }],
        start: 0,
        total: 1,
      });
      expect(thinkingBlock.thinkingSignature).toBe("opaque-provider-payload");
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("forwards prompt attachments and supports the save-attachments route", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    const attachments = [{ kind: "image", mimeType: "image/png", data: "QUJD", name: "shot.png" }];
    try {
      const promptResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { text: "look", attachments } });
      expect(promptResponse.statusCode).toBe(200);
      expect(routeService.calls.at(-1)).toEqual({ lookup: "session-1", text: "look", attachments });

      const saveResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/attachments", payload: { attachments, folder: "uploads" } });
      expect(saveResponse.statusCode).toBe(200);
      expect(saveResponse.json()).toEqual({ attachments: [{ path: "uploads/shot.png", mimeType: "image/png", size: 3 }] });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("passes cwd when per-session routes include workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      // The route normalizes the request cwd, so the service sees the resolved
      // absolute path (drive-qualified on Windows).
      const requestCwd = resolve("/repo");
      const statusResponse = await routeApp.inject({ method: "GET", url: `/sessions/session-1/status?cwd=${encodeURIComponent(requestCwd)}` });
      const promptResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { cwd: requestCwd, text: "hello" } });

      expect(statusResponse.statusCode).toBe(200);
      expect(promptResponse.statusCode).toBe(200);
      expect(routeService.calls).toEqual([{ id: "session-1", cwd: requestCwd }, { lookup: { id: "session-1", cwd: requestCwd }, text: "hello" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("reloads a session through the reload route, forwarding workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const reloadResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/reload", payload: { cwd: requestCwd } });

      expect(reloadResponse.statusCode).toBe(200);
      expect(reloadResponse.json()).toEqual({ reloaded: true });
      expect(routeService.reloadCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps reload failures to a mutation error status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.reloadError = new Error("Stop current session activity before reloading");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const reloadResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/reload", payload: {} });

      expect(reloadResponse.statusCode).toBe(400);
      expect(reloadResponse.json()).toEqual({ error: "Stop current session activity before reloading" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns the join-time stream snapshot, forwarding workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.streamSnapshotResponse = { seq: 7, partial: { role: "assistant", content: [{ type: "text", text: "partial" }] } };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/stream-snapshot?cwd=${encodeURIComponent(requestCwd)}` });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ seq: 7, partial: { role: "assistant", content: [{ type: "text", text: "partial" }] } });
      expect(routeService.streamSnapshotCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps stream-snapshot lookup failures to 404", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.streamSnapshot = () => Promise.reject(new Error("Session not found"));
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: "/sessions/missing/stream-snapshot" });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("clears a session queue with workspace context and returns fresh status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/clear", payload: { cwd: requestCwd } });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        sessionId: "session-1",
        isStreaming: true,
        isCompacting: false,
        isBashRunning: false,
        pendingMessageCount: 0,
        queuedMessages: [],
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: 0,
      });
      expect(routeService.clearQueueCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("dismisses a session warning with workspace context and returns fresh status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/warnings/dismiss", payload: { cwd: requestCwd, dismissId: "anthropicExtraUsage" } });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ sessionId: "session-1" });
      expect(routeService.dismissWarningCalls).toEqual([{ lookup: { id: "session-1", cwd: requestCwd }, dismissId: "anthropicExtraUsage" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects a warning dismiss without a dismissId", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/warnings/dismiss", payload: {} });

      expect(response.statusCode).toBe(400);
      expect(routeService.dismissWarningCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps archived queue-clear failures to a mutation error without requiring a body", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.clearQueueError = new Error("Archived sessions are read-only. Restore the session to continue.");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/clear" });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "Archived sessions are read-only. Restore the session to continue." });
      expect(routeService.clearQueueCalls).toEqual(["session-1"]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("normalizes cleanup requests for preview and execute routes", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const previewResponse = await routeApp.inject({ method: "POST", url: "/sessions/cleanup/preview", payload: { archiveIdleDays: 30, deleteArchivedDays: null, projectCwds: ["/repo-a", "/repo-a"] } });
      const executeResponse = await routeApp.inject({ method: "POST", url: "/sessions/cleanup", payload: { archiveIdleDays: null, deleteArchivedDays: 7, projectCwds: ["/repo-b"] } });

      expect(previewResponse.statusCode).toBe(200);
      expect(executeResponse.statusCode).toBe(200);
      expect(routeService.cleanupPreviewCalls).toEqual([{ thresholds: { archiveIdleDays: 30 }, projectCwds: ["/repo-a"] }]);
      expect(routeService.cleanupCalls).toEqual([{ thresholds: { deleteArchivedDays: 7 }, projectCwds: ["/repo-b"] }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects invalid cleanup thresholds before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/cleanup", payload: { archiveIdleDays: -1 } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "archiveIdleDays field must be a non-negative integer" });
      expect(routeService.cleanupCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("routes bulk archive and delete requests with normalized session refs", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const archiveResponse = await routeApp.inject({ method: "POST", url: "/sessions/bulk/archive", payload: { sessions: [{ id: "s1", cwd: requestCwd }, { id: "s2" }] } });
      const deleteResponse = await routeApp.inject({ method: "POST", url: "/sessions/bulk/delete-archived", payload: { sessions: [{ id: "s1", cwd: requestCwd }] } });

      expect(archiveResponse.statusCode).toBe(200);
      expect(archiveResponse.json()).toMatchObject({ archived: true, archivedSessionIds: ["s1", "s2"], failures: [] });
      expect(deleteResponse.statusCode).toBe(200);
      expect(deleteResponse.json()).toMatchObject({ deleted: true, deletedSessionIds: ["s1"], failures: [] });
      expect(routeService.bulkArchiveCalls).toEqual([[{ id: "s1", cwd: requestCwd }, { id: "s2" }]]);
      expect(routeService.bulkDeleteCalls).toEqual([[{ id: "s1", cwd: requestCwd }]]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("serves a browser-safe full-history HTML document for a cwd-scoped session", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/export?cwd=${encodeURIComponent(requestCwd)}` });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["content-security-policy"]).toContain("sandbox allow-scripts");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.body).toContain("<title>Full history</title>");
      expect(routeService.historyExportCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("admits a maximum-length reorder session ID and sends an oversized ID to typed validation", async () => {
    const routeApp = Fastify({ logger: false, ...sessionRouteFastifyOptions });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const maximumId = "x".repeat(SESSION_REORDER_SESSION_ID_MAX_LENGTH);
    const reorderBody = {
      cwd: "/repo",
      scope: { kind: "root", cwd: "/repo" },
      pinned: false,
      catalogCwds: ["/repo"],
      orderedSessions: [{ id: maximumId, cwd: "/repo" }],
    };

    try {
      const accepted = await routeApp.inject({
        method: "POST",
        url: `/sessions/${maximumId}/reorder`,
        payload: reorderBody,
      });
      const rejected = await routeApp.inject({
        method: "POST",
        url: `/sessions/${"x".repeat(SESSION_REORDER_SESSION_ID_MAX_LENGTH + 1)}/reorder`,
        payload: reorderBody,
      });

      expect(accepted.statusCode).toBe(200);
      expect(routeService.reorderCalls).toEqual([{
        ref: { id: maximumId, cwd: resolve("/repo") },
        request: {
          cwd: resolve("/repo"),
          scope: { kind: "root", cwd: resolve("/repo") },
          pinned: false,
          catalogCwds: [resolve("/repo")],
          orderedSessions: [{ id: maximumId, cwd: resolve("/repo") }],
        },
      }]);
      expect(rejected.statusCode).toBe(400);
      expect(rejected.body).toContain("sessionId field is too long");
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed reorder requests before calling the service", async () => {
    const routeApp = Fastify({ logger: false, ...sessionRouteFastifyOptions });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    try {
      const validReorderBody = {
        cwd: "/repo",
        scope: { kind: "root", cwd: "/repo" },
        pinned: false,
        catalogCwds: ["/repo"],
        orderedSessions: [
          { id: "s-1", cwd: "/repo" },
          { id: "s-2", cwd: "/repo" },
        ],
      };
      const oversizedId = "x".repeat(SESSION_REORDER_SESSION_ID_MAX_LENGTH + 1);
      const oversizedPath = `/${"x".repeat(SESSION_REORDER_CWD_MAX_LENGTH)}`;
      const oversizedParentPath = `/${"x".repeat(SESSION_REORDER_PARENT_PATH_MAX_LENGTH)}`;
      const malformed: {
        name: string;
        url: string;
        body: Record<string, unknown>;
        expectedError?: string;
      }[] = [
        { name: "empty catalogs", url: "/sessions/s-1/reorder", body: { ...validReorderBody, catalogCwds: [] } },
        { name: "empty order", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [] } },
        { name: "request property", url: "/sessions/s-1/reorder", body: { ...validReorderBody, extra: true } },
        { name: "scope property", url: "/sessions/s-1/reorder", body: { ...validReorderBody, scope: { kind: "root", cwd: "/repo", extra: true } } },
        { name: "ref property", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "s-1", cwd: "/repo", extra: true }] } },
        { name: "pin type", url: "/sessions/s-1/reorder", body: { ...validReorderBody, pinned: "false" } },
        { name: "catalog entry type", url: "/sessions/s-1/reorder", body: { ...validReorderBody, catalogCwds: [1] } },
        { name: "empty ref id", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "", cwd: "/repo" }] } },
        { name: "scope kind", url: "/sessions/s-1/reorder", body: { ...validReorderBody, scope: { kind: "future", cwd: "/repo" } } },
        { name: "empty parent path", url: "/sessions/s-1/reorder", body: { ...validReorderBody, scope: { kind: "children", parentSessionPath: "" } } },
        { name: "normalized catalog duplicate", url: "/sessions/s-1/reorder", body: { ...validReorderBody, catalogCwds: ["/repo", "/repo/."] } },
        { name: "ref duplicate", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "s-1", cwd: "/repo" }, { id: "s-1", cwd: "/repo" }] } },
        { name: "ref outside catalog", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "s-1", cwd: "/other" }] } },
        { name: "target omitted", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "s-2", cwd: "/repo" }] } },
        { name: "catalog limit", url: "/sessions/s-1/reorder", body: { ...validReorderBody, catalogCwds: ["/repo", ...Array.from({ length: SESSION_REORDER_LIMIT }, (_, index) => `/catalog-${String(index)}`)] } },
        { name: "order limit", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "s-1", cwd: "/repo" }, ...Array.from({ length: SESSION_REORDER_LIMIT }, (_, index) => ({ id: `extra-${String(index)}`, cwd: "/repo" }))] } },
        { name: "URL id bound", url: `/sessions/${oversizedId}/reorder`, body: validReorderBody, expectedError: "sessionId field is too long" },
        { name: "top-level CWD bound", url: "/sessions/s-1/reorder", body: { ...validReorderBody, cwd: oversizedPath }, expectedError: "cwd field is too long" },
        { name: "root-scope CWD bound", url: "/sessions/s-1/reorder", body: { ...validReorderBody, scope: { kind: "root", cwd: oversizedPath } }, expectedError: "scope.cwd field is too long" },
        { name: "catalog CWD bound", url: "/sessions/s-1/reorder", body: { ...validReorderBody, catalogCwds: [oversizedPath] }, expectedError: "catalogCwds[0] field is too long" },
        { name: "ref id bound", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: oversizedId, cwd: "/repo" }] }, expectedError: "orderedSessions[0].id field is too long" },
        { name: "ref CWD bound", url: "/sessions/s-1/reorder", body: { ...validReorderBody, orderedSessions: [{ id: "s-1", cwd: oversizedPath }] }, expectedError: "orderedSessions[0].cwd field is too long" },
        { name: "parent path bound", url: "/sessions/s-1/reorder", body: { ...validReorderBody, scope: { kind: "children", parentSessionPath: oversizedParentPath } }, expectedError: "scope.parentSessionPath field is too long" },
      ];

      for (const request of malformed) {
        const response = await routeApp.inject({ method: "POST", url: request.url, payload: request.body });
        expect(response.statusCode, request.name).toBe(400);
        if (request.expectedError !== undefined) expect(response.body).toContain(request.expectedError);
      }
      expect(routeService.reorderCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps reorder domain and write errors to their typed status families", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const body = {
      cwd: "/repo",
      scope: { kind: "root", cwd: "/repo" },
      pinned: false,
      catalogCwds: ["/repo"],
      orderedSessions: [{ id: "s-1", cwd: "/repo" }],
    };
    const failures: [unknown, number][] = [
      [new SessionReorderDomainError("invalid", "invalid reorder"), 400],
      [new SessionReorderDomainError("not-found", "missing session"), 404],
      [new SessionReorderDomainError("conflict", "stale reorder"), 409],
      [new Error("write failed"), 500],
    ];
    try {
      for (const [error, statusCode] of failures) {
        routeService.reorderError = error;
        const response = await routeApp.inject({ method: "POST", url: "/sessions/s-1/reorder", payload: body });
        expect(response.statusCode).toBe(statusCode);
        expect(response.json()).toEqual({ error: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("normalizes a canonical child reorder request and forwards it once", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    try {
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/s-1/reorder",
        payload: {
          cwd: "/repo/./",
          scope: { kind: "children", parentSessionPath: "/sessions/parent.jsonl" },
          pinned: false,
          catalogCwds: ["/repo/./", "/feature/"],
          orderedSessions: [
            { id: "s-2", cwd: "/feature/" },
            { id: "s-1", cwd: "/repo/./" },
          ],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(routeService.reorderCalls).toEqual([{
        ref: { id: "s-1", cwd: resolve("/repo") },
        request: {
          cwd: resolve("/repo"),
          scope: { kind: "children", parentSessionPath: "/sessions/parent.jsonl" },
          pinned: false,
          catalogCwds: [resolve("/repo"), resolve("/feature")],
          orderedSessions: [
            { id: "s-2", cwd: resolve("/feature") },
            { id: "s-1", cwd: resolve("/repo") },
          ],
        },
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed bulk mutation bodies before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/bulk/archive", payload: { sessions: [{ cwd: "/repo" }] } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "id field must be a string" });
      expect(routeService.bulkArchiveCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });
});

class CapturingRouteSessionService implements SessionRouteService {
  readonly calls: unknown[] = [];
  readonly reloadCalls: SessionRouteLookup[] = [];
  readonly clearQueueCalls: SessionRouteLookup[] = [];
  readonly dismissWarningCalls: { lookup: SessionRouteLookup; dismissId: string }[] = [];
  readonly notificationInboxCalls: SessionRef[] = [];
  readonly acknowledgeUnreadCalls: { sessionId: string; request: SessionUnreadAcknowledgeRequest }[] = [];
  readonly unreadCatalogResponse: SessionUnreadCatalogSnapshot = { catalogId: "catalog-test", catalogRevision: 1, sessions: [] };
  readonly dismissNotificationCalls: { ref: SessionRef; request: Omit<SessionNotificationDismissRequest, "cwd"> }[] = [];
  readonly dismissAllNotificationCalls: { ref: SessionRef; request: Omit<SessionNotificationDismissAllRequest, "cwd"> }[] = [];
  dismissWarningError: Error | undefined;
  unreadError: Error | undefined;
  messagesResponse: unknown[] | MessagePage = [];
  streamSnapshotResponse: SessionStreamSnapshot = { seq: 0, partial: null };
  readonly streamSnapshotCalls: SessionRouteLookup[] = [];
  readonly systemPromptCalls: SessionRouteLookup[] = [];
  sessionLinksResponse: SessionLinksResponse = {
    contractVersion: 1,
    sessionId: "full-session-id",
    cwd: "/canonical/session/root",
    seq: 17,
    readRevision: 1,
    messageCount: 2,
    links: [],
    truncated: false,
    oldestScannedIndex: 0,
  };
  sessionLinks(): Promise<SessionLinksResponse> { return Promise.resolve(this.sessionLinksResponse); }
  sessionLocator(): Promise<SessionLocatorResponse> { return Promise.resolve({ contractVersion: 1, sessionId: "full-session-id", cwd: "/canonical/session/root" }); }

  readonly skillResourcesCalls: SessionRouteLookup[] = [];
  skillResourcesResponse: SessionSkillResourcesResponse = {
    sessionId: "session-1",
    runtimeGeneration: 0,
    runtimeStatus: "absent",
    ready: false,
    skills: [],
  };
  skillResourcesError: Error | undefined;
  skillResources(lookup: SessionRouteLookup): Promise<SessionSkillResourcesResponse> {
    this.skillResourcesCalls.push(lookup);
    if (this.skillResourcesError !== undefined) return Promise.reject(this.skillResourcesError);
    return Promise.resolve(this.skillResourcesResponse);
  }

  extensionEntriesResponse: SessionExtensionEntry[] = [];
  readonly extensionEntriesCalls: SessionRouteLookup[] = [];
  readonly cleanupPreviewCalls: NormalizedSessionCleanupRequest[] = [];
  readonly cleanupCalls: NormalizedSessionCleanupRequest[] = [];
  readonly bulkArchiveCalls: SessionBulkMutationRef[][] = [];
  readonly bulkDeleteCalls: SessionBulkMutationRef[][] = [];
  readonly navigateTreeCalls: { lookup: SessionRouteLookup; request: SessionTreeNavigateRequest }[] = [];
  readonly editFromHereCalls: { lookup: SessionRouteLookup; entryId: string }[] = [];
  readonly forkFromHereCalls: { lookup: SessionRouteLookup; entryId: string }[] = [];
  readonly reorderCalls: { ref: SessionRouteRef; request: SessionReorderRequest }[] = [];
  reorderError: unknown = undefined;
  readonly historyExportCalls: SessionRouteLookup[] = [];
  reloadError: Error | undefined;
  clearQueueError: Error | undefined;
  readonly startCalls: { cwd: string; options?: SessionStartOptions }[] = [];
  readonly modelPolicyCalls: SessionRouteLookup[] = [];
  readonly setModelPolicyCalls: { lookup: SessionRouteLookup; update: SessionModelPolicyUpdate }[] = [];
  readonly rememberCurrentModelPolicyCalls: SessionRouteLookup[] = [];
  readonly rememberedPreference: StarterModelPolicyPreference = {
    mode: "tiered",
    exact: {
      model: { provider: "openai", id: "org/gpt" },
      thinkingLevel: "high",
    },
    tier: "advanced",
  };
  setModelPolicyError: Error | undefined;
  rememberCurrentModelPolicyError: Error | undefined;


  cleanupPreview(request: NormalizedSessionCleanupRequest): Promise<SessionCleanupPreviewResponse> {
    this.cleanupPreviewCalls.push(request);
    return Promise.resolve({ generatedAt: "2026-06-25T00:00:00.000Z", thresholds: request.thresholds, projects: [], totals: { archiveCount: 0, deleteCount: 0 } });
  }

  cleanup(request: NormalizedSessionCleanupRequest): Promise<SessionCleanupExecuteResponse> {
    this.cleanupCalls.push(request);
    return Promise.resolve({ generatedAt: "2026-06-25T00:00:00.000Z", thresholds: request.thresholds, projects: [], totals: { archiveCount: 0, deleteCount: 0 }, archivedSessionIds: [], deletedSessionIds: [] });
  }

  forceCleanupCalls = 0;

  forceCleanup(): Promise<SessionCleanupExecuteResponse> {
    this.forceCleanupCalls += 1;
    return Promise.resolve({ generatedAt: "2026-06-25T00:00:00.000Z", thresholds: {}, projects: [], totals: { archiveCount: 0, deleteCount: 0 }, archivedSessionIds: [], deletedSessionIds: [] });
  }

  archiveMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkArchiveResponse> {
    this.bulkArchiveCalls.push([...refs]);
    return Promise.resolve({ archived: true, archivedSessionIds: refs.map((ref) => ref.id), failures: [], generatedAt: "2026-06-25T00:00:00.000Z" });
  }

  deleteArchivedMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkDeleteArchivedResponse> {
    this.bulkDeleteCalls.push([...refs]);
    return Promise.resolve({ deleted: true, deletedSessionIds: refs.map((ref) => ref.id), failures: [], generatedAt: "2026-06-25T00:00:00.000Z" });
  }

  reload(lookup: SessionRouteLookup): Promise<void> {
    this.reloadCalls.push(lookup);
    if (this.reloadError !== undefined) return Promise.reject(this.reloadError);
    return Promise.resolve();
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }

  notificationCatalog() {
    return { daemonInstanceId: "daemon-test", catalogRevision: 0, sessions: [] };
  }

  unreadCatalog(): Promise<SessionUnreadCatalogSnapshot> {
    return this.unreadError === undefined
      ? Promise.resolve(this.unreadCatalogResponse)
      : Promise.reject(this.unreadError);
  }

  acknowledgeUnread(sessionId: string, request: SessionUnreadAcknowledgeRequest): Promise<SessionUnreadCatalogSnapshot> {
    this.acknowledgeUnreadCalls.push({ sessionId, request });
    return this.unreadError === undefined
      ? Promise.resolve(this.unreadCatalogResponse)
      : Promise.reject(this.unreadError);
  }

  notificationInbox(ref: SessionRef): SessionNotificationInboxSnapshot {
    this.notificationInboxCalls.push(ref);
    return notificationSnapshot(ref);
  }

  dismissNotification(ref: SessionRef, request: Omit<SessionNotificationDismissRequest, "cwd">): SessionNotificationInboxSnapshot {
    this.dismissNotificationCalls.push({ ref, request });
    return notificationSnapshot(ref);
  }

  dismissAllNotifications(ref: SessionRef, request: Omit<SessionNotificationDismissAllRequest, "cwd">): SessionNotificationInboxSnapshot {
    this.dismissAllNotificationCalls.push({ ref, request });
    return notificationSnapshot(ref);
  }

  list(): never { throw unusedRouteMethod("list"); }

  start(cwd: string, options?: SessionStartOptions): Promise<SessionInfo> {
    this.startCalls.push(options === undefined ? { cwd } : { cwd, options });
    return Promise.resolve(pinnedSessionInfo({ id: "started", cwd }));
  }

  modelPolicy(lookup: SessionRouteLookup): Promise<SessionModelPolicyResponse> {
    this.modelPolicyCalls.push(lookup);
    return Promise.resolve(modelPolicyResponse(sessionIdFromLookup(lookup)));
  }

  rememberCurrentModelPolicy(lookup: SessionRouteLookup): Promise<StarterModelPolicyPreference> {
    this.rememberCurrentModelPolicyCalls.push(lookup);
    if (this.rememberCurrentModelPolicyError !== undefined) {
      return Promise.reject(this.rememberCurrentModelPolicyError);
    }
    return Promise.resolve(this.rememberedPreference);
  }

  setModelPolicy(lookup: SessionRouteLookup, update: SessionModelPolicyUpdate): Promise<SessionModelPolicyResponse> {
    this.setModelPolicyCalls.push({ lookup, update });
    if (this.setModelPolicyError !== undefined) return Promise.reject(this.setModelPolicyError);
    return Promise.resolve(modelPolicyResponse(sessionIdFromLookup(lookup)));
  }

  dismissWarning(lookup: SessionRouteLookup, dismissId: string): Promise<SessionStatus> {
    this.dismissWarningCalls.push({ lookup, dismissId });
    if (this.dismissWarningError !== undefined) return Promise.reject(this.dismissWarningError);
    return Promise.resolve({
      sessionId: sessionIdFromLookup(lookup),
      isStreaming: false,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    });
  }

  clearQueue(lookup: SessionRouteLookup): Promise<SessionStatus> {
    this.clearQueueCalls.push(lookup);
    if (this.clearQueueError !== undefined) return Promise.reject(this.clearQueueError);
    return Promise.resolve({
      sessionId: sessionIdFromLookup(lookup),
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    });
  }

  messages(): Promise<unknown[] | MessagePage> {
    return Promise.resolve(this.messagesResponse);
  }

  exportHistory(lookup: SessionRouteLookup): Promise<string> {
    this.historyExportCalls.push(lookup);
    return Promise.resolve("<!doctype html><title>Full history</title>");
  }

  status(lookup: SessionRouteLookup) {
    this.calls.push(lookup);
    return Promise.resolve({
      sessionId: sessionIdFromLookup(lookup),
      isStreaming: false,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    });
  }

  streamSnapshot(lookup: SessionRouteLookup): Promise<SessionStreamSnapshot> {
    this.streamSnapshotCalls.push(lookup);
    return Promise.resolve(this.streamSnapshotResponse);
  }

  systemPrompt(lookup: SessionRouteLookup): Promise<{ systemPrompt?: string }> {
    this.systemPromptCalls.push(lookup);
    return Promise.resolve({ systemPrompt: "Use the project conventions." });
  }

  extensionEntries(lookup: SessionRouteLookup): Promise<{ entries: SessionExtensionEntry[]; seq: number; readRevision: number }> {
    this.extensionEntriesCalls.push(lookup);
    return Promise.resolve({ entries: this.extensionEntriesResponse, seq: 7, readRevision: 1 });
  }

  availableModels(): Promise<[]> { return Promise.resolve([]); }
  setModel(): never { throw unusedRouteMethod("setModel"); }
  cycleModel(): never { throw unusedRouteMethod("cycleModel"); }
  availableThinkingLevels(): Promise<[]> { return Promise.resolve([]); }
  setThinkingLevel(): never { throw unusedRouteMethod("setThinkingLevel"); }
  cycleThinkingLevel(): never { throw unusedRouteMethod("cycleThinkingLevel"); }
  commands(): Promise<[]> { return Promise.resolve([]); }

  prompt(lookup: SessionRouteLookup, text: unknown, _streamingBehavior?: unknown, attachments?: unknown): Promise<void> {
    this.calls.push(attachments === undefined ? { lookup, text } : { lookup, text, attachments });
    return Promise.resolve();
  }

  saveAttachments(_lookup: SessionRouteLookup, attachments: unknown, folder?: string) {
    const list = Array.isArray(attachments) ? attachments : [];
    return Promise.resolve(list.map((attachment: { mimeType: string; data: string; name?: string }) => ({
      path: `${folder ?? ".pi-webui/attachments"}/${attachment.name ?? "file.png"}`,
      mimeType: attachment.mimeType,
      size: Buffer.from(attachment.data, "base64").byteLength,
    })));
  }

  shell(): never { throw unusedRouteMethod("shell"); }
  runCommand(): never { throw unusedRouteMethod("runCommand"); }
  respondToCommand(): never { throw unusedRouteMethod("respondToCommand"); }
  navigateTree(lookup: SessionRouteLookup, request: SessionTreeNavigateRequest): Promise<SessionTreeNavigateResult> {
    this.navigateTreeCalls.push({ lookup, request });
    return Promise.resolve({ cancelled: false, editorText: "edit this" });
  }
  editFromHere(lookup: SessionRouteLookup, entryId: string): Promise<SessionTreeNavigateResult> {
    this.editFromHereCalls.push({ lookup, entryId });
    return Promise.resolve({ cancelled: false });
  }
  forkFromHere(lookup: SessionRouteLookup, entryId: string): Promise<SessionMessageForkResult> {
    this.forkFromHereCalls.push({ lookup, entryId });
    return Promise.resolve({ cancelled: false, session: pinnedSessionInfo(lookup) });
  }
  abort(): never { throw unusedRouteMethod("abort"); }
  stop(): never { throw unusedRouteMethod("stop"); }
  archive(): never { throw unusedRouteMethod("archive"); }
  archiveTree(): never { throw unusedRouteMethod("archiveTree"); }
  restore(): never { throw unusedRouteMethod("restore"); }
  deleteArchived(): never { throw unusedRouteMethod("deleteArchived"); }


  reorder(ref: SessionRouteRef, request: SessionReorderRequest): Promise<SessionReorderResponse> {
    this.reorderCalls.push({ ref, request });
    if (this.reorderError !== undefined) {
      const error = this.reorderError;
      return Promise.reject(error instanceof Error ? error : new Error("Unknown reorder test error"));
    }
    return Promise.resolve({
      orderedSessions: request.orderedSessions.map((entry, manualOrder) => ({
        ...entry,
        manualOrder,
      })),
    });
  }

  detachParent(): never { throw unusedRouteMethod("detachParent"); }

  pin(lookup: SessionRouteLookup) {
    this.calls.push({ pin: lookup });
    return Promise.resolve(pinnedSessionInfo(lookup));
  }

  unpin(lookup: SessionRouteLookup) {
    this.calls.push({ unpin: lookup });
    return Promise.resolve({ ...pinnedSessionInfo(lookup), pinned: false });
  }
}

function modelPolicyResponse(sessionId: string): SessionModelPolicyResponse {
  return {
    contractVersion: 1,
    policy: {
      mode: "tiered",
      tier: "advanced",
      exact: { model: { provider: "openai", id: "org/gpt" }, thinkingLevel: "high" },
    },
    session: {
      sessionId,
      isStreaming: false,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    },
  };
}

function pinnedSessionInfo(lookup: SessionRouteLookup): SessionInfo {
  return {
    id: sessionIdFromLookup(lookup),
    path: `/sessions/${sessionIdFromLookup(lookup)}.jsonl`,
    cwd: "/repo",
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-06-01T00:00:00.000Z",
    messageCount: 1,
    firstMessage: "Hello",
    pinned: true,
  };
}

class RejectingSessionManager implements PiSessionManagerGateway {
  readonly calls = { create: 0, list: 0, listAll: 0, open: 0 };

  list() {
    this.calls.list += 1;
    return Promise.resolve([]);
  }

  create(): never {
    this.calls.create += 1;
    throw new Error("Session manager should not create sessions for invalid prompt payloads");
  }

  listAll() {
    this.calls.listAll += 1;
    return Promise.resolve([]);
  }

  open(): never {
    this.calls.open += 1;
    throw new Error("Session manager should not open sessions for invalid prompt payloads");
  }
}

function notificationSnapshot(ref: SessionRef): SessionNotificationInboxSnapshot {
  return {
    daemonInstanceId: "daemon-test",
    catalogRevision: 0,
    summary: { sessionId: ref.id, cwd: ref.cwd, inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
    notifications: [],
    dismissThrough: { order: 0, overflowWatermark: 0 },
  };
}

function sessionIdFromLookup(lookup: SessionRouteLookup): string {
  return typeof lookup === "string" ? lookup : lookup.id;
}

function unusedRouteMethod(name: string): Error {
  return new Error(`Route test did not expect ${name} to be called`);
}

function serverUrl(instance: FastifyInstance): string {
  const address = instance.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected TCP server address");
  return `ws://127.0.0.1:${String(address.port)}`;
}

function nextMessage(socket: WebSocket): Promise<string> {
  return new Promise((resolve) => {
    socket.once("message", (data) => { resolve(rawDataToString(data)); });
  });
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return data.toString("utf8");
}
