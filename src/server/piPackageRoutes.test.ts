import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { piPackagesApi } from "../client/src/api/clients.js";
import { ActiveAgentProfileAccessError } from "./activeAgentProfileProvider.js";
import { PiPackageMutationUncoordinatedError, type PiPackageService } from "./piPackageService.js";
import { SkillCatalogMutationUnknownError } from "./skills/skillCatalogInvalidationOutbox.js";
import { registerPiPackageRoutes } from "./piPackageRoutes.js";

let app: FastifyInstance;
const packages = [{ source: "npm:tools", scope: "user" as const, filtered: false }];
const service = {
  list: vi.fn<PiPackageService["list"]>(), install: vi.fn<PiPackageService["install"]>(),
  remove: vi.fn<PiPackageService["remove"]>(), update: vi.fn<PiPackageService["update"]>(),
};
beforeEach(async () => {
  vi.resetAllMocks();
  service.list.mockResolvedValue({ packages });
  service.install.mockImplementation((_cwd, source) => Promise.resolve({ action: "install", source, packages }));
  service.remove.mockImplementation((_cwd, source, scope = "user") => Promise.resolve({ action: "remove", source, scope, removed: true, packages }));
  service.update.mockImplementation((_cwd, source) => Promise.resolve({ action: "update", ...(source === undefined ? {} : { source }), packages }));
  app = Fastify({ logger: false });
  registerPiPackageRoutes(app, service);
  registerPiPackageRoutes(app, service, "/api/machines/local");
  registerPiPackageRoutes(app, service, "/api/machines/:machineId");
  await app.ready();
});
afterEach(async () => { vi.unstubAllGlobals(); await app.close(); });

describe("registerPiPackageRoutes", () => {
  it.each([undefined, "local", "remote a"])("carries the browser workspace through every request for machine %s", async (machineId) => {
    const cwd = "/workspace with spaces/雪";
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/" });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const request = new URL(url);
      const response = await app.inject({
        method: init?.method === "POST" ? "POST" : "GET",
        url: request.pathname.replace("/nested", "") + request.search,
        ...(typeof init?.body === "string" ? { payload: init.body, headers: { "content-type": "application/json" } } : {}),
      });
      return new Response(response.payload, { status: response.statusCode, headers: { "content-type": "application/json" } });
    });
    await piPackagesApi.packages(cwd, machineId);
    await piPackagesApi.install(cwd, "npm:tools", machineId);
    await piPackagesApi.remove(cwd, "npm:tools", "project", machineId);
    await piPackagesApi.update(cwd, "npm:tools", machineId);
    await piPackagesApi.update(cwd, undefined, machineId);
    expect(service.list).toHaveBeenCalledExactlyOnceWith(cwd);
    expect(service.install).toHaveBeenCalledExactlyOnceWith(cwd, "npm:tools");
    expect(service.remove).toHaveBeenCalledExactlyOnceWith(cwd, "npm:tools", "project");
    expect(service.update.mock.calls).toEqual([[cwd, "npm:tools"], [cwd]]);
  });

  it.each(["/api", "/api/machines/local"])("normalizes the workspace across all package routes at %s", async (prefix) => {
    const listed = await app.inject({ method: "GET", url: `${prefix}/pi-packages?cwd=%2Fworkspace%2Fchild%2F..` });
    const installed = await app.inject({ method: "POST", url: `${prefix}/pi-packages/install`, payload: { cwd: "/workspace/child/..", source: " npm:tools " } });
    const removed = await app.inject({ method: "POST", url: `${prefix}/pi-packages/remove`, payload: { cwd: "/workspace", source: "npm:tools", scope: "project" } });
    const updated = await app.inject({ method: "POST", url: `${prefix}/pi-packages/update`, payload: { cwd: "/workspace" } });
    const oneUpdated = await app.inject({ method: "POST", url: `${prefix}/pi-packages/update`, payload: { cwd: "/workspace", source: " npm:tools " } });
    expect([listed, installed, removed, updated, oneUpdated].map((response) => response.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(service.list).toHaveBeenCalledWith("/workspace");
    expect(service.install).toHaveBeenCalledWith("/workspace", "npm:tools");
    expect(service.remove).toHaveBeenCalledWith("/workspace", "npm:tools", "project");
    expect(service.update).toHaveBeenNthCalledWith(1, "/workspace");
    expect(service.update).toHaveBeenNthCalledWith(2, "/workspace", "npm:tools");
  });

  it.each([undefined, "", "  ", "relative", 42, ["/workspace"]])("rejects malformed cwd %j on every route", async (cwd) => {
    const query = cwd === undefined ? "" : Array.isArray(cwd)
      ? "?cwd=%2Ffirst&cwd=%2Fsecond"
      : `?cwd=${encodeURIComponent(String(cwd))}`;
    const listed = await app.inject({ method: "GET", url: `/api/pi-packages${query}` });
    expect(listed.statusCode).toBe(400);
    for (const action of ["install", "remove", "update"] as const) {
      const response = await app.inject({ method: "POST", url: `/api/pi-packages/${action}`, payload: { cwd, source: "npm:tools" } });
      expect(response.statusCode).toBe(400);
      expect(service[action]).not.toHaveBeenCalled();
    }
  });

  it.each([
    { action: "install", body: { scope: "project", source: "npm:tools" }, error: "Pi package install scope is not supported; installs use Pi's default package location" },
    { action: "install", body: {}, error: "Pi package source must be a non-empty string" },
    { action: "remove", body: { source: " " }, error: "Pi package source must be a non-empty string" },
    { action: "remove", body: { source: "npm:tools", scope: "temporary" }, error: "Pi package scope must be \"user\" or \"project\"" },
    { action: "update", body: { source: "" }, error: "Pi package source must be a non-empty string" },
  ])("preserves validation errors for $action", async ({ action, body, error }) => {
    const response = await app.inject({ method: "POST", url: `/api/pi-packages/${action}`, payload: { cwd: "/workspace", ...body } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error });
  });

  it.each([
    { error: new Error("original manager error"), status: 500, fields: {} },
    { error: new Error("shape failed"), status: 500, fields: {} },
    { error: new ActiveAgentProfileAccessError({ status: "unavailable", error: "offline" }), status: 503, fields: {} },
    { error: new SkillCatalogMutationUnknownError("mutation-1"), status: 503, fields: { code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "mutation-1", retryable: true } },
    { error: new PiPackageMutationUncoordinatedError(), status: 503, fields: { code: "SKILLS_PACKAGE_MUTATION_UNCOORDINATED", retryable: false } },
  ])("serializes $error.message with status $status", async ({ error, status, fields }) => {
    service.install.mockRejectedValueOnce(error);
    const response = await app.inject({ method: "POST", url: "/api/pi-packages/install", payload: { cwd: "/workspace", source: "npm:tools" } });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ error: error.message, ...fields });
  });
});
