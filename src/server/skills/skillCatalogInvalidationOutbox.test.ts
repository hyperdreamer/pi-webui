import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, open, readFile, rename, rm, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActiveAgentProfileDescriptor,
  SkillCatalogInvalidationRequest,
  SkillCatalogInvalidationResponse,
  SkillCatalogMutationIdentity,
} from "../../shared/apiTypes.js";
import type { CheckedSettingsAdapterContract, CheckedSettingsObservation } from "./checkedSettingsAdapter.js";
import {
  SkillCatalogInvalidationOutbox,
  type SkillCatalogInvalidationFileHandle,
  type SkillCatalogInvalidationFileOperations,
} from "./skillCatalogInvalidationOutbox.js";

const profile: ActiveAgentProfileDescriptor = {
  schemaVersion: 1,
  revision: `sha256:${"a".repeat(64)}`,
  command: "pi",
  dir: "/agent-state",
  sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
};

const otherProfile: ActiveAgentProfileDescriptor = {
  ...profile,
  revision: `sha256:${"c".repeat(64)}`,
  dir: "/other-agent-state",
};

function identity(mutationId = "mutation-1"): SkillCatalogMutationIdentity {
  return {
    mutationId,
    profileIdentity: profile,
    packageIdentity: { kind: "skill", id: "project/skill", scope: "project" },
    operation: "skill-install",
    cwd: "/project",
    configurationScope: "project",
  };
}

function observation(overrides: Partial<CheckedSettingsObservation> = {}): CheckedSettingsObservation {
  return {
    configurationScope: "project",
    cwd: "/project",
    configurationDigest: "b".repeat(64),
    observedAt: "2026-11-24T12:00:00.000Z",
    ...overrides,
  };
}

function checkedSettings(overrides: Partial<CheckedSettingsAdapterContract> = {}): CheckedSettingsAdapterContract {
  return {
    flushChecked: vi.fn(() => Promise.resolve()),
    observeChecked: vi.fn(() => Promise.resolve(observation())),
    ...overrides,
  };
}

function acknowledged(mutationId: string): SkillCatalogInvalidationResponse {
  return { acknowledged: true, mutationId, catalogGeneration: 2 };
}

function pending(mutationId: string): SkillCatalogInvalidationResponse {
  return { acknowledged: false, mutationId, pending: true, retryable: true, code: "SKILLS_CATALOG_MUTATION_PENDING" };
}

interface TestRecord {
  identity: SkillCatalogMutationIdentity;
  state: string | { kind: string; invocationState: string };
  invocationStartedAt?: string;
  commitEvidence?: {
    evidenceRevision: number;
    invocationStartedAt: string;
    observedAt: string;
    configurationDigest: string;
  };
}

function isTestRecord(value: unknown): value is TestRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const identityValue: unknown = Reflect.get(value, "identity");
  const state: unknown = Reflect.get(value, "state");
  if (typeof identityValue !== "object" || identityValue === null) return false;
  const profileIdentity: unknown = Reflect.get(identityValue, "profileIdentity");
  const packageIdentity: unknown = Reflect.get(identityValue, "packageIdentity");
  const operation: unknown = Reflect.get(identityValue, "operation");
  const configurationScope: unknown = Reflect.get(identityValue, "configurationScope");
  const validOperations: readonly unknown[] = [
    "skill-install", "skill-update", "skill-toggle", "pi-package-install", "pi-package-remove",
    "pi-package-update", "pi-package-enable", "pi-package-disable",
  ];
  if (typeof profileIdentity !== "object" || profileIdentity === null
    || typeof packageIdentity !== "object" || packageIdentity === null) return false;
  const profileSchemaVersion: unknown = Reflect.get(profileIdentity, "schemaVersion");
  const profileRevision: unknown = Reflect.get(profileIdentity, "revision");
  const profileCommand: unknown = Reflect.get(profileIdentity, "command");
  const profileDir: unknown = Reflect.get(profileIdentity, "dir");
  const sessionDirEnvKeys: unknown = Reflect.get(profileIdentity, "sessionDirEnvKeys");
  const packageKind: unknown = Reflect.get(packageIdentity, "kind");
  const packageId: unknown = Reflect.get(packageIdentity, "id");
  const packageScope: unknown = Reflect.get(packageIdentity, "scope");
  const validPackageScopes: readonly unknown[] = ["global", "project", "user"];
  if (typeof Reflect.get(identityValue, "mutationId") !== "string"
    || profileSchemaVersion !== 1
    || typeof profileRevision !== "string"
    || typeof profileCommand !== "string"
    || typeof profileDir !== "string"
    || !Array.isArray(sessionDirEnvKeys)
    || !sessionDirEnvKeys.every((key: unknown) => typeof key === "string")
    || (packageKind !== "skill" && packageKind !== "pi-package")
    || typeof packageId !== "string"
    || (packageScope !== undefined && !validPackageScopes.includes(packageScope))
    || !validOperations.includes(operation)
    || typeof Reflect.get(identityValue, "cwd") !== "string"
    || (configurationScope !== "global" && configurationScope !== "project")) return false;
  if (typeof state === "string") return true;
  return typeof state === "object" && state !== null
    && typeof Reflect.get(state, "kind") === "string"
    && typeof Reflect.get(state, "invocationState") === "string";
}

