import { mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActiveAgentProfileDescriptor,
  PiPackagePluginsResponse,
  PiPackagesResponse,
  PiWebUiConfigResponse,
  SkillCatalogInvalidationRequest,
  SkillCatalogInvalidationResponse,
  SkillCatalogMutationIdentity,
} from "../../shared/apiTypes.js";
import Fastify, { type FastifyInstance } from "fastify";
import { registerPiPackageRoutes } from "../piPackageRoutes.js";
import { registerPiPackagePluginsConfigRoutes } from "../piPackagePluginsConfigRoutes.js";
import { buildApp } from "../app.js";
import type { PiWebUiConfigService } from "../configRoutes.js";
import { createFakeSpeechInputSettingsService } from "../app.testSupport.js";
import type { CheckedSettingsAdapterContract } from "./checkedSettingsAdapter.js";
import { SkillCatalogInvalidationOutbox } from "./skillCatalogInvalidationOutbox.js";
import { FileCatalogGenerationStore } from "./skillCatalogGenerationStore.js";
import type { ActiveAgentProfileProvider } from "../activeAgentProfileProvider.js";
import type { PiPackagePluginsConfigService } from "../piPackagePluginsConfigService.js";
import type { PiPackageService } from "../piPackageService.js";
import type {
  SkillCatalogInvalidationDrainFilter,
  SkillCatalogInvalidationOutboxContract,
  SkillCatalogInvalidationRecordInspection,
} from "./skillCatalogInvalidationOutbox.js";
import type { CatalogGenerationStore } from "./skillCatalogGenerationStore.js";
import type { SessionProxyDaemon } from "../sessiond/sessionProxyRoutes.js";
import type { HostSpeech } from "../tts/hostSpeech.js";

const cwd = "/workspace";
const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const profile: ActiveAgentProfileDescriptor = {
  schemaVersion: 1,
  revision: `sha256:${"a".repeat(64)}`,
  command: "pi",
  dir: "/agent",
  sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

async function createDataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "skill-catalog-invalidation-integration-"));
  temporaryDirectories.push(directory);
  return directory;
}

function packageIdentity(mutationId: string): SkillCatalogMutationIdentity {
  return {
    mutationId,
    profileIdentity: profile,
    packageIdentity: { kind: "pi-package", id: "npm:@acme/tools", scope: "project" },
    operation: "pi-package-install",
    cwd,
    configurationScope: "project",
  };
}

function mutation(state: SkillCatalogInvalidationRecordInspection["state"]): SkillCatalogInvalidationRecordInspection {
  return {
    mutationId: "mutation-1",
    state,
    configurationScope: "project",
    cwd,
    invocationStartedAt: "2026-11-24T12:00:00.000Z",
  };
}

function profileProvider(current: () => ActiveAgentProfileDescriptor): ActiveAgentProfileProvider {
  return { getActiveAgentProfile: () => Promise.resolve({ status: "available", profile: current() }) };
}

function configService(): PiWebUiConfigService {
  const response: PiWebUiConfigResponse = {
    path: "/tmp/pi-webui-test-config.json",
    exists: false,
    config: {},
    effectiveConfig: {},
    envOverrides: {
      host: false,
      port: false,
      allowedHosts: false,
      spawnSessions: false,
      subsessions: false,
      agentCommand: false,
      agentDir: false,
      agentSessionDir: false,
      sessiondUrl: false,
    },
  };
  return {
    read: () => Promise.resolve(response),
    write: () => Promise.resolve(response),
    update: () => Promise.resolve(response),
  };
}

function hostSpeech(): HostSpeech {
  return {
    status: () => Promise.resolve({ available: false, voices: [] }),
    speak: (request) => Promise.resolve({ runId: request.runId, outcome: "ended" }),
    stop: (runId) => Promise.resolve({ runId, outcome: "canceled" }),
    close: () => Promise.resolve(),
  };
}

function sessionDaemon(request: SessionProxyDaemon["request"]): SessionProxyDaemon {
  return {
    request,
    connectWebSocket: () => { throw new Error("WebSocket is not configured in this test"); },
  };
}

function packagesService(list: () => Promise<PiPackagesResponse>): PiPackageService {
  return {
    list: () => list(),
    install: () => Promise.reject(new Error("not used")),
    remove: () => Promise.reject(new Error("not used")),
    update: () => Promise.reject(new Error("not used")),
  };
}

function pluginsService(list: () => Promise<PiPackagePluginsResponse>): PiPackagePluginsConfigService {
  return {
    list: () => list(),
    mutate: () => Promise.reject(new Error("not used")),
  };
}

function generationStore(generation: () => number): CatalogGenerationStore {
  return {
    current: () => Promise.resolve(generation()),
    advanceDirectMutation: () => Promise.reject(new Error("not used")),
    acknowledge: () => Promise.reject(new Error("not used")),
  };
}

