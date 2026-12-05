import { mkdtemp, open as openFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActiveAgentProfileDescriptor,
  SkillCatalogInvalidationRequest,
  SkillCatalogCommitEvidence,
} from "../../shared/apiTypes.js";
import { FileCatalogGenerationStore, CatalogGenerationPersistenceError, type CatalogGenerationFileOperations } from "./skillCatalogGenerationStore.js";

const temporaryDirectories: string[] = [];
const profile: ActiveAgentProfileDescriptor = {
  schemaVersion: 1,
  revision: `sha256:${"a".repeat(64)}`,
  command: "pi",
  dir: "/agent",
  sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
};
const cwd = "/repo";
const matchingDigest = "b".repeat(64);
const invocationStartedAt = "2026-11-25T10:00:00.000Z";
const observedAt = "2026-11-25T10:00:01.000Z";

function request(overrides: Partial<SkillCatalogInvalidationRequest> = {}): SkillCatalogInvalidationRequest {
  return {
    mutationId: "mutation-1",
    profileIdentity: profile,
    packageIdentity: { kind: "pi-package", id: "owner/repository", scope: "user" },
    operation: "pi-package-install",
    cwd,
    configurationScope: "global",
    state: "FLUSHED",
    commitEvidence: {
      kind: "profile-configuration",
      evidenceRevision: 1,
      invocationStartedAt,
      observedAt,
      configurationDigest: matchingDigest,
    },
    ...overrides,
  };
}

function evidence(overrides: Partial<SkillCatalogCommitEvidence> = {}): SkillCatalogCommitEvidence {
  return { ...request().commitEvidence, ...overrides };
}

function settingsAdapter(digest = matchingDigest) {
  return {
    flushChecked: vi.fn(() => Promise.resolve()),
    observeChecked: vi.fn((scope: "global" | "project", observedCwd: string) => Promise.resolve({
      configurationScope: scope,
      cwd: observedCwd,
      configurationDigest: digest,
      observedAt,
    })),
  };
}

function createStore(filePath: string, digest = matchingDigest, fileOperations?: Partial<CatalogGenerationFileOperations>): Promise<FileCatalogGenerationStore> {
  return Promise.resolve(new FileCatalogGenerationStore({ filePath, checkedSettingsAdapter: settingsAdapter(digest), ...(fileOperations === undefined ? {} : { fileOperations }) }));
}

