import { request as httpRequest, type ClientRequest } from "node:http";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveAgentProfileDescriptor } from "../../shared/apiTypes.js";
import { registerSkillsConfigRoutes } from "./skillsConfigRoutes.js";
import { SkillsCatalogSupersededError, SkillsConfigService } from "./skillsConfigService.js";

const apps: FastifyInstance[] = [];
const profile: ActiveAgentProfileDescriptor = {
  schemaVersion: 1,
  revision: `sha256:${"a".repeat(64)}`,
  command: "pi",
  dir: "/agent",
  sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
};

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function requestSkills(port: number, cwd: string): { request: ClientRequest; response: Promise<{ statusCode: number; body: string }> } {
  let resolveResponse!: (value: { statusCode: number; body: string }) => void;
  let rejectResponse!: (error: unknown) => void;
  const response = new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });
  const client = httpRequest({ host: "127.0.0.1", port, path: `/skills?${new URLSearchParams({ cwd })}` }, (incoming) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => { chunks.push(chunk); });
    incoming.once("end", () => {
      resolveResponse({ statusCode: incoming.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
    });
    incoming.once("error", rejectResponse);
  });
  client.once("error", rejectResponse);
  client.end();
  return { request: client, response };
}

function createService(): SkillsConfigService {
  return new SkillsConfigService({
    agentDir: profile.dir,
    profileIdentity: profile,
    generationStore: {
      current: () => Promise.resolve(0),
      advanceDirectMutation: () => Promise.resolve(1),
      acknowledge: (request) => Promise.resolve({
        acknowledged: true,
        mutationId: request.mutationId,
        catalogGeneration: 7,
      }),
    },
    checkedSettingsAdapter: {
      flushChecked: () => Promise.resolve(),
      observeChecked: (scope, cwd) => Promise.resolve({
        configurationScope: scope,
        cwd,
        configurationDigest: "b".repeat(64),
        observedAt: "2026-11-25T12:00:00.000Z",
      }),
    },
    loadSkills: () => Promise.resolve([]),
  });
}

function createApp(service: SkillsConfigService): FastifyInstance {
  const app = Fastify();
  registerSkillsConfigRoutes(app, service);
  apps.push(app);
  return app;
}

describe("skills config routes", () => {
  it("maps a displaced catalog waiter to retryable HTTP 503", async () => {
    const service = createService();
    vi.spyOn(service, "list").mockRejectedValue(new SkillsCatalogSupersededError());
    const app = createApp(service);

    const response = await app.inject({ method: "GET", url: "/skills?cwd=%2Frepo" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: "SKILLS_CATALOG_SUPERSEDED", retryable: true });
  });

  it("returns catalog-generation acknowledgements and preserves typed conflicts", async () => {
    const service = createService();
    const acknowledge = vi.spyOn(service, "acknowledgeCatalogInvalidation").mockResolvedValue({
      acknowledged: true,
      mutationId: "mutation-1",
      catalogGeneration: 7,
    });
    const app = createApp(service);

    const accepted = await app.inject({
      method: "POST",
      url: "/skills/catalog-generation",
      payload: { mutationId: "mutation-1" },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ acknowledged: true, mutationId: "mutation-1", catalogGeneration: 7 });

    acknowledge.mockResolvedValueOnce({
      acknowledged: false,
      mutationId: "mutation-1",
      pending: true,
      retryable: true,
      code: "SKILLS_CATALOG_MUTATION_PENDING",
    });
    const pending = await app.inject({
      method: "POST",
      url: "/skills/catalog-generation",
      payload: { mutationId: "mutation-1" },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({ acknowledged: false, code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });

    acknowledge.mockRejectedValueOnce(Object.assign(new Error("evidence is stale"), {
      statusCode: 409,
      code: "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE",
      retryable: true,
    }));
    const stale = await app.inject({
      method: "POST",
      url: "/skills/catalog-generation",
      payload: { mutationId: "mutation-1" },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE", retryable: true });

    acknowledge.mockRejectedValueOnce(Object.assign(new Error("persistence is uncertain"), {
      statusCode: 503,
      code: "SKILLS_CATALOG_GENERATION_PERSIST_FAILED",
      retryable: true,
    }));
    const persistenceFailure = await app.inject({
      method: "POST",
      url: "/skills/catalog-generation",
      payload: { mutationId: "mutation-1" },
    });
    expect(persistenceFailure.statusCode).toBe(503);
    expect(persistenceFailure.json()).toMatchObject({ code: "SKILLS_CATALOG_GENERATION_PERSIST_FAILED", retryable: true });

    acknowledge.mockRejectedValueOnce(Object.assign(new Error("identity conflict"), {
      statusCode: 409,
      code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT",
    }));
    const conflict = await app.inject({
      method: "POST",
      url: "/skills/catalog-generation",
      payload: { mutationId: "mutation-1" },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
  });

  it("removes an aborted route waiter without affecting another waiter for the same pending key", async () => {
    const active = deferred<never[]>();
    const pending = deferred<never[]>();
    const loadSkills = vi.fn((cwd: string) => cwd === "/active" ? active.promise : pending.promise);
    const current = vi.fn(() => Promise.resolve(0));
    const service = new SkillsConfigService({
      agentDir: profile.dir,
      profileIdentity: profile,
      generationStore: {
        current,
        advanceDirectMutation: () => Promise.resolve(1),
        acknowledge: (request) => Promise.resolve({ acknowledged: true, mutationId: request.mutationId, catalogGeneration: 7 }),
      },
      checkedSettingsAdapter: {
        flushChecked: () => Promise.resolve(),
        observeChecked: (scope, cwd) => Promise.resolve({
          configurationScope: scope,
          cwd,
          configurationDigest: "b".repeat(64),
          observedAt: "2026-11-25T12:00:00.000Z",
        }),
      },
      loadSkills,
    });
    const app = createApp(service);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const port = Number(new URL(address).port);
    const activeRequest = requestSkills(port, "/active");
    await vi.waitFor(() => { expect(current).toHaveBeenCalledTimes(1); });
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledTimes(1); });
    const abortedWaiter = requestSkills(port, "/pending");
    await vi.waitFor(() => { expect(current).toHaveBeenCalledTimes(2); });
    abortedWaiter.request.destroy();
    await expect(abortedWaiter.response).rejects.toMatchObject({ code: "ECONNRESET" });

    const remainingWaiter = requestSkills(port, "/pending");
    await vi.waitFor(() => { expect(current).toHaveBeenCalledTimes(3); });
    active.resolve([]);
    await expect(activeRequest.response).resolves.toMatchObject({ statusCode: 200, body: JSON.stringify({ skills: [] }) });
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledTimes(2); });
    pending.resolve([]);
    await expect(remainingWaiter.response).resolves.toMatchObject({ statusCode: 200, body: JSON.stringify({ skills: [] }) });
  });
});
