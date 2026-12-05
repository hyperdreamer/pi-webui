import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PiPackagePluginsConfigService } from "./piPackagePluginsConfigService.js";
import { registerPiPackagePluginsConfigRoutes } from "./piPackagePluginsConfigRoutes.js";
import { PiPackageMutationUncoordinatedError } from "./piPackageService.js";
import { SkillCatalogMutationUnknownError } from "./skills/skillCatalogInvalidationOutbox.js";

let app: FastifyInstance;
let service: PiPackagePluginsConfigService;
let list: ReturnType<typeof vi.fn>;
let mutate: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const response = { packages: [], totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 }, diagnostics: [] };
  const nextList = vi.fn<PiPackagePluginsConfigService["list"]>(() => Promise.resolve(response));
  const nextMutate = vi.fn<PiPackagePluginsConfigService["mutate"]>(() => Promise.resolve(response));
  list = nextList;
  mutate = nextMutate;
  service = { list: nextList, mutate: nextMutate };
  app = Fastify({ logger: false });
  registerPiPackagePluginsConfigRoutes(app, service);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe("registerPiPackagePluginsConfigRoutes", () => {
  it.each([undefined, "", " ", "relative", 42, ["/workspace"]])("rejects malformed mutation cwd %j", async (cwd) => {
    const response = await app.inject({ method: "POST", url: "/api/package-plugins", payload: { cwd, action: "install", source: "npm:tools" } });
    expect(response.statusCode).toBe(400);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("normalizes the workspace before forwarding", async () => {
    await app.inject({ method: "GET", url: "/api/package-plugins?cwd=%2Fworkspace%2Fchild%2F.." });
    await app.inject({ method: "POST", url: "/api/package-plugins", payload: { cwd: "/workspace/child/..", action: "update" } });
    expect(list).toHaveBeenCalledWith("/workspace");
    expect(mutate).toHaveBeenCalledWith({ cwd: "/workspace", action: "update", scope: "global" });
  });

  it.each([
    { error: new Error("original manager error"), status: 500, fields: {} },
    { error: new Error("shape failed"), status: 500, fields: {} },
    { error: new SkillCatalogMutationUnknownError("mutation-2"), status: 503, fields: { code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "mutation-2", retryable: true } },
    { error: new PiPackageMutationUncoordinatedError(), status: 503, fields: { code: "SKILLS_PACKAGE_MUTATION_UNCOORDINATED", retryable: false } },
  ])("preserves $error.message at the HTTP boundary", async ({ error, status, fields }) => {
    mutate.mockRejectedValueOnce(error);
    const response = await app.inject({ method: "POST", url: "/api/package-plugins", payload: { cwd: "/workspace", action: "update" } });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ error: error.message, ...fields });
  });
  it("reads workspace package plugins and sends each source action to the service", async () => {
    const listed = await app.inject({ method: "GET", url: "/api/package-plugins?cwd=%2Frepo%20one" });
    const changed = await app.inject({
      method: "POST",
      url: "/api/package-plugins",
      payload: { action: "disable", source: "npm:@acme/tools", scope: "global", cwd: "/repo one" },
    });

    expect([listed.statusCode, changed.statusCode]).toEqual([200, 200]);
    expect(list).toHaveBeenCalledWith("/repo one");
    expect(mutate).toHaveBeenCalledWith({
      action: "disable",
      source: "npm:@acme/tools",
      scope: "global",
      cwd: "/repo one",
    });
  });

  it("rejects malformed workspace and action requests before calling the service", async () => {
    const missingCwd = await app.inject({ method: "GET", url: "/api/package-plugins" });
    const invalidAction = await app.inject({
      method: "POST",
      url: "/api/package-plugins",
      payload: { action: "publish", cwd: "/repo" },
    });

    expect(missingCwd.statusCode).toBe(400);
    expect(missingCwd.json()).toEqual({ error: "cwd is required" });
    expect(invalidAction.statusCode).toBe(400);
    expect(invalidAction.json()).toEqual({ error: "Unsupported Pi package plugin action: publish" });
    expect(list).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });
});