function checkedSettings(
  digest: () => string,
  observations: { scope: "global" | "project"; cwd: string; agentDir: string }[] = [],
): CheckedSettingsAdapterContract {
  return {
    flushChecked: () => Promise.resolve(),
    observeChecked: (configurationScope, observedCwd, agentDir) => {
      observations.push({ scope: configurationScope, cwd: observedCwd, agentDir });
      return Promise.resolve({
        configurationScope,
        cwd: observedCwd,
        configurationDigest: digest(),
        observedAt: new Date().toISOString(),
      });
    },
  };
}

async function readStoredRecords(dataDir: string): Promise<{
  identity: SkillCatalogMutationIdentity;
  invocationStartedAt: string;
  evidenceRevision: number;
}[]> {
  const envelopePath = join(dataDir, "skill-catalog-invalidation-outbox.json");
  const parsed: unknown = JSON.parse(await readFile(envelopePath, "utf8"));
  const recordsValue = isRecord(parsed) ? parsed["records"] : undefined;
  if (!Array.isArray(recordsValue)) throw new Error("skill catalog outbox envelope has no records");
  return recordsValue.map((value: unknown) => {
    if (!isRecord(value)) throw new Error("skill catalog outbox record is invalid");
    const identity = parseStoredMutationIdentity(value["identity"]);
    const invocationStartedAt = value["invocationStartedAt"];
    const evidence = value["commitEvidence"];
    const evidenceRevision = isRecord(evidence) ? evidence["evidenceRevision"] : undefined;
    if (typeof invocationStartedAt !== "string" || typeof evidenceRevision !== "number") {
      throw new Error("skill catalog outbox evidence is invalid");
    }
    return { identity, invocationStartedAt, evidenceRevision };
  });
}

