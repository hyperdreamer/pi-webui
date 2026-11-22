import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultSessionArchiveFilePath,
  SessionArchiveStore,
} from "../sessions/sessionArchiveStore.js";
import type { ArchiveOrphanReclaimResult } from "../sessions/sessionArchiveOrphan.js";
import {
  migrateLegacySessionArchive,
  type LegacySessionArchiveMigrationOptions,
  type LegacySessionArchiveMigrationResult,
} from "../sessions/sessionArchiveMigration.js";
import { createPiSessionManagerGateway, defaultPiSessionDir } from "../sessions/piSessionManagerGateway.js";
import { runSessionDaemonStartup } from "./sessionDaemonStartup.js";

const tempRoots: string[] = [];

describe("session daemon archive migration startup", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(tempRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  it("finishes an eligible migration before constructing PiSessionService, registering archive routes, or listening", async () => {
    const fixture = await createLegacyArchiveFixture();
    const logger = createLogger();
    const boundaries: string[] = [];
    const runtime = { ready: true };

    const startedRuntime = await runSessionDaemonStartup({
      logger,
      migrateArchive: () => migrateLegacySessionArchive(fixture.options),
      reclaimArchiveOrphans: () => Promise.resolve({ outcomes: [] }),
      createRuntime() {
        boundaries.push("construct-session-service");
        expectMigrationComplete(fixture);
        return runtime;
      },
      registerRoutes(createdRuntime) {
        boundaries.push("register-archive-routes");
        expect(createdRuntime).toBe(runtime);
        expectMigrationComplete(fixture);
      },
      listen(createdRuntime) {
        boundaries.push("listen");
        expect(createdRuntime).toBe(runtime);
        expectMigrationComplete(fixture);
        return Promise.resolve();
      },
    });

    expect(startedRuntime).toBe(runtime);
    expect(boundaries).toEqual([
      "construct-session-service",
      "register-archive-routes",
      "listen",
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      { archiveFileCount: 1 },
      "migrated legacy session archive to the configured PI_WEBUI_DATA_DIR",
    );
  });

  it("does not initialize archive consumers while a mutation-free eligibility check is pending", async () => {
    const logger = createLogger();
    const migration = deferred<LegacySessionArchiveMigrationResult>();
    const boundaries: string[] = [];

    const startup = runSessionDaemonStartup({
      logger,
      migrateArchive: () => migration.promise,
      reclaimArchiveOrphans: () => Promise.resolve({ outcomes: [] }),
      createRuntime() {
        boundaries.push("construct-session-service");
        return { ready: true };
      },
      registerRoutes() {
        boundaries.push("register-archive-routes");
      },
      listen() {
        boundaries.push("listen");
        return Promise.resolve();
      },
    });

    expect(boundaries).toEqual([]);
    migration.resolve({ status: "skipped", reason: "legacy-index-missing" });
    await startup;

    expect(boundaries).toEqual([
      "construct-session-service",
      "register-archive-routes",
      "listen",
    ]);
    expect(logger.debug).toHaveBeenCalledWith(
      { reason: "legacy-index-missing" },
      "legacy session archive migration is not eligible; continuing session daemon startup",
    );
  });

  it("warns and continues normal startup when eligibility inspection is inconclusive", async () => {
    const logger = createLogger();
    const inspectionError = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const createRuntime = vi.fn(() => ({ ready: true }));
    const registerRoutes = vi.fn();
    const listen = vi.fn(() => Promise.resolve());

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve<LegacySessionArchiveMigrationResult>({
        status: "skipped",
        reason: "inspection-failed",
        error: inspectionError,
      }),
      reclaimArchiveOrphans: () => Promise.resolve({ outcomes: [] }),
      createRuntime,
      registerRoutes,
      listen,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      { err: inspectionError, reason: "inspection-failed" },
      "could not inspect legacy session archive migration eligibility; continuing session daemon startup without migration",
    );
    expect(createRuntime).toHaveBeenCalledOnce();
    expect(registerRoutes).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  });

  it("logs an eligible migration failure and stops before archive consumers can mutate destination state", async () => {
    const logger = createLogger();
    const migrationError = new Error("copy failed");
    const rollbackError = new Error("rollback failed");
    const createRuntime = vi.fn(() => ({ ready: true }));
    const registerRoutes = vi.fn();
    const listen = vi.fn(() => Promise.resolve());

    await expect(runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve<LegacySessionArchiveMigrationResult>({
        status: "failed",
        phase: "publish-files",
        error: migrationError,
        rollbackErrors: [rollbackError],
      }),
      createRuntime,
      registerRoutes,
      listen,
    })).rejects.toThrow("Legacy session archive migration failed during publish-files; session daemon startup stopped");

    expect(logger.error).toHaveBeenCalledWith(
      {
        err: migrationError,
        phase: "publish-files",
        rollbackErrorCount: 1,
        rollbackErrors: [rollbackError],
      },
      "legacy session archive migration failed before commit and rollback was incomplete; stopping session daemon startup",
    );
    expect(createRuntime).not.toHaveBeenCalled();
    expect(registerRoutes).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("warns but starts from the committed destination when legacy cleanup is incomplete", async () => {
    const logger = createLogger();
    const cleanupError = new Error("legacy index could not be removed");
    const createRuntime = vi.fn(() => ({ ready: true }));
    const registerRoutes = vi.fn();
    const listen = vi.fn(() => Promise.resolve());

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve<LegacySessionArchiveMigrationResult>({
        status: "migrated",
        archiveFileCount: 2,
        cleanup: "incomplete",
        cleanupErrors: [cleanupError],
      }),
      reclaimArchiveOrphans: () => Promise.resolve({ outcomes: [] }),
      createRuntime,
      registerRoutes,
      listen,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      {
        archiveFileCount: 2,
        cleanupErrorCount: 1,
        cleanupErrors: [cleanupError],
      },
      "legacy session archive migration committed but cleanup was incomplete; continuing with the migrated destination archive",
    );
    expect(createRuntime).toHaveBeenCalledOnce();
    expect(registerRoutes).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  });

  it("runs archive orphan reclaim after migration and before runtime creation", async () => {
    const logger = createLogger();
    const boundaries: string[] = [];
    const runtime = { ready: true };

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => {
        boundaries.push("migration");
        return Promise.resolve({ status: "skipped", reason: "legacy-index-missing" });
      },
      reclaimArchiveOrphans: () => {
        boundaries.push("reclaim");
        return Promise.resolve({ outcomes: [] });
      },
      createRuntime() {
        boundaries.push("create");
        return runtime;
      },
      registerRoutes() {
        boundaries.push("routes");
      },
      listen() {
        boundaries.push("listen");
        return Promise.resolve();
      },
    });

    expect(boundaries).toEqual(["migration", "reclaim", "create", "routes", "listen"]);
  });

  it("waits for orphan reclaim before creating any runtime", async () => {
    const logger = createLogger();
    const reclaim = deferred<ArchiveOrphanReclaimResult>();
    const createRuntime = vi.fn(() => ({ ready: true }));
    const registerRoutes = vi.fn();
    const listen = vi.fn(() => Promise.resolve());

    const startup = runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({ status: "skipped", reason: "legacy-index-missing" }),
      reclaimArchiveOrphans: () => reclaim.promise,
      createRuntime,
      registerRoutes,
      listen,
    });

    await Promise.resolve();
    expect(createRuntime).not.toHaveBeenCalled();
    expect(registerRoutes).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();

    reclaim.resolve({ outcomes: [] });
    await startup;

    expect(createRuntime).toHaveBeenCalledOnce();
    expect(registerRoutes).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  });

  it("uses the configured archive store for the default startup reclaim", async () => {
    const fixture = await createArchiveOrphanFixture();
    vi.stubEnv("PI_WEBUI_DATA_DIR", fixture.dataRoot);
    const logger = createLogger();

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({ status: "skipped", reason: "legacy-index-missing" }),
      createRuntime() {
        expect(existsSync(fixture.originalPath)).toBe(false);
        return { ready: true };
      },
      registerRoutes: vi.fn(),
      listen() {
        return Promise.resolve();
      },
    });

    await expect(readFile(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: fixture.sessionId,
        originalPath: fixture.originalPath,
        byteLength: fixture.orphanBytes.length,
      }),
      "quarantined archived session metadata orphan",
    );
  });

  it("warns and continues startup after archive orphan reclaim rejects", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-sessiond-reclaim-reject-"));
    tempRoots.push(root);
    vi.stubEnv("PI_WEBUI_DATA_DIR", join(root, "managed-state"));
    const logger = createLogger();
    const failure = new Error("archive index unreadable");
    const createRuntime = vi.fn(() => ({ ready: true }));
    const registerRoutes = vi.fn();
    const listen = vi.fn(() => Promise.resolve());

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({ status: "skipped", reason: "legacy-index-missing" }),
      reclaimArchiveOrphans: () => Promise.reject(failure),
      createRuntime,
      registerRoutes,
      listen,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      { err: failure, archiveIndexPath: defaultSessionArchiveFilePath() },
      "could not reclaim archived session metadata orphans; continuing session daemon startup",
    );
    expect(createRuntime).toHaveBeenCalledOnce();
    expect(registerRoutes).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  });

  it("reports individual reclaim failures and continues startup", async () => {
    const logger = createLogger();
    const failure = new Error("quarantine failed");
    const originalPath = "/tmp/failed-session.jsonl";
    const quarantinePath = "/tmp/orphans/failed/session-info.jsonl";
    const result: ArchiveOrphanReclaimResult = {
      outcomes: [
        { status: "failed", sessionId: "failed-session", originalPath, error: failure },
        {
          status: "quarantined",
          orphan: {
            sessionId: "recovered-session",
            originalPath: "/tmp/recovered-session.jsonl",
            quarantinePath,
            byteLength: 42,
            sha256: "a".repeat(64),
          },
        },
      ],
    };

    const createRuntime = vi.fn(() => ({ ready: true }));
    const registerRoutes = vi.fn();
    const listen = vi.fn(() => Promise.resolve());

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({ status: "skipped", reason: "legacy-index-missing" }),
      reclaimArchiveOrphans: () => Promise.resolve(result),
      createRuntime,
      registerRoutes,
      listen,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      { sessionId: "failed-session", originalPath, err: failure },
      "could not reclaim archived session metadata orphan",
    );
    expect(logger.info).toHaveBeenCalledWith(
      {
        sessionId: "recovered-session",
        originalPath: "/tmp/recovered-session.jsonl",
        quarantinePath,
        byteLength: 42,
        sha256: "a".repeat(64),
      },
      "quarantined archived session metadata orphan",
    );
    expect(createRuntime).toHaveBeenCalledOnce();
    expect(registerRoutes).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  });

  it("removes the historical orphan before a backfill-shaped directory scan", async () => {
    const fixture = await createArchiveOrphanFixture();
    vi.stubEnv("PI_WEBUI_DATA_DIR", fixture.dataRoot);
    const logger = createLogger();
    let startupScan: string[] = [];

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({ status: "skipped", reason: "legacy-index-missing" }),
      createRuntime: () => scanBackfillDirectory(fixture.sessionDir).then((scan) => {
        startupScan = scan;
        return { ready: true };
      }),
      registerRoutes: vi.fn(),
      listen() {
        return Promise.resolve();
      },
    });

    expect(startupScan).toEqual([]);
    await fixture.store.restore(fixture.sessionId);
    await expect(scanBackfillDirectory(fixture.sessionDir)).resolves.toEqual([]);
    const gateway = createPiSessionManagerGateway({
      agentDir: fixture.agentDir,
      env: {},
      sessionDirEnvKeys: [],
    });
    await expect(gateway.list(fixture.cwd)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: fixture.sessionId })]),
    );
  });

  it("preserves unrelated invalid files and their backfill failure handling", async () => {
    const fixture = await createArchiveOrphanFixture(true);
    vi.stubEnv("PI_WEBUI_DATA_DIR", fixture.dataRoot);
    const logger = createLogger();
    let startupScan: string[] = [];

    await runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({ status: "skipped", reason: "legacy-index-missing" }),
      createRuntime: () => scanBackfillDirectory(fixture.sessionDir).then((scan) => {
        startupScan = scan;
        return { ready: true };
      }),
      registerRoutes: vi.fn(),
      listen() {
        return Promise.resolve();
      },
    });

    expect(startupScan).toEqual([fixture.invalidPath]);
    await expect(readFile(fixture.invalidPath, "utf8")).resolves.toBe(fixture.invalidBytes);
    await expect(readFile(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps a failed migration ahead of orphan reclaim and runtime creation", async () => {
    const logger = createLogger();
    const migrationError = new Error("copy failed");
    const reclaimArchiveOrphans = vi.fn(() => Promise.resolve({ outcomes: [] }));
    const createRuntime = vi.fn(() => ({ ready: true }));

    await expect(runSessionDaemonStartup({
      logger,
      migrateArchive: () => Promise.resolve({
        status: "failed",
        phase: "publish-files",
        error: migrationError,
        rollbackErrors: [],
      }),
      reclaimArchiveOrphans,
      createRuntime,
      registerRoutes: vi.fn(),
      listen() {
        return Promise.resolve();
      },
    })).rejects.toThrow("Legacy session archive migration failed during publish-files; session daemon startup stopped");

    expect(reclaimArchiveOrphans).not.toHaveBeenCalled();
    expect(createRuntime).not.toHaveBeenCalled();
  });
});