async function readRecords(filePath: string): Promise<TestRecord[]> {
  const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const records: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "records") : undefined;
  if (!Array.isArray(records)) throw new Error("outbox envelope is invalid in test");
  const validRecords = records.filter(isTestRecord);
  if (validRecords.length !== records.length) throw new Error("outbox records are invalid in test");
  return validRecords;
}

function outboxFileOperations(overrides: Partial<SkillCatalogInvalidationFileOperations> = {}): SkillCatalogInvalidationFileOperations {
  return {
    mkdir: (path, options) => mkdir(path, options),
    open: async (path, flags, mode) => await open(path, flags, mode),
    readFile: (path, encoding) => readFile(path, encoding),
    rename: (from, to) => rename(from, to),
    unlink: (path) => unlink(path),
    ...overrides,
  };
}

function handleWithSync(handle: FileHandle, sync: () => Promise<void>): SkillCatalogInvalidationFileHandle {
  return {
    writeFile: (data, encoding) => handle.writeFile(data, encoding),
    sync,
    close: () => handle.close(),
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

const tempDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  vi.useRealTimers();
});

async function createDataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "skill-catalog-outbox-"));
  tempDirectories.push(directory);
  return directory;
}

describe("SkillCatalogInvalidationOutbox", () => {
  it("serializes final catalog validation with another instance's invocation fence and releases it before the package call", async () => {
    const dataDir = await createDataDir();
    const readStarted = deferred();
    const releaseRead = deferred();
    const invocationLockAttempted = deferred();
    const mutationStarted = deferred();
    const releaseMutation = deferred();
    const reader = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
    });
    const writer = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      openLockDatabase: (path) => {
        const database = new DatabaseSync(path);
        return {
          exec: (sql) => {
            if (path.endsWith(".publication.lock.sqlite") && sql === "BEGIN IMMEDIATE") invocationLockAttempted.resolve();
            database.exec(sql);
          },
          close: () => { database.close(); },
        };
      },
    });
    const mutate = vi.fn(async () => {
      mutationStarted.resolve();
      await releaseMutation.promise;
      return "installed";
    });
    const read = reader.withCatalogReadPublication(async () => {
      readStarted.resolve();
      await releaseRead.promise;
      expect(await reader.listMutations(profile)).toMatchObject([{ state: "NOT_STARTED" }]);
    });
    let mutationResult: Promise<string> | undefined;

    try {
      await readStarted.promise;
      mutationResult = writer.executeMutation({ identity: identity(), mutate });
      await Promise.race([invocationLockAttempted.promise, mutationStarted.promise]);
      expect(await reader.listMutations(profile)).toMatchObject([{ state: "NOT_STARTED" }]);
      expect(mutate).not.toHaveBeenCalled();
      releaseRead.resolve();
      await read;
      await mutationStarted.promise;

      // Catalog validation remains available while the package manager waits.
      await reader.withCatalogReadPublication(async () => {
        expect(await reader.listMutations(profile)).toMatchObject([{ state: "INVOKING" }]);
      });
      expect(mutate).toHaveBeenCalledOnce();
    } finally {
      releaseRead.resolve();
      releaseMutation.resolve();
      await Promise.allSettled([read, mutationResult]);
      reader.dispose();
      writer.dispose();
    }
  });

  it("releases the catalog publication lock when validation rejects", async () => {
    const dataDir = await createDataDir();
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
    });
    const rejection = new Error("catalog changed");

    try {
      await expect(outbox.withCatalogReadPublication(() => Promise.reject(rejection))).rejects.toBe(rejection);
      await expect(outbox.executeMutation({ identity: identity(), mutate: () => Promise.resolve("installed") })).resolves.toBe("installed");
    } finally {
      outbox.dispose();
    }
  });

  it("waits for temporary-file and directory sync before starting the mutation", async () => {
    const dataDir = await createDataDir();
    const secondTemporarySync = deferred();
    const releaseTemporarySync = deferred();
    const secondDirectorySync = deferred();
    const releaseDirectorySync = deferred();
    let temporarySyncs = 0;
    let directorySyncs = 0;
    const operations = outboxFileOperations({
      open: async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        if (path === dataDir) {
          return handleWithSync(handle, async () => {
            directorySyncs += 1;
            if (directorySyncs === 2) {
              secondDirectorySync.resolve();
              await releaseDirectorySync.promise;
            }
            await handle.sync();
          });
        }
        return handleWithSync(handle, async () => {
          temporarySyncs += 1;
          if (temporarySyncs === 2) {
            secondTemporarySync.resolve();
            await releaseTemporarySync.promise;
          }
          await handle.sync();
        });
      },
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      fileOperations: operations,
    });

    const execution = outbox.executeMutation({ identity: identity(), mutate });
    await secondTemporarySync.promise;
    expect(mutate).not.toHaveBeenCalled();
    releaseTemporarySync.resolve();
    await secondDirectorySync.promise;
    expect(mutate).not.toHaveBeenCalled();
    releaseDirectorySync.resolve();
    await expect(execution).resolves.toBe("installed");
    expect(mutate).toHaveBeenCalledOnce();
    outbox.dispose();
  });

  it("serializes separate outbox instances through the shared file lock", async () => {
    const dataDir = await createDataDir();
    const mutationStarted = deferred();
    const releaseMutation = deferred();
    const secondLockAttempt = deferred();
    const firstMutate = vi.fn(async () => {
      mutationStarted.resolve();
      await releaseMutation.promise;
      return "first";
    });
    const secondMutate = vi.fn(() => Promise.resolve("second"));
    const first = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
    });
    const second = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      openLockDatabase: (path) => {
        secondLockAttempt.resolve();
        return new DatabaseSync(path);
      },
    });

    const firstExecution = first.executeMutation({ identity: identity("first-lock"), mutate: firstMutate });
    await mutationStarted.promise;
    const secondExecution = second.executeMutation({ identity: identity("second-lock"), mutate: secondMutate });
    await secondLockAttempt.promise;
    expect(secondMutate).not.toHaveBeenCalled();
    releaseMutation.resolve();
    await expect(Promise.all([firstExecution, secondExecution])).resolves.toEqual(["first", "second"]);
    expect(firstMutate).toHaveBeenCalledOnce();
    expect(secondMutate).toHaveBeenCalledOnce();
    first.dispose();
    second.dispose();
  });

  it("does not invoke the manager when the invocation-fence rename fails", async () => {
    const dataDir = await createDataDir();
    let renameCount = 0;
    const renameOutboxFile = vi.fn((from: string, to: string) => {
      renameCount += 1;
      if (renameCount === 2) return Promise.reject(new Error("rename failed"));
      return rename(from, to);
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      fileOperations: outboxFileOperations({ rename: renameOutboxFile }),
    });

    await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toMatchObject({
      code: "SKILLS_CATALOG_OUTBOX_PERSIST_FAILED", statusCode: 503, retryable: true,
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(await readRecords(join(dataDir, "skill-catalog-invalidation-outbox.json"))).toMatchObject([
      { identity: identity(), state: { kind: "PREPARED", invocationState: "NOT_STARTED" } },
    ]);
    outbox.dispose();
  });

  it("preserves a complete post-rename fence after directory sync failure without invoking the manager", async () => {
    const dataDir = await createDataDir();
    let directorySyncs = 0;
    const operations = outboxFileOperations({
      open: async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        return path === dataDir
          ? handleWithSync(handle, async () => {
              directorySyncs += 1;
              if (directorySyncs === 2) throw new Error("directory sync failed");
              await handle.sync();
            })
          : handleWithSync(handle, () => handle.sync());
      },
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      fileOperations: operations,
    });

    await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toMatchObject({
      code: "SKILLS_CATALOG_OUTBOX_PERSIST_FAILED", statusCode: 503, retryable: true,
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(await readRecords(join(dataDir, "skill-catalog-invalidation-outbox.json"))).toMatchObject([
      { identity: identity(), state: { kind: "PREPARED", invocationState: "INVOKING" } },
    ]);
    outbox.dispose();
  });

  it("ignores unrenamed temporary files during recovery", async () => {
    const dataDir = await createDataDir();
    const filePath = join(dataDir, "skill-catalog-invalidation-outbox.json");
    await writeFile(join(dataDir, ".skill-catalog-invalidation-outbox.crash.tmp"), "incomplete", "utf8");
    const acknowledge = vi.fn(() => Promise.resolve(acknowledged("unused")));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge,
    });

    await outbox.drain(profile);
    expect(acknowledge).not.toHaveBeenCalled();
    expect(outbox.hasPending(profile)).toBe(false);
    await expect(readFile(filePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    outbox.dispose();
  });

  it("rejects an incomplete versioned envelope without sending an invalidation", async () => {
    const dataDir = await createDataDir();
    const filePath = join(dataDir, "skill-catalog-invalidation-outbox.json");
    const invalidEnvelope = '{"schemaVersion":2,"records":[]}\n';
    await writeFile(filePath, invalidEnvelope, "utf8");
    const acknowledge = vi.fn(() => Promise.resolve(acknowledged("unused")));
    const outbox = new SkillCatalogInvalidationOutbox({ dataDir, checkedSettingsAdapter: checkedSettings(), acknowledge });

    await expect(outbox.drain(profile)).rejects.toMatchObject({
      code: "SKILLS_CATALOG_OUTBOX_PERSIST_FAILED",
      retryable: true,
    });
    expect(acknowledge).not.toHaveBeenCalled();
    expect(await readFile(filePath, "utf8")).toBe(invalidEnvelope);
    outbox.dispose();
  });

  it("recovers NOT_STARTED as abandoned and INVOKING as unknown without replaying a package operation", async () => {
    const dataDir = await createDataDir();
    const filePath = join(dataDir, "skill-catalog-invalidation-outbox.json");
    const mutate = vi.fn(() => Promise.resolve("must not run"));
    const notStartedAck = vi.fn(({ mutationId }: SkillCatalogInvalidationRequest) => Promise.resolve(acknowledged(mutationId)));
    const first = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: notStartedAck,
    });
    let renameCount = 0;
    const failingRename = vi.fn((from: string, to: string) => {
      renameCount += 1;
      if (renameCount === 2) return Promise.reject(new Error("stop before fence publication"));
      return rename(from, to);
    });
    const blocked = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      fileOperations: outboxFileOperations({ rename: failingRename }),
    });
    await expect(blocked.executeMutation({ identity: identity("not-started"), mutate })).rejects.toMatchObject({ retryable: true });
    await first.drain(profile);
    expect(notStartedAck).not.toHaveBeenCalled();
    expect(await readRecords(filePath)).toMatchObject([
      { identity: identity("not-started"), state: "ABANDONED_BEFORE_MUTATION" },
    ]);

    let directorySyncs = 0;
    const invoking = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      fileOperations: outboxFileOperations({
        open: async (path, flags, mode) => {
          const handle = await open(path, flags, mode);
          return path === dataDir
            ? handleWithSync(handle, async () => {
                directorySyncs += 1;
                if (directorySyncs === 2) throw new Error("fence visible but sync failed");
                await handle.sync();
              })
            : handleWithSync(handle, () => handle.sync());
        },
      }),
    });
    await expect(invoking.executeMutation({ identity: identity("invoking"), mutate })).rejects.toMatchObject({ retryable: true });
    const invokingRecord = (await readRecords(filePath)).find((record) => record.identity.mutationId === "invoking");
    expect(invokingRecord?.state).toEqual({ kind: "PREPARED", invocationState: "INVOKING" });
    expect(invokingRecord?.invocationStartedAt).toBeDefined();
    if (invokingRecord?.invocationStartedAt === undefined) {
      throw new Error("persisted INVOKING record is missing its identity or invocation timestamp");
    }
    const persistedIdentity = invokingRecord.identity;
    const persistedInvocationStartedAt = invokingRecord.invocationStartedAt;

    const observeChecked = vi.fn(() => Promise.resolve(observation()));
    const settings = checkedSettings({ observeChecked });
    const ack = vi.fn((request: SkillCatalogInvalidationRequest) => Promise.resolve(acknowledged(request.mutationId)));
    const recovered = new SkillCatalogInvalidationOutbox({ dataDir, checkedSettingsAdapter: settings, acknowledge: ack });
    await recovered.drain(profile);
    expect(mutate).not.toHaveBeenCalled();
    expect(observeChecked).toHaveBeenCalledOnce();
    expect(observeChecked.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(ack.mock.invocationCallOrder[0] ?? Infinity);
    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ mutationId: "invoking", state: "UNKNOWN_COMMITTED" }));
    const acknowledgedRequest = ack.mock.calls[0]?.[0];
    expect(acknowledgedRequest).toBeDefined();
    if (acknowledgedRequest === undefined) throw new Error("recovered invalidation request was not recorded");
    expect({
      mutationId: acknowledgedRequest.mutationId,
      profileIdentity: acknowledgedRequest.profileIdentity,
      packageIdentity: acknowledgedRequest.packageIdentity,
      operation: acknowledgedRequest.operation,
      cwd: acknowledgedRequest.cwd,
      configurationScope: acknowledgedRequest.configurationScope,
    }).toEqual(persistedIdentity);
    expect(acknowledgedRequest.commitEvidence.invocationStartedAt).toBe(persistedInvocationStartedAt);
    const recoveredRecord = (await readRecords(filePath)).find((record) => record.identity.mutationId === "invoking");
    expect(recoveredRecord).toBeUndefined();
    expect((await readRecords(filePath)).find((record) => record.identity.mutationId === "not-started")?.state)
      .toBe("ABANDONED_BEFORE_MUTATION");
    first.dispose();
    blocked.dispose();
    invoking.dispose();
    recovered.dispose();
  });

  it("re-observes and advances evidence before retrying a pending acknowledgement", async () => {
    const dataDir = await createDataDir();
    const settings = checkedSettings({
      observeChecked: vi.fn(() => Promise.resolve(observation({
        configurationDigest: "c".repeat(64),
        observedAt: "2026-11-24T12:05:00.000Z",
      }))),
    });
    const calls: SkillCatalogInvalidationRequest[] = [];
    const acknowledge = vi.fn((request: SkillCatalogInvalidationRequest) => {
      calls.push(request);
      return Promise.resolve(calls.length === 1 ? pending(request.mutationId) : acknowledged(request.mutationId));
    });
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const outbox = new SkillCatalogInvalidationOutbox({ dataDir, checkedSettingsAdapter: settings, acknowledge });

    await expect(outbox.executeMutation({ identity: identity(), mutate })).resolves.toBe("installed");
    expect(mutate).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(2);
    const firstRequest = calls[0];
    const retryRequest = calls[1];
    expect(firstRequest).toBeDefined();
    expect(retryRequest).toBeDefined();
    if (firstRequest === undefined || retryRequest === undefined) throw new Error("acknowledgement calls were not recorded");
    expect(retryRequest).toMatchObject({
      ...identity(),
      state: "FLUSHED",
      commitEvidence: {
        evidenceRevision: 2,
        invocationStartedAt: firstRequest.commitEvidence.invocationStartedAt,
        observedAt: "2026-11-24T12:05:00.000Z",
        configurationDigest: "c".repeat(64),
      },
    });
    expect(retryRequest.profileIdentity).toEqual(firstRequest.profileIdentity);
    expect(retryRequest.packageIdentity).toEqual(firstRequest.packageIdentity);
    expect(outbox.hasPending(profile)).toBe(false);
    outbox.dispose();
  });

  it("refreshes settings after retryable stale-evidence acknowledgement errors", async () => {
    const dataDir = await createDataDir();
    const observeChecked = vi.fn(() => Promise.resolve(observation()));
    const settings = checkedSettings({ observeChecked });
    const calls: SkillCatalogInvalidationRequest[] = [];
    const acknowledge = vi.fn((request: SkillCatalogInvalidationRequest) => {
      calls.push(request);
      if (calls.length === 1) {
        return Promise.reject(Object.assign(new Error("stale evidence"), {
          code: "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE",
          retryable: true,
        }));
      }
      return Promise.resolve(acknowledged(request.mutationId));
    });
    const outbox = new SkillCatalogInvalidationOutbox({ dataDir, checkedSettingsAdapter: settings, acknowledge });

    await expect(outbox.executeMutation({ identity: identity(), mutate: () => Promise.resolve("done") })).resolves.toBe("done");
    expect(calls).toHaveLength(2);
    const firstRequest = calls[0];
    const retryRequest = calls[1];
    expect(firstRequest).toBeDefined();
    expect(retryRequest).toBeDefined();
    if (firstRequest === undefined || retryRequest === undefined) throw new Error("acknowledgement calls were not recorded");
    expect(retryRequest.commitEvidence.evidenceRevision).toBeGreaterThan(firstRequest.commitEvidence.evidenceRevision);
    expect(observeChecked).toHaveBeenCalledTimes(2);
    outbox.dispose();
  });

  it("keeps the invocation fence until checked observation confirms a successful mutation", async () => {
    const dataDir = await createDataDir();
    const filePath = join(dataDir, "skill-catalog-invalidation-outbox.json");
    const observeChecked = vi.fn()
      .mockRejectedValueOnce(new Error("settings owner unavailable"))
      .mockResolvedValue(observation());
    const settings = checkedSettings({ observeChecked });
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const acknowledge = vi.fn(({ mutationId }: SkillCatalogInvalidationRequest) => Promise.resolve(acknowledged(mutationId)));
    const outbox = new SkillCatalogInvalidationOutbox({ dataDir, checkedSettingsAdapter: settings, acknowledge });

    await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toMatchObject({
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-1",
      retryable: true,
    });
    expect(mutate).toHaveBeenCalledOnce();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(outbox.hasPending(profile)).toBe(true);
    expect(await readRecords(filePath)).toMatchObject([
      { state: { kind: "PREPARED", invocationState: "INVOKING" } },
    ]);
    await outbox.drain(profile);
    expect(mutate).toHaveBeenCalledOnce();
    expect(acknowledge).toHaveBeenCalledOnce();
    expect(outbox.hasPending(profile)).toBe(false);
    outbox.dispose();
  });

  it("backs off invalidation-only retries through the capped delay sequence", async () => {
    const dataDir = await createDataDir();
    const delays: number[] = [];
    const callbacks: (() => void)[] = [];
    const retryTimers: ReturnType<typeof setTimeout>[] = [];
    const acknowledge = vi.fn(() => Promise.reject(new Error("sessiond unavailable")));
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge,
      scheduleRetry: (callback, delayMs) => {
        delays.push(delayMs);
        callbacks.push(callback);
        const timer = setTimeout(() => undefined, 60_000);
        retryTimers.push(timer);
        return timer;
      },
    });

    try {
      await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toMatchObject({
        code: "PI_PACKAGE_MUTATION_UNKNOWN",
        mutationId: "mutation-1",
        retryable: true,
      });
      const expectedDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
      for (let index = 0; index < expectedDelays.length - 1; index += 1) {
        const callback = callbacks[index];
        if (callback === undefined) throw new Error("retry callback was not scheduled");
        expect(delays[index]).toBe(expectedDelays[index]);
        const timer = retryTimers[index];
        if (timer !== undefined) clearTimeout(timer);
        callback();
        await vi.waitFor(() => { expect(acknowledge).toHaveBeenCalledTimes(index + 2); });
        await vi.waitFor(() => { expect(delays).toHaveLength(index + 2); });
      }
      expect(delays).toEqual(expectedDelays);
      expect(mutate).toHaveBeenCalledOnce();
    } finally {
      outbox.dispose();
      for (const timer of retryTimers) clearTimeout(timer);
    }
  });

  it("preserves a manager rejection after a single execution when acknowledgement succeeds", async () => {
    const dataDir = await createDataDir();
    const mutate = vi.fn(() => Promise.reject(new Error("manager failed")));
    const acknowledge = vi.fn(({ mutationId }: SkillCatalogInvalidationRequest) => Promise.resolve(acknowledged(mutationId)));
    const outbox = new SkillCatalogInvalidationOutbox({ dataDir, checkedSettingsAdapter: checkedSettings(), acknowledge });

    await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toThrow("manager failed");
    expect(mutate).toHaveBeenCalledOnce();
    expect(outbox.hasPending(profile)).toBe(false);
    outbox.dispose();
  });

  it("returns the typed unknown-outcome error and retains the durable record when acknowledgement is unavailable", async () => {
    const dataDir = await createDataDir();
    const mutate = vi.fn(() => Promise.reject(new Error("manager failed")));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: () => Promise.reject(new Error("sessiond unavailable")),
    });

    await expect(outbox.executeMutation({ identity: identity("uncertain-1"), mutate })).rejects.toMatchObject({
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "uncertain-1",
      retryable: true,
    });
    expect(mutate).toHaveBeenCalledOnce();
    expect(outbox.hasPending(profile)).toBe(true);
    outbox.dispose();
    expect(await readRecords(join(dataDir, "skill-catalog-invalidation-outbox.json"))).toHaveLength(1);
  });

  it.each(["manager", "flush"] as const)("returns an unknown outcome when persistence fails after a %s rejection", async (failure) => {
    const dataDir = await createDataDir();
    const mutate = vi.fn(() => failure === "manager" ? Promise.reject(new Error("manager failed")) : Promise.resolve("installed"));
    let renames = 0;
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings({
        flushChecked: () => failure === "flush" ? Promise.reject(new Error("flush failed")) : Promise.resolve(),
      }),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
      fileOperations: {
        rename: async (from, to) => {
          renames += 1;
          if (renames === 3) throw new Error("unknown outcome publication failed");
          await rename(from, to);
        },
      },
      scheduleRetry: (callback) => setTimeout(callback, 60_000),
    });

    try {
      await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toMatchObject({
        code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "mutation-1", statusCode: 503, retryable: true,
      });
      expect(mutate).toHaveBeenCalledOnce();
      expect(await outbox.listMutations(profile)).toMatchObject([{ mutationId: "mutation-1", state: "INVOKING" }]);
      await outbox.drain(profile);
      expect(await outbox.listMutations(profile)).toEqual([]);
      expect(mutate).toHaveBeenCalledOnce();
    } finally {
      outbox.dispose();
    }
  });

  it("retains acknowledged work if removal cannot be published and never replays mutate", async () => {
    const dataDir = await createDataDir();
    const mutate = vi.fn(() => Promise.resolve("installed"));
    let renames = 0;
    const operations = outboxFileOperations({
      rename: (from, to) => {
        renames += 1;
        if (renames === 4) return Promise.reject(new Error("remove rename failed"));
        return rename(from, to);
      },
    });
    const acknowledge = vi.fn(({ mutationId }: SkillCatalogInvalidationRequest) => Promise.resolve(acknowledged(mutationId)));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge,
      fileOperations: operations,
    });

    await expect(outbox.executeMutation({ identity: identity(), mutate })).rejects.toMatchObject({
      code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "mutation-1", statusCode: 503, retryable: true,
    });
    expect(mutate).toHaveBeenCalledOnce();
    expect(await readRecords(join(dataDir, "skill-catalog-invalidation-outbox.json"))).toHaveLength(1);
    expect(acknowledge).toHaveBeenCalledOnce();
    outbox.dispose();

    const recovered = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
    });
    await recovered.drain(profile);
    expect(mutate).toHaveBeenCalledOnce();
    expect(await readRecords(join(dataDir, "skill-catalog-invalidation-outbox.json"))).toHaveLength(0);
    recovered.dispose();
  });

  it("lists durable mutations and drains only the active profile's global and matching-workspace records", async () => {
    const dataDir = await createDataDir();
    let acknowledgementAvailable = false;
    const acknowledgedRequests: SkillCatalogInvalidationRequest[] = [];
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings({
        observeChecked: (configurationScope, cwd) => Promise.resolve(observation({ configurationScope, cwd })),
      }),
      acknowledge: (request) => {
        if (!acknowledgementAvailable) return Promise.reject(new Error("sessiond offline"));
        acknowledgedRequests.push(request);
        return Promise.resolve(acknowledged(request.mutationId));
      },
      scheduleRetry: (callback) => setTimeout(callback, 60_000),
    });

    const otherWorkspace = {
      ...identity("other-workspace"),
      cwd: "/other-project",
    };
    const globalMutation = {
      ...identity("global-mutation"),
      cwd: "/another-workspace",
      configurationScope: "global" as const,
      packageIdentity: { kind: "skill" as const, id: "global/skill", scope: "global" as const },
    };
    try {
      await Promise.all([
        expect(outbox.executeMutation({ identity: identity("matching-workspace"), mutate: () => Promise.resolve("done") })).rejects.toMatchObject({
          code: "PI_PACKAGE_MUTATION_UNKNOWN",
          mutationId: "matching-workspace",
          retryable: true,
        }),
        expect(outbox.executeMutation({ identity: otherWorkspace, mutate: () => Promise.resolve("done") })).rejects.toMatchObject({
          code: "PI_PACKAGE_MUTATION_UNKNOWN",
          mutationId: "other-workspace",
          retryable: true,
        }),
        expect(outbox.executeMutation({ identity: globalMutation, mutate: () => Promise.resolve("done") })).rejects.toMatchObject({
          code: "PI_PACKAGE_MUTATION_UNKNOWN",
          mutationId: "global-mutation",
          retryable: true,
        }),
      ]);

      const beforeDrain = await outbox.listMutations(profile);
      expect(beforeDrain).toEqual(expect.arrayContaining([
        expect.objectContaining({ mutationId: "matching-workspace", state: "FLUSHED", cwd: "/project", configurationScope: "project" }),
        expect.objectContaining({ mutationId: "other-workspace", state: "FLUSHED", cwd: "/other-project", configurationScope: "project" }),
        expect.objectContaining({ mutationId: "global-mutation", state: "FLUSHED", cwd: "/another-workspace", configurationScope: "global" }),
      ]));

      acknowledgementAvailable = true;
      await outbox.drain(profile, { cwd: "/project" });

      expect(acknowledgedRequests.map((request) => request.mutationId).sort()).toEqual(["global-mutation", "matching-workspace"]);
      await expect(outbox.listMutations(profile)).resolves.toEqual([
        expect.objectContaining({ mutationId: "other-workspace", state: "FLUSHED", cwd: "/other-project" }),
      ]);
    } finally {
      outbox.dispose();
    }
  });

  it("does not wait behind an in-flight package invocation when a catalog drain overlaps it", async () => {
    const dataDir = await createDataDir();
    const invocationStarted = deferred();
    const releaseMutation = deferred();
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged(mutationId)),
    });
    const execution = outbox.executeMutation({
      identity: identity("concurrent-list"),
      mutate: async () => {
        invocationStarted.resolve();
        await releaseMutation.promise;
        return "done";
      },
    });

    await invocationStarted.promise;
    let drainSettled = false;
    const drain = outbox.drain(profile, { cwd: "/project" }).then(() => { drainSettled = true; });
    await Promise.resolve();
    expect(drainSettled).toBe(true);
    await drain;
    expect(await outbox.listMutations(profile)).toMatchObject([
      { mutationId: "concurrent-list", state: "INVOKING", cwd: "/project" },
    ]);

    releaseMutation.resolve();
    await expect(execution).resolves.toBe("done");
    outbox.dispose();
  });

  it("keeps an unfiltered retry worker alive when another profile mutation is active", async () => {
    const dataDir = await createDataDir();
    const delays: number[] = [];
    const callbacks: (() => void)[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    let acknowledgementAvailable = false;
    const acknowledgementCalls: string[] = [];
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: (request) => {
        acknowledgementCalls.push(request.mutationId);
        if (request.mutationId === "profile-a" && !acknowledgementAvailable) {
          return Promise.reject(new Error("sessiond unavailable"));
        }
        return Promise.resolve(acknowledged(request.mutationId));
      },
      scheduleRetry: (callback, delayMs) => {
        delays.push(delayMs);
        callbacks.push(callback);
        const timer = setTimeout(() => undefined, 60_000);
        timers.push(timer);
        return timer;
      },
    });
    const profileAMutation = vi.fn(() => Promise.resolve("profile-a-result"));
    const profileBStarted = deferred();
    const releaseProfileB = deferred();
    const profileBMutation = vi.fn(async () => {
      profileBStarted.resolve();
      await releaseProfileB.promise;
      return "profile-b-result";
    });

    try {
      await expect(outbox.executeMutation({ identity: identity("profile-a"), mutate: profileAMutation })).rejects.toMatchObject({
        code: "PI_PACKAGE_MUTATION_UNKNOWN",
        mutationId: "profile-a",
        retryable: true,
      });
      expect(delays).toEqual([1_000]);

      const profileBIdentity = { ...identity("profile-b"), profileIdentity: otherProfile };
      const profileBExecution = outbox.executeMutation({ identity: profileBIdentity, mutate: profileBMutation });
      await profileBStarted.promise;
      acknowledgementAvailable = true;

      const retryCallback = callbacks[0];
      if (retryCallback === undefined) throw new Error("profile A retry callback was not scheduled");
      const retryTimer = timers[0];
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      retryCallback();

      releaseProfileB.resolve();
      await expect(profileBExecution).resolves.toBe("profile-b-result");
      await vi.waitFor(() => {
        expect(acknowledgementCalls).toEqual(["profile-a", "profile-b", "profile-a"]);
      }, { timeout: 500, interval: 10 });
      expect(profileAMutation).toHaveBeenCalledOnce();
      expect(profileBMutation).toHaveBeenCalledOnce();
      await expect(outbox.listMutations(profile)).resolves.toEqual([]);
    } finally {
      outbox.dispose();
      for (const timer of timers) clearTimeout(timer);
    }
  });

  it("preserves a retryable pending record across disposal", async () => {
    const dataDir = await createDataDir();
    const mutate = vi.fn(() => Promise.resolve("installed"));
    const outbox = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: () => Promise.reject(new Error("sessiond offline")),
    });

    try {
      await expect(outbox.executeMutation({ identity: identity("persisted-pending"), mutate })).rejects.toMatchObject({
        code: "PI_PACKAGE_MUTATION_UNKNOWN",
        mutationId: "persisted-pending",
        retryable: true,
      });
    } finally {
      outbox.dispose();
    }
    const restarted = new SkillCatalogInvalidationOutbox({
      dataDir,
      checkedSettingsAdapter: checkedSettings(),
      acknowledge: () => Promise.reject(new Error("sessiond offline")),
    });

    const recovered = await restarted.listMutations(profile);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({ mutationId: "persisted-pending", state: "FLUSHED" });
    expect(recovered[0]?.invocationStartedAt).toEqual(expect.any(String));
    expect(mutate).toHaveBeenCalledOnce();
    restarted.dispose();
  });
});