function parseStoredMutationIdentity(value: unknown): SkillCatalogMutationIdentity {
  if (!isRecord(value)) throw new Error("skill catalog mutation identity is invalid");
  const profileValue = value["profileIdentity"];
  const packageValue = value["packageIdentity"];
  if (!isRecord(profileValue) || !isRecord(packageValue)) throw new Error("skill catalog mutation identity is invalid");
  const sessionDirEnvKeysValue = profileValue["sessionDirEnvKeys"];
  if (!Array.isArray(sessionDirEnvKeysValue) || !sessionDirEnvKeysValue.every((key: unknown) => typeof key === "string")) {
    throw new Error("skill catalog profile identity is invalid");
  }
  if (profileValue["schemaVersion"] !== 1
    || typeof profileValue["revision"] !== "string"
    || typeof profileValue["command"] !== "string"
    || typeof profileValue["dir"] !== "string") throw new Error("skill catalog profile identity is invalid");
  const packageKind = packageValue["kind"];
  const packageId = packageValue["id"];
  const packageScope = packageValue["scope"];
  if ((packageKind !== "skill" && packageKind !== "pi-package") || typeof packageId !== "string"
    || (packageScope !== undefined && packageScope !== "global" && packageScope !== "project" && packageScope !== "user")) {
    throw new Error("skill catalog package identity is invalid");
  }
  const operationValue = value["operation"];
  const operations: SkillCatalogMutationIdentity["operation"][] = [
    "skill-install", "skill-update", "skill-toggle", "pi-package-install", "pi-package-remove",
    "pi-package-update", "pi-package-enable", "pi-package-disable",
  ];
  const operation = operations.find((candidate) => candidate === operationValue);
  if (operation === undefined
    || typeof value["mutationId"] !== "string"
    || typeof value["cwd"] !== "string"
    || (value["configurationScope"] !== "global" && value["configurationScope"] !== "project")) {
    throw new Error("skill catalog mutation identity is invalid");
  }
  return {
    mutationId: value["mutationId"],
    profileIdentity: {
      schemaVersion: 1,
      revision: profileValue["revision"],
      command: profileValue["command"],
      dir: profileValue["dir"],
      sessionDirEnvKeys: sessionDirEnvKeysValue,
    },
    packageIdentity: {
      kind: packageKind,
      id: packageId,
      ...(packageScope === undefined ? {} : { scope: packageScope }),
    },
    operation,
    cwd: value["cwd"],
    configurationScope: value["configurationScope"],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function outboxStore(
  records: () => SkillCatalogInvalidationRecordInspection[],
  drain: (profile: ActiveAgentProfileDescriptor, filter?: SkillCatalogInvalidationDrainFilter) => Promise<void>,
): SkillCatalogInvalidationOutboxContract {
  return {
    executeMutation: () => Promise.reject(new Error("not used")),
    listMutations: () => Promise.resolve(records()),
    withCatalogReadPublication: (verify) => verify(),
    hasUnresolvedMutations: () => Promise.resolve(records().some((record) => record.state === "INVOKING" || record.state === "FLUSHED" || record.state === "UNKNOWN_COMMITTED")),
    drain: (activeProfile, filter) => drain(activeProfile, filter),
    dispose: () => undefined,
  };
}

async function createApp(options: {
  daemon: SessionProxyDaemon;
  outbox: SkillCatalogInvalidationOutboxContract;
  generation: CatalogGenerationStore;
  profile?: ActiveAgentProfileDescriptor;
  packages?: PiPackageService;
  plugins?: PiPackagePluginsConfigService;
  activeAgentProfileProvider?: ActiveAgentProfileProvider;
}): Promise<FastifyInstance> {
  const app = await buildApp({
    sessionDaemon: options.daemon,
    agentProfileProvider: options.activeAgentProfileProvider ?? profileProvider(() => options.profile ?? profile),
    skillCatalogInvalidationOutbox: options.outbox,
    catalogGenerationStore: options.generation,
    piPackages: options.packages ?? packagesService(() => Promise.resolve({ packages: [] })),
    piPackagePlugins: options.plugins ?? pluginsService(() => Promise.resolve({ packages: [], totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 }, diagnostics: [] })),
    config: configService(),
    speechInputSettings: createFakeSpeechInputSettingsService(),
    clientDist: false,
    logger: false,
    hostSpeech: hostSpeech(),
  });
  return app;
}

describe("gateway skill catalog invalidation composition", () => {
  it.each([
    { failure: "preparation publication", failingRename: 1, expectedInvocations: 0, expectedStates: [] },
    { failure: "invocation fence publication", failingRename: 2, expectedInvocations: 0, expectedStates: ["NOT_STARTED"] },
    { failure: "FLUSHED publication", failingRename: 3, expectedInvocations: 1, expectedStates: ["INVOKING"] },
    { failure: "acknowledged record removal", failingRename: 4, expectedInvocations: 1, expectedStates: ["FLUSHED"] },
  ])("serializes $failure failures identically through both package route families", async ({ failingRename, expectedInvocations, expectedStates }) => {
    const responses: Record<string, unknown>[] = [];
    for (const route of ["pi-packages/install", "package-plugins"]) {
      const dataDir = await createDataDir();
      let renames = 0;
      const mutate = vi.fn(() => Promise.resolve());
      const acknowledge = vi.fn(({ mutationId }: SkillCatalogInvalidationRequest) => Promise.resolve({
        acknowledged: true as const,
        mutationId,
        catalogGeneration: 1,
      }));
      const outbox = new SkillCatalogInvalidationOutbox({
        dataDir,
        checkedSettingsAdapter: checkedSettings(() => "b".repeat(64)),
        acknowledge,
        fileOperations: {
          rename: async (from, to) => {
            renames += 1;
            if (renames === failingRename) throw new Error("outbox publication failed");
            await rename(from, to);
          },
        },
        scheduleRetry: (callback) => setTimeout(callback, 60_000),
      });
      const executeMutation = () => outbox.executeMutation({ identity: packageIdentity("persistence-failure"), mutate });
      const routeApp = Fastify({ logger: false });
      const pluginsResponse: PiPackagePluginsResponse = {
        packages: [], totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 }, diagnostics: [],
      };
      registerPiPackageRoutes(routeApp, {
        ...packagesService(() => Promise.resolve({ packages: [] })),
        install: async () => {
          await executeMutation();
          return { action: "install", packages: [] };
        },
      });
      registerPiPackagePluginsConfigRoutes(routeApp, {
        ...pluginsService(() => Promise.resolve(pluginsResponse)),
        mutate: async () => {
          await executeMutation();
          return pluginsResponse;
        },
      });

      try {
        const response = await routeApp.inject({
          method: "POST", url: `/api/${route}`, payload: { cwd, source: "npm:@acme/tools", action: "install" },
        });

        expect(mutate).toHaveBeenCalledTimes(expectedInvocations);
        expect(acknowledge).toHaveBeenCalledTimes(failingRename === 4 ? 1 : 0);
        expect((await outbox.listMutations(profile)).map((record) => record.state)).toEqual(expectedStates);
        expect(response.statusCode).toBe(503);
        const body = response.json<Record<string, unknown>>();
        const errorMessage: unknown = expect.any(String);
        expect(body).toEqual({
          error: errorMessage,
          code: expectedInvocations === 0 ? "SKILLS_CATALOG_OUTBOX_PERSIST_FAILED" : "PI_PACKAGE_MUTATION_UNKNOWN",
          ...(expectedInvocations === 0 ? {} : { mutationId: "persistence-failure" }),
          retryable: true,
        });
        responses.push(body);
      } finally {
        outbox.dispose();
        await routeApp.close();
      }
    }
    expect(responses[1]).toEqual(responses[0]);
  });

  it.each([
    ["INVOKING", "SKILLS_CATALOG_MUTATION_PENDING"],
    ["FLUSHED", "SKILLS_CATALOG_MUTATION_PENDING"],
    ["UNKNOWN_COMMITTED", "PI_PACKAGE_MUTATION_UNKNOWN"],
  ] as const)("blocks all three catalog routes behind applicable %s invalidations", async (state, code) => {
    const records = [mutation(state)];
    const daemonRequest = vi.fn<SessionProxyDaemon["request"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: [{ name: "stale" }] }),
    }));
    const app = await createApp({
      daemon: sessionDaemon(daemonRequest),
      outbox: outboxStore(() => records, () => Promise.resolve()),
      generation: generationStore(() => 1),
    });

    try {
      const responses = await Promise.all([
        app.inject({ method: "GET", url: `/api/skills?cwd=${encodeURIComponent(cwd)}` }),
        app.inject({ method: "GET", url: `/api/pi-packages?cwd=${encodeURIComponent(cwd)}` }),
        app.inject({ method: "GET", url: `/api/package-plugins?cwd=${encodeURIComponent(cwd)}` }),
      ]);

      expect(responses.map((response) => response.statusCode)).toEqual([503, 503, 503]);
      expect(responses.map((response) => response.json<Record<string, unknown>>())).toEqual([
        expect.objectContaining({ code, retryable: true }),
        expect.objectContaining({ code, retryable: true }),
        expect.objectContaining({ code, retryable: true }),
      ]);
      expect(daemonRequest).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each(["skills", "pi-packages", "package-plugins"] as const)(
    "rechecks the generation after the final invalidation inspection for %s",
    async (route) => {
      let generation = 0;
      let listMutationsCalls = 0;
      const outbox = outboxStore(() => [], () => Promise.resolve());
      const racingOutbox: SkillCatalogInvalidationOutboxContract = {
        ...outbox,
        listMutations: () => {
          listMutationsCalls += 1;
          if (listMutationsCalls === 2) generation += 1;
          return Promise.resolve([]);
        },
      };
      const app = await createApp({
        daemon: sessionDaemon(() => Promise.resolve({
          statusCode: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ skills: [] }),
        })),
        outbox: racingOutbox,
        generation: generationStore(() => generation),
        packages: packagesService(() => Promise.resolve({ packages: [] })),
        plugins: pluginsService(() => Promise.resolve({
          packages: [],
          totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 },
          diagnostics: [],
        })),
      });

      try {
        const routeUrl = route === "skills"
          ? `/api/skills?cwd=${encodeURIComponent(cwd)}`
          : `/api/${route}?cwd=${encodeURIComponent(cwd)}`;
        const response = await app.inject({ method: "GET", url: routeUrl });

        expect(response.statusCode).toBe(503);
        expect(response.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });
        expect(listMutationsCalls).toBe(2);
      } finally {
        await app.close();
      }
    },
  );

  it.each(["skills", "pi-packages", "package-plugins"] as const)(
    "fences %s when INVOKING is durably published after the final outbox snapshot without a generation advance",
    async (route) => {
      const dataDir = await createDataDir();
      const prepared = deferred<undefined>();
      const releasePreparation = deferred<undefined>();
      const mutationStarted = deferred<undefined>();
      const releaseMutation = deferred<undefined>();
      let directorySyncs = 0;
      let catalogLoaded = false;
      let finalOutboxSnapshotTaken = false;
      let invocationResumed = false;
      const acknowledge = vi.fn(({ mutationId }: SkillCatalogInvalidationRequest) => Promise.resolve({
        acknowledged: true as const,
        mutationId,
        catalogGeneration: 1,
      }));
      const outbox = new SkillCatalogInvalidationOutbox({
        dataDir,
        checkedSettingsAdapter: checkedSettings(() => "b".repeat(64)),
        acknowledge,
        fileOperations: {
          open: async (path, flags, mode) => {
            const handle = await open(path, flags, mode);
            return {
              writeFile: (data, encoding) => handle.writeFile(data, encoding),
              close: () => handle.close(),
              sync: async () => {
                await handle.sync();
                if (path !== dataDir) return;
                directorySyncs += 1;
                if (directorySyncs !== 1) return;
                prepared.resolve(undefined);
                await releasePreparation.promise;
              },
            };
          },
        },
      });
      const listMutations = outbox.listMutations.bind(outbox);
      vi.spyOn(outbox, "listMutations").mockImplementation(async (activeProfile) => {
        const records = await listMutations(activeProfile);
        if (catalogLoaded) finalOutboxSnapshotTaken = true;
        return records;
      });
      const mutate = vi.fn(async () => {
        mutationStarted.resolve(undefined);
        await releaseMutation.promise;
        return "installed";
      });
      const mutationResult = outbox.executeMutation({ identity: packageIdentity("late-invocation"), mutate });
      await prepared.promise;
      const generations: CatalogGenerationStore = {
        ...generationStore(() => 0),
        current: async () => {
          if (finalOutboxSnapshotTaken && !invocationResumed) {
            invocationResumed = true;
            // The preceding outbox inspection captured NOT_STARTED. Let the
            // durable invocation finish while the final generation read waits.
            releasePreparation.resolve(undefined);
            await mutationStarted.promise;
          }
          return 0;
        },
      };
      const app = await createApp({
        daemon: sessionDaemon(() => {
          catalogLoaded = true;
          return Promise.resolve({
            statusCode: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ skills: [{ name: "stale" }] }),
          });
        }),
        outbox,
        generation: generations,
        packages: packagesService(() => {
          catalogLoaded = true;
          return Promise.resolve({ packages: [{ source: "npm:stale", scope: "project", filtered: false }] });
        }),
        plugins: pluginsService(() => {
          catalogLoaded = true;
          return Promise.resolve({
            packages: [],
            totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 },
            diagnostics: [],
          });
        }),
      });

      try {
        const response = await app.inject({ method: "GET", url: `/api/${route}?cwd=${encodeURIComponent(cwd)}` });

        expect(await outbox.listMutations(profile)).toMatchObject([{ mutationId: "late-invocation", state: "INVOKING" }]);
        expect(await generations.current(profile)).toBe(0);
        expect(acknowledge).not.toHaveBeenCalled();
        expect(mutate).toHaveBeenCalledOnce();
        expect(response.statusCode).toBe(503);
        expect(response.json()).toMatchObject({
          code: "SKILLS_CATALOG_MUTATION_PENDING",
          mutationId: "late-invocation",
          retryable: true,
        });
      } finally {
        releasePreparation.resolve(undefined);
        releaseMutation.resolve(undefined);
        await mutationResult;
        await app.close();
      }
    },
  );

  it("recovers the only NOT_STARTED record at startup without a catalog request", async () => {
    const dataDir = await createDataDir();
    await writeFile(join(dataDir, "skill-catalog-invalidation-outbox.json"), JSON.stringify({
      schemaVersion: 1,
      records: [{ identity: packageIdentity("startup-not-started"), state: { kind: "PREPARED", invocationState: "NOT_STARTED" } }],
    }), "utf8");
    const acknowledge = vi.fn(() => Promise.reject(new Error("a NOT_STARTED mutation must not be acknowledged")));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(() => "b".repeat(64)),
      acknowledge,
    });
    expect(await outbox.listMutations(profile)).toMatchObject([{ mutationId: "startup-not-started", state: "NOT_STARTED" }]);
    const app = await createApp({
      daemon: sessionDaemon(() => Promise.resolve({ statusCode: 200, headers: {}, body: "{}" })),
      outbox,
      generation: generationStore(() => 0),
    });

    try {
      await vi.waitFor(async () => {
        expect(await outbox.listMutations(profile)).toEqual([{
          mutationId: "startup-not-started", state: "ABANDONED_BEFORE_MUTATION", configurationScope: "project", cwd,
        }]);
      });
      expect(acknowledge).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("drains unresolved records at startup and again after a daemon reconnect", async () => {
    const drain = vi.fn<() => Promise<undefined>>()
      .mockRejectedValueOnce(new Error("sessiond unavailable during startup"))
      .mockResolvedValue(undefined);
    const records = [mutation("FLUSHED")];
    const daemonRequest = vi.fn<SessionProxyDaemon["request"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    }));
    const app = await createApp({
      daemon: sessionDaemon(daemonRequest),
      outbox: outboxStore(() => records, drain),
      generation: generationStore(() => 1),
    });

    try {
      await vi.waitFor(() => { expect(drain).toHaveBeenCalledOnce(); });
      const response = await app.inject({ method: "GET", url: "/api/sessiond/health" });
      expect(response.statusCode).toBe(200);
      expect(drain).toHaveBeenCalledTimes(2);
      expect(daemonRequest).toHaveBeenCalledWith("GET", "/health", undefined, undefined);
    } finally {
      await app.close();
    }
  });

  it("retries startup recovery after the initial active-profile lookup fails", async () => {
    const dataDir = await createDataDir();
    vi.stubEnv("PI_WEBUI_DATA_DIR", dataDir);
    const gatewayDigest = "b".repeat(64);
    let settingsOwnerDigest = "c".repeat(64);
    const gatewaySettings = checkedSettings(() => gatewayDigest);
    const sessiondSettings = checkedSettings(() => settingsOwnerDigest);
    const generations = new FileCatalogGenerationStore({ dataDir, checkedSettingsAdapter: sessiondSettings });
    const acknowledgements: SkillCatalogInvalidationRequest[] = [];
    const acknowledgementStarted = deferred<undefined>();
    const releaseAcknowledgement = deferred<undefined>();
    const initialGateway = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: gatewaySettings,
      acknowledge: () => Promise.reject(new Error("sessiond unavailable")),
      scheduleRetry: (callback) => setTimeout(callback, 60_000),
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));
    await expect(initialGateway.executeMutation({ identity: packageIdentity("startup-recovery"), mutate })).rejects.toMatchObject({
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "startup-recovery",
      retryable: true,
    });
    initialGateway.dispose();

    let profileLookups = 0;
    const provider: ActiveAgentProfileProvider = {
      getActiveAgentProfile: () => {
        profileLookups += 1;
        if (profileLookups === 1) return Promise.resolve({ status: "unavailable", error: "sessiond is starting" });
        settingsOwnerDigest = gatewayDigest;
        return Promise.resolve({ status: "available", profile });
      },
    };
    const daemon = sessionDaemon(() => Promise.resolve({ statusCode: 200, headers: {}, body: "{}" }));
    daemon.acknowledgeSkillCatalogMutation = async (request) => {
      acknowledgements.push(structuredClone(request));
      acknowledgementStarted.resolve(undefined);
      await releaseAcknowledgement.promise;
      return await generations.acknowledge(request);
    };

    const app = await buildApp({
      sessionDaemon: daemon,
      agentProfileProvider: provider,
      checkedSettingsAdapter: gatewaySettings,
      catalogGenerationStore: generations,
      config: configService(),
      speechInputSettings: createFakeSpeechInputSettingsService(),
      clientDist: false,
      logger: false,
      hostSpeech: hostSpeech(),
    });

    try {
      await acknowledgementStarted.promise;
      expect(acknowledgements).toHaveLength(1);
      expect(await generations.current(profile)).toBe(0);
      expect(await readStoredRecords(dataDir)).toHaveLength(1);

      releaseAcknowledgement.resolve(undefined);
      await vi.waitFor(async () => {
        expect(await generations.current(profile)).toBe(1);
        expect(await readStoredRecords(dataDir)).toEqual([]);
      }, { timeout: 2_500, interval: 25 });
      expect(profileLookups).toBeGreaterThanOrEqual(2);
      expect(mutate).toHaveBeenCalledOnce();
    } finally {
      releaseAcknowledgement.resolve(undefined);
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("does not hold unrelated catalog or session responses behind reconnect recovery", async () => {
    const records = [
      { ...mutation("FLUSHED"), cwd: "/other-workspace" },
    ];
    const recoveryStarted = deferred<undefined>();
    const releaseRecovery = deferred<undefined>();
    let allowRecovery = false;
    const drain = vi.fn(() => {
      recoveryStarted.resolve(undefined);
      return releaseRecovery.promise;
    });
    const baseOutbox = outboxStore(() => records, drain);
    const outbox: SkillCatalogInvalidationOutboxContract = {
      ...baseOutbox,
      hasUnresolvedMutations: () => Promise.resolve(allowRecovery),
    };
    const daemonRequest = vi.fn<SessionProxyDaemon["request"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    }));
    const app = await createApp({
      daemon: sessionDaemon(daemonRequest),
      outbox,
      generation: generationStore(() => 1),
    });

    try {
      allowRecovery = true;
      const catalog = app.inject({ method: "GET", url: `/api/skills?cwd=${encodeURIComponent(cwd)}` });
      const sessions = app.inject({ method: "GET", url: `/api/sessions?cwd=${encodeURIComponent(cwd)}` });
      await recoveryStarted.promise;
      const completed = await Promise.race([
        Promise.all([catalog, sessions]).then(() => true),
        new Promise<boolean>((resolve) => { setTimeout(() => { resolve(false); }, 100); }),
      ]);

      expect(completed).toBe(true);
      expect((await catalog).statusCode).toBe(200);
      expect((await sessions).statusCode).toBe(200);
    } finally {
      releaseRecovery.resolve(undefined);
      await app.close();
    }
  });

  it("blocks a workspace catalog behind a global mutation recorded for a different cwd", async () => {
    const globalMutation = {
      ...mutation("FLUSHED"),
      cwd: "/another-workspace",
      configurationScope: "global" as const,
    };
    const daemonRequest = vi.fn<SessionProxyDaemon["request"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: [] }),
    }));
    const app = await createApp({
      daemon: sessionDaemon(daemonRequest),
      outbox: outboxStore(() => [globalMutation], () => Promise.resolve()),
      generation: generationStore(() => 1),
    });

    try {
      const response = await app.inject({ method: "GET", url: `/api/skills?cwd=${encodeURIComponent(cwd)}` });
      expect(response.statusCode).toBe(503);
      expect(response.json<Record<string, unknown>>()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });
      expect(daemonRequest).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("allows catalog reads while a matching record is still NOT_STARTED", async () => {
    const daemonRequest = vi.fn<SessionProxyDaemon["request"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: [{ name: "current" }] }),
    }));
    const app = await createApp({
      daemon: sessionDaemon(daemonRequest),
      outbox: outboxStore(() => [mutation("NOT_STARTED")], () => Promise.resolve()),
      generation: generationStore(() => 1),
    });

    try {
      const response = await app.inject({ method: "GET", url: `/api/skills?cwd=${encodeURIComponent(cwd)}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ skills: [{ name: "current" }] });
      expect(daemonRequest).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("does not block catalog reads for a different project's pending mutation", async () => {
    const otherWorkspace = { ...mutation("FLUSHED"), cwd: "/different-workspace" };
    const drain = vi.fn(() => Promise.resolve());
    const daemonRequest = vi.fn<SessionProxyDaemon["request"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: [] }),
    }));
    const app = await createApp({
      daemon: sessionDaemon(daemonRequest),
      outbox: outboxStore(() => [otherWorkspace], drain),
      generation: generationStore(() => 1),
    });

    try {
      const response = await app.inject({ method: "GET", url: `/api/skills?cwd=${encodeURIComponent(cwd)}` });
      expect(response.statusCode).toBe(200);
      expect(daemonRequest).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("fences a skills read admitted with NOT_STARTED when the record enters INVOKING", async () => {
    const records = [mutation("NOT_STARTED")];
    const requestStarted = deferred<undefined>();
    const daemonResponse = deferred<{ statusCode: number; headers: Record<string, string>; body: string }>();
    const app = await createApp({
      daemon: sessionDaemon(async () => {
        requestStarted.resolve(undefined);
        return await daemonResponse.promise;
      }),
      outbox: outboxStore(() => records, () => Promise.resolve()),
      generation: generationStore(() => 1),
    });

    try {
      const read = app.inject({ method: "GET", url: `/api/skills?cwd=${encodeURIComponent(cwd)}` });
      await requestStarted.promise;
      records[0] = mutation("INVOKING");
      daemonResponse.resolve({
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ skills: [{ name: "stale" }] }),
      });

      const response = await read;
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });
    } finally {
      await app.close();
    }
  });

  it("publishes a later package catalog after acknowledgement advances the generation", async () => {
    let records: SkillCatalogInvalidationRecordInspection[] = [mutation("FLUSHED")];
    let generation = 1;
    const app = await createApp({
      daemon: sessionDaemon(() => Promise.resolve({ statusCode: 200, headers: {}, body: "{}" })),
      outbox: outboxStore(() => records, () => {
        records = [];
        generation += 1;
        return Promise.resolve();
      }),
      generation: generationStore(() => generation),
      packages: packagesService(() => Promise.resolve({ packages: [{ source: "npm:changed", scope: "user", filtered: false }] })),
    });

    try {
      const response = await app.inject({ method: "GET", url: `/api/pi-packages?cwd=${encodeURIComponent(cwd)}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ packages: [{ source: "npm:changed", scope: "user", filtered: false }] });
    } finally {
      await app.close();
    }
  });

  it("rejects a package catalog result when the shared generation changes while it loads", async () => {
    let generation = 1;
    const loaded = deferred<PiPackagesResponse>();
    const listStarted = deferred<undefined>();
    const app = await createApp({
      daemon: sessionDaemon(() => Promise.resolve({ statusCode: 200, headers: {}, body: "{}" })),
      outbox: outboxStore(() => [], () => Promise.resolve()),
      generation: generationStore(() => generation),
      packages: packagesService(() => {
        listStarted.resolve(undefined);
        return loaded.promise;
      }),
    });

    try {
      const read = app.inject({ method: "GET", url: `/api/pi-packages?cwd=${encodeURIComponent(cwd)}` });
      await listStarted.promise;
      generation = 2;
      loaded.resolve({ packages: [{ source: "npm:stale", scope: "user", filtered: false }] });

      const response = await read;
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });
    } finally {
      await app.close();
    }
  });

  it("does not publish a package catalog when the active profile changes during the read", async () => {
    let currentProfile = profile;
    const loaded = deferred<PiPackagesResponse>();
    const listStarted = deferred<undefined>();
    const app = await createApp({
      daemon: sessionDaemon(() => Promise.resolve({ statusCode: 200, headers: {}, body: "{}" })),
      outbox: outboxStore(() => [], () => Promise.resolve()),
      generation: generationStore(() => 1),
      activeAgentProfileProvider: profileProvider(() => currentProfile),
      packages: packagesService(() => {
        listStarted.resolve(undefined);
        return loaded.promise;
      }),
    });

    try {
      const read = app.inject({ method: "GET", url: `/api/pi-packages?cwd=${encodeURIComponent(cwd)}` });
      await listStarted.promise;
      currentProfile = { ...profile, revision: `sha256:${"b".repeat(64)}` };
      loaded.resolve({ packages: [{ source: "npm:stale", scope: "user", filtered: false }] });

      const response = await read;
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });
    } finally {
      await app.close();
    }
  });

  it("fences a package catalog read after a direct skill mutation advances the shared generation", async () => {
    let generation = 1;
    const loaded = deferred<PiPackagesResponse>();
    const listStarted = deferred<undefined>();
    const generations: CatalogGenerationStore = {
      current: () => Promise.resolve(generation),
      advanceDirectMutation: () => {
        generation += 1;
        return Promise.resolve(generation);
      },
      acknowledge: () => Promise.reject(new Error("not used")),
    };
    const app = await createApp({
      daemon: sessionDaemon(() => Promise.resolve({ statusCode: 200, headers: {}, body: "{}" })),
      outbox: outboxStore(() => [], () => Promise.resolve()),
      generation: generations,
      packages: packagesService(() => {
        listStarted.resolve(undefined);
        return loaded.promise;
      }),
    });

    try {
      const read = app.inject({ method: "GET", url: `/api/pi-packages?cwd=${encodeURIComponent(cwd)}` });
      await listStarted.promise;
      await generations.advanceDirectMutation(profile);
      loaded.resolve({ packages: [{ source: "npm:stale", scope: "user", filtered: false }] });

      const response = await read;
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "SKILLS_CATALOG_MUTATION_PENDING", retryable: true });
    } finally {
      await app.close();
    }
  });

  it("recovers a digest-mismatch pending record after restart without replaying its package mutation", async () => {
    const dataDir = await createDataDir();
    const gatewayDigest = "b".repeat(64);
    let settingsOwnerDigest = "c".repeat(64);
    const gatewayObservations: { scope: "global" | "project"; cwd: string; agentDir: string }[] = [];
    const gatewaySettings = checkedSettings(() => gatewayDigest, gatewayObservations);
    const sessiondSettings = checkedSettings(() => settingsOwnerDigest);
    const generations = new FileCatalogGenerationStore({ dataDir, checkedSettingsAdapter: sessiondSettings });
    const acknowledgements: SkillCatalogInvalidationRequest[] = [];
    const acknowledge = async (request: SkillCatalogInvalidationRequest): Promise<SkillCatalogInvalidationResponse> => {
      acknowledgements.push(structuredClone(request));
      return await generations.acknowledge(request);
    };
    const scheduleRetry = (callback: () => void) => setTimeout(callback, 60_000);
    const firstGateway = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: gatewaySettings,
      acknowledge,
      scheduleRetry,
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));

    try {
      await expect(firstGateway.executeMutation({ identity: packageIdentity("digest-mismatch"), mutate })).rejects.toMatchObject({
        code: "PI_PACKAGE_MUTATION_UNKNOWN",
        mutationId: "digest-mismatch",
        retryable: true,
      });
      expect(await generations.current(profile)).toBe(0);
      expect(mutate).toHaveBeenCalledOnce();
      const durableBeforeRestart = await readStoredRecords(dataDir);
      expect(durableBeforeRestart).toHaveLength(1);
      const first = durableBeforeRestart[0];
      if (first === undefined) throw new Error("pending outbox record was not persisted");
      expect(first.identity).toEqual(packageIdentity("digest-mismatch"));
      expect(typeof first.invocationStartedAt).toBe("string");
      expect(first.evidenceRevision).toBe(2);
      firstGateway.dispose();

      settingsOwnerDigest = gatewayDigest;
      const restartedGateway = new SkillCatalogInvalidationOutbox({
        dataDir,
        checkedSettingsAdapter: gatewaySettings,
        acknowledge,
        scheduleRetry,
      });
      try {
        await restartedGateway.drain(profile);
        expect(await generations.current(profile)).toBe(1);
        expect(await restartedGateway.listMutations(profile)).toEqual([]);
        expect(mutate).toHaveBeenCalledOnce();
        const accepted = acknowledgements.at(-1);
        expect(accepted).toMatchObject({ mutationId: "digest-mismatch", commitEvidence: { evidenceRevision: 3 } });
        expect(accepted?.profileIdentity).toEqual(first.identity.profileIdentity);
        expect(accepted?.packageIdentity).toEqual(first.identity.packageIdentity);
        expect(accepted?.operation).toBe(first.identity.operation);
        expect(accepted?.cwd).toBe(first.identity.cwd);
        expect(accepted?.configurationScope).toBe(first.identity.configurationScope);
        expect(accepted?.commitEvidence.invocationStartedAt).toBe(first.invocationStartedAt);
        expect(gatewayObservations.slice(-2)).toEqual([
          { scope: "project", cwd, agentDir: profile.dir },
          { scope: "project", cwd, agentDir: profile.dir },
        ]);
      } finally {
        restartedGateway.dispose();
      }
    } finally {
      firstGateway.dispose();
    }
  });

  it("reloads and resends newer durable evidence after a retryable stale-evidence response", async () => {
    const dataDir = await createDataDir();
    const settings = checkedSettings(() => "d".repeat(64));
    const generations = new FileCatalogGenerationStore({ dataDir, checkedSettingsAdapter: settings });
    const requests: SkillCatalogInvalidationRequest[] = [];
    let rejectStaleOnce = true;
    const acknowledge = async (request: SkillCatalogInvalidationRequest): Promise<SkillCatalogInvalidationResponse> => {
      requests.push(structuredClone(request));
      if (rejectStaleOnce) {
        rejectStaleOnce = false;
        throw Object.assign(new Error("Commit evidence is stale"), {
          statusCode: 409,
          code: "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE",
          mutationId: request.mutationId,
          retryable: true,
        });
      }
      return await generations.acknowledge(request);
    };
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: settings,
      acknowledge,
      scheduleRetry: (callback) => setTimeout(callback, 60_000),
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));

    try {
      await expect(outbox.executeMutation({ identity: packageIdentity("stale-evidence"), mutate })).resolves.toBe("installed");
      expect(requests.map((request) => request.commitEvidence.evidenceRevision)).toEqual([1, 2]);
      expect(requests[0]?.mutationId).toBe(requests[1]?.mutationId);
      expect(requests[0]?.profileIdentity).toEqual(requests[1]?.profileIdentity);
      expect(requests[0]?.packageIdentity).toEqual(requests[1]?.packageIdentity);
      expect(requests[0]?.operation).toBe(requests[1]?.operation);
      expect(requests[0]?.cwd).toBe(requests[1]?.cwd);
      expect(requests[1]?.commitEvidence.invocationStartedAt).toBe(requests[0]?.commitEvidence.invocationStartedAt);
      expect(await generations.current(profile)).toBe(1);
      expect(mutate).toHaveBeenCalledOnce();
      expect(await outbox.listMutations(profile)).toEqual([]);
    } finally {
      outbox.dispose();
    }
  });
});
