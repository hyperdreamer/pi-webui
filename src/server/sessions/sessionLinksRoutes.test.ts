import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { FEDERATED_HTTP_ROUTES } from "../../shared/federatedRoutes.js";
import { SessionEventHub } from "../realtime/sessionEventHub.js";
import { registerSessionRoutes } from "./sessionRoutes.js";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, testModelRuntime } from "./piSessionService.testSupport.js";

function routeFixture() {
  const hub = new CapturingSessionEventHub();
  hub.setSeq("full-session-id", 17);
  const branch = [
    { type: "message", id: "m1", message: { role: "assistant", content: "one" } },
    { type: "message", id: "m2", message: { role: "assistant", content: "two" } },
  ];
  const fake = fakeRuntime("full-session-id", {
    sessionManager: fakeSessionManager("/canonical/session/root", {
      getSessionId: () => "full-session-id",
      getBranch: () => branch,
    }),
  });
  const service = new PiSessionService(hub, {
    agentDir: "/tmp/pi-webui-test-agent",
    modelRuntime: testModelRuntime,
    createAgentRuntime: runtimeCreator(fake.runtime),
    sessionManager: sessionGateway([sessionRecord("full-session-id", "/repo")]),
    heartbeatIntervalMs: 60_000,
  });
  const app = Fastify({ logger: false });
  registerSessionRoutes(app, service, new SessionEventHub());
  return { app, service };
}

describe("session link and locator routes", () => {
  it("validates cwd, maps identity errors, and returns canonical session data", async () => {
    const { app, service } = routeFixture();
    const response = await app.inject({ method: "GET", url: "/sessions/full-session-id/links?cwd=%2Frepo" });
    expect(response.json()).toEqual({
      contractVersion: 1,
      sessionId: "full-session-id",
      cwd: "/canonical/session/root",
      seq: 17,
      readRevision: 1,
      messageCount: 2,
      links: [],
      truncated: false,
      oldestScannedIndex: 0,
    });
    expect(response.statusCode).toBe(200);
    for (const route of ["links", "locator"] as const) {
      const malformed = { error: { code: "malformed", message: "Exactly one non-empty cwd query parameter is required." } };
      expect(await app.inject({ method: "GET", url: `/sessions/full-session-id/${route}` })).toMatchObject({ statusCode: 400, body: JSON.stringify(malformed) });
      expect(await app.inject({ method: "GET", url: `/sessions/full-session-id/${route}?cwd=%2Frepo&cwd=%2Frepo` })).toMatchObject({ statusCode: 400, body: JSON.stringify(malformed) });
      expect(await app.inject({ method: "GET", url: `/sessions/full-session-id/${route}?cwd=relative` })).toMatchObject({
        statusCode: 400,
        body: JSON.stringify({ error: { code: "malformed", message: "cwd must be an absolute path" } }),
      });
    }
    expect((await app.inject({ method: "GET", url: "/sessions/missing/locator?cwd=%2Frepo" })).json()).toEqual({ error: { code: "not-found", message: "The session was not found." } });

    const prefixResponse = await app.inject({ method: "GET", url: "/sessions/full/locator?cwd=%2Frepo" });
    expect(prefixResponse.statusCode).toBe(409);
    expect(prefixResponse.json()).toEqual({ error: { code: "session-mismatch", message: "The requested session identity did not match." } });
    expect((await app.inject({ method: "GET", url: "/sessions/full-session-id/locator?cwd=%2Frepo" })).json()).toEqual({ contractVersion: 1, sessionId: "full-session-id", cwd: "/canonical/session/root" });

    await app.close();
    await service.dispose();
  });

  it("publishes the two federated daemon routes", () => {
    expect(FEDERATED_HTTP_ROUTES).toEqual(expect.arrayContaining([
      { method: "GET", path: "/sessions/:sessionId/links" },
      { method: "GET", path: "/sessions/:sessionId/locator" },
    ]));
  });
});