interface ArchiveOrphanFixture {
  dataRoot: string;
  agentDir: string;
  cwd: string;
  sessionDir: string;
  indexPath: string;
  originalPath: string;
  archivePath: string;
  sessionId: string;
  orphanBytes: Buffer;
  invalidPath: string;
  invalidBytes: string;
  store: SessionArchiveStore;
}

async function createArchiveOrphanFixture(includeInvalidFile = false): Promise<ArchiveOrphanFixture> {
  const root = await mkdtemp(join(tmpdir(), "pi-webui-sessiond-orphan-"));
  tempRoots.push(root);
  const dataRoot = join(root, "managed-state");
  const agentDir = join(root, "agent");
  const cwd = join(root, "workspace");
  const sessionId = "historical-session";
  const sessionDir = defaultPiSessionDir(cwd, agentDir);
  const archiveDir = join(dataRoot, "archived-sessions");
  const indexPath = join(dataRoot, "archived-sessions.json");
  const originalPath = join(sessionDir, `${sessionId}.jsonl`);
  const archivePath = join(archiveDir, `${sessionId}.jsonl`);
  const invalidPath = join(sessionDir, "unrelated-invalid.jsonl");
  const invalidBytes = "this is not a session\n";
  const archiveBytes = Buffer.from([
    JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00.000Z", cwd }),
    JSON.stringify({
      type: "message",
      id: "message-1",
      parentId: null,
      timestamp: "2026-01-01T00:00:01.000Z",
      message: { role: "user", content: "Recovered session" },
    }),
    "",
  ].join("\n"));
  const orphanBytes = Buffer.from(JSON.stringify({
    type: "session_info",
    id: "orphan-entry",
    parentId: null,
    timestamp: "2026-01-01T00:00:02.000Z",
    name: "Recovered session",
  }) + "\n");

  await mkdir(sessionDir, { recursive: true });
  await mkdir(archiveDir, { recursive: true });
  await writeFile(originalPath, orphanBytes);
  await writeFile(archivePath, archiveBytes);
  if (includeInvalidFile) await writeFile(invalidPath, invalidBytes);
  await writeFile(indexPath, `${JSON.stringify({ sessions: [{
    sessionId,
    cwd,
    archivedAt: "2026-01-01T00:00:03.000Z",
    originalPath,
    archivePath,
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-01T00:00:01.000Z",
    messageCount: 1,
    firstMessage: "Recovered session",
  }] }, null, 2)}\n`);

  return {
    dataRoot,
    agentDir,
    cwd,
    sessionDir,
    indexPath,
    originalPath,
    archivePath,
    sessionId,
    orphanBytes,
    invalidPath,
    invalidBytes,
    store: new SessionArchiveStore(indexPath, archiveDir),
  };
}