async function temporaryFile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-webui-skill-catalog-generation-"));
  temporaryDirectories.push(directory);
  return join(directory, "catalog-generations.json");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("FileCatalogGenerationStore", () => {
  it("advances two distinct mutation IDs monotonically when they race on one profile", async () => {
    const store = await createStore(await temporaryFile());
    const [first, second] = await Promise.all([
      store.acknowledge(request({ mutationId: "first" })),
      store.acknowledge(request({ mutationId: "second" })),
    ]);

    expect(first.acknowledged).toBe(true);
    expect(second.acknowledged).toBe(true);
    if (!first.acknowledged || !second.acknowledged) throw new Error("Expected committed mutation acknowledgements");
    expect([first.catalogGeneration, second.catalogGeneration].sort()).toEqual([1, 2]);
  });

  it("returns one durable generation to duplicate concurrent acknowledgements", async () => {
    const store = await createStore(await temporaryFile());
    const [first, second] = await Promise.all([store.acknowledge(request()), store.acknowledge(request())]);

    expect(first).toEqual({ acknowledged: true, mutationId: "mutation-1", catalogGeneration: 1 });
    expect(second).toEqual(first);
    await expect(store.current(profile)).resolves.toBe(1);
  });

  it("serializes direct skill mutations with acknowledgements without losing either advance or receipt", async () => {
    const store = await createStore(await temporaryFile());
    const [directGeneration, acknowledgement] = await Promise.all([
      store.advanceDirectMutation(profile),
      store.acknowledge(request()),
    ]);

    expect(acknowledgement.acknowledged).toBe(true);
    if (!acknowledgement.acknowledged) throw new Error("Expected committed mutation acknowledgement");
    expect([directGeneration, acknowledgement.catalogGeneration].sort()).toEqual([1, 2]);
    await expect(store.current(profile)).resolves.toBe(2);
  });

  it("stores exact pending replays without advancing until higher fresh evidence matches", async () => {
    const filePath = await temporaryFile();
    const pendingStore = await createStore(filePath, "c".repeat(64));
    const original = request();
    const pending = await pendingStore.acknowledge(original);
    await expect(pendingStore.acknowledge(original)).resolves.toEqual(pending);
    await expect(pendingStore.current(profile)).resolves.toBe(0);

    const matchingStore = await createStore(filePath, matchingDigest);
    await expect(matchingStore.acknowledge(request({
      commitEvidence: evidence({ evidenceRevision: 2, observedAt: "2026-11-25T10:00:02.000Z" }),
    }))).resolves.toMatchObject({ acknowledged: true, catalogGeneration: 1 });
    await expect(matchingStore.current(profile)).resolves.toBe(1);
  });

  it("rejects same-revision changed evidence, changed identity, and changed invocation time", async () => {
    const store = await createStore(await temporaryFile(), "c".repeat(64));
    await store.acknowledge(request());

    await expect(store.acknowledge(request({ commitEvidence: evidence({ configurationDigest: "d".repeat(64) }) })))
      .rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
    await expect(store.acknowledge(request({ operation: "pi-package-update" })))
      .rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
    await expect(store.acknowledge(request({ commitEvidence: evidence({ invocationStartedAt: "2026-11-25T10:00:00.500Z" }) })))
      .rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
  });

  it("rejects lower evidence revisions as retryable stale evidence", async () => {
    const store = await createStore(await temporaryFile(), "c".repeat(64));
    await store.acknowledge(request());

    await expect(store.acknowledge(request({ commitEvidence: evidence({ evidenceRevision: 0 }) })))
      .rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE", retryable: true });
  });

  it("returns an acknowledged generation for later evidence without advancing twice", async () => {
    const store = await createStore(await temporaryFile());
    const acknowledgement = await store.acknowledge(request());

    await expect(store.acknowledge(request({ commitEvidence: evidence({
      evidenceRevision: 2,
      observedAt: "2026-11-25T10:00:02.000Z",
      configurationDigest: "e".repeat(64),
    }) }))).resolves.toEqual(acknowledgement);
    await expect(store.current(profile)).resolves.toBe(1);
  });

  it("requires parseable timestamps and rejects observations before invocation while accepting equality", async () => {
    const store = await createStore(await temporaryFile());
    for (const invalidEvidence of [
      evidence({ invocationStartedAt: "not-a-date" }),
      evidence({ observedAt: "not-a-date" }),
    ]) {
      await expect(store.acknowledge(request({ commitEvidence: invalidEvidence })))
        .rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
    }
    await expect(store.acknowledge(request({ commitEvidence: evidence({
      invocationStartedAt: "2026-11-25T10:00:02.000Z",
      observedAt: "2026-11-25T10:00:01.000Z",
    }) }))).rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
    await expect(store.acknowledge(request({ commitEvidence: evidence({
      invocationStartedAt: observedAt,
      observedAt,
    }) }))).resolves.toMatchObject({ acknowledged: true, catalogGeneration: 1 });
  });

  it("reopens the complete envelope and replays the original acknowledgement", async () => {
    const filePath = await temporaryFile();
    const first = await createStore(filePath);
    const acknowledgement = await first.acknowledge(request());
    const reopened = await createStore(filePath);

    await expect(reopened.current(profile)).resolves.toBe(1);
    await expect(reopened.acknowledge(request())).resolves.toEqual(acknowledgement);
  });

  it("leaves the previous envelope authoritative when publication fails before rename", async () => {
    const filePath = await temporaryFile();
    const initial = await createStore(filePath);
    await initial.advanceDirectMutation(profile);
    const failingOperations: Partial<CatalogGenerationFileOperations> = {
      rename: () => Promise.reject(new Error("rename blocked")),
    };
    const failing = await createStore(filePath, matchingDigest, failingOperations);

    await expect(failing.advanceDirectMutation(profile)).rejects.toMatchObject({
      retryable: true,
      code: "SKILLS_CATALOG_GENERATION_PERSIST_FAILED",
    });
    await expect((await createStore(filePath)).current(profile)).resolves.toBe(1);
  });

  it("preserves a complete post-rename envelope but reports retryable failure and replays once", async () => {
    const filePath = await temporaryFile();
    const actualRename = rename;
    let failed = false;
    const failingOperations: Partial<CatalogGenerationFileOperations> = {
      rename: async (from, to) => {
        await actualRename(from, to);
        if (!failed) {
          failed = true;
          throw new Error("directory publication uncertain");
        }
      },
    };
    const interrupted = await createStore(filePath, matchingDigest, failingOperations);

    await expect(interrupted.acknowledge(request())).rejects.toMatchObject({
      retryable: true,
      code: "SKILLS_CATALOG_GENERATION_PERSIST_FAILED",
    });
    const reopened = await createStore(filePath);
    await expect(reopened.acknowledge(request())).resolves.toMatchObject({ acknowledged: true, catalogGeneration: 1 });
    await expect(reopened.current(profile)).resolves.toBe(1);
  });

  it("reports containing-directory sync failure without losing the renamed acknowledgement", async () => {
    const filePath = await temporaryFile();
    const failingOperations: Partial<CatalogGenerationFileOperations> = {
      open: async (path, flags, mode) => {
        const handle = await openFile(path, flags, mode);
        if (path !== dirname(filePath)) return handle;
        return {
          writeFile: (data, encoding) => handle.writeFile(data, encoding),
          sync: () => Promise.reject(new Error("directory fsync failed")),
          close: () => handle.close(),
        };
      },
    };
    const interrupted = await createStore(filePath, matchingDigest, failingOperations);

    await expect(interrupted.acknowledge(request())).rejects.toMatchObject({
      retryable: true,
      code: "SKILLS_CATALOG_GENERATION_PERSIST_FAILED",
    });
    await expect((await createStore(filePath)).acknowledge(request())).resolves.toMatchObject({
      acknowledged: true,
      catalogGeneration: 1,
    });
  });

  it.each(["directory sync", "completed rename"] as const)("recovers a failed %s on the same store before exposing its receipt", async (failurePoint) => {
    const filePath = await temporaryFile();
    let failPublication = false;
    let directorySyncAttempts = 0;
    const store = await createStore(filePath, matchingDigest, {
      rename: async (from, to) => {
        await rename(from, to);
        if (failPublication && failurePoint === "completed rename") throw new Error("rename completed before rejection");
      },
      open: async (path, flags, mode) => {
        const handle = await openFile(path, flags, mode);
        if (path !== dirname(filePath)) return handle;
        return {
          writeFile: (data, encoding) => handle.writeFile(data, encoding),
          sync: async () => {
            directorySyncAttempts += 1;
            if (failPublication) throw new Error("directory fsync failed");
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
    });
    await expect(store.advanceDirectMutation(profile)).resolves.toBe(1);
    failPublication = true;
    const persistenceFailure = { code: "SKILLS_CATALOG_GENERATION_PERSIST_FAILED", retryable: true };

    await expect(store.acknowledge(request())).rejects.toMatchObject(persistenceFailure);
    const attemptsAfterFailure = directorySyncAttempts;
    const retries: PromiseSettledResult<unknown>[] = await Promise.allSettled([store.current(profile), store.acknowledge(request())]);
    for (const retry of retries) {
      expect(retry.status).toBe("rejected");
      if (retry.status === "rejected") {
        expect(retry.reason).toMatchObject(persistenceFailure);
      }
    }
    expect(directorySyncAttempts).toBe(attemptsAfterFailure + 2);

    failPublication = false;
    const receipt = { acknowledged: true, mutationId: "mutation-1", catalogGeneration: 2 };
    await expect(store.acknowledge(request())).resolves.toEqual(receipt);
    await expect(store.current(profile)).resolves.toBe(2);
    await expect(store.acknowledge(request())).resolves.toEqual(receipt);
    await expect((await createStore(filePath)).acknowledge(request())).resolves.toEqual(receipt);
  });

  it("ignores unrenamed temporary files and refuses an invalid durable envelope", async () => {
    const filePath = await temporaryFile();
    const valid = await createStore(filePath);
    await valid.advanceDirectMutation(profile);
    await writeFile(join(dirname(filePath), ".catalog-generations.json.unrenamed.tmp"), "not json");
    const reopened = await createStore(filePath);
    await expect(reopened.current(profile)).resolves.toBe(1);
    await expect(readdir(dirname(filePath))).resolves.toContain(".catalog-generations.json.unrenamed.tmp");

    await writeFile(filePath, "{}");
    await expect((await createStore(filePath)).current(profile)).rejects.toBeInstanceOf(CatalogGenerationPersistenceError);
  });
});