async function scanBackfillDirectory(sessionDir: string): Promise<string[]> {
  const failures: string[] = [];
  for (const file of (await readdir(sessionDir)).filter((entry) => entry.endsWith(".jsonl"))) {
    const path = join(sessionDir, file);
    try {
      const firstLine = (await readFile(path, "utf8")).split("\n", 1)[0] ?? "";
      const firstEntry: unknown = JSON.parse(firstLine);
      if (!isRecord(firstEntry) || firstEntry["type"] !== "session") throw new Error("Missing session header");
    } catch {
      failures.push(path);
    }
  }
  return failures;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface LegacyArchiveFixture {
  legacyIndexPath: string;
  legacyFilePath: string;
  destinationIndexPath: string;
  destinationFilePath: string;
  options: LegacySessionArchiveMigrationOptions;
}

async function createLegacyArchiveFixture(): Promise<LegacyArchiveFixture> {
  const root = await mkdtemp(join(tmpdir(), "pi-webui-sessiond-startup-"));
  tempRoots.push(root);
  const homeDir = join(root, "home");
  const legacyRoot = join(homeDir, ".pi-webui");
  const legacyArchiveDir = join(legacyRoot, "archived-sessions");
  const legacyIndexPath = join(legacyRoot, "archived-sessions.json");
  const legacyFilePath = join(legacyArchiveDir, "legacy-session.jsonl");
  const destinationRoot = join(root, "managed-state");
  const destinationIndexPath = join(destinationRoot, "archived-sessions.json");
  const destinationFilePath = join(destinationRoot, "archived-sessions", "legacy-session.jsonl");

  await mkdir(legacyArchiveDir, { recursive: true });
  await writeFile(legacyFilePath, "legacy session\n", "utf8");
  await writeFile(legacyIndexPath, `${JSON.stringify({
    sessions: [{
      sessionId: "legacy-session",
      cwd: join(root, "workspace"),
      archivedAt: "2026-01-01T00:00:00.000Z",
      archivePath: legacyFilePath,
    }],
  }, null, 2)}\n`, "utf8");

  return {
    legacyIndexPath,
    legacyFilePath,
    destinationIndexPath,
    destinationFilePath,
    options: {
      env: { PI_WEBUI_DATA_DIR: destinationRoot },
      cwd: root,
      homeDir,
      createAttemptId: () => "sessiond-startup-test",
    },
  };
}

function expectMigrationComplete(fixture: LegacyArchiveFixture): void {
  expect(existsSync(fixture.legacyIndexPath)).toBe(false);
  expect(existsSync(fixture.legacyFilePath)).toBe(false);
  expect(readFileSync(fixture.destinationFilePath, "utf8")).toBe("legacy session\n");
  expect(JSON.parse(readFileSync(fixture.destinationIndexPath, "utf8"))).toMatchObject({
    sessions: [{ archivePath: fixture.destinationFilePath }],
  });
}

function createLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
