import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createAssistantMessageEventStream,
  InMemoryCredentialStore,
  type AssistantMessage,
  type AuthCheck,
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  DefaultResourceLoader,
  SessionManager,
  createAgentSessionFromServices,
  type CreateAgentSessionRuntimeFactory,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExactModelSelection,
  SessionCreationSource,
  SessionModelPolicy,
} from "../../shared/apiTypes.js";
import {
  PiSessionService,
  type PiAgentSession,
  type PiSessionRuntime,
  type PiSessionManager,
  type PiSessionServiceDependencies,
} from "./piSessionService.js";
import { createPiSessionManagerGateway } from "./piSessionManagerGateway.js";
import {
  SessionArchiveStore,
  SessionArchiveIndexWriteError,
  type ArchiveSessionInput,
  type ArchivedSessionRecord,
  type SessionArchiveDiagnostic,
} from "./sessionArchiveStore.js";
import { SessionMetadataStore } from "./sessionMetadataStore.js";
import type { MetadataWriteResult, SessionManagerWriteLifecycle } from "./sessionManagerWriteGuard.js";
import {
  CapturingSessionEventHub,
  createTestModelRuntime,
  fakeAgentSessionServices,
  fakeRuntime,
  seedCredential,
  testModel,
  testModelRuntime,
} from "./piSessionService.testSupport.js";
import type { ResolvedUtilityModel } from "./utilityModelResolver.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
  };
});

const roots: string[] = [];
const services: PiSessionService[] = [];

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function utilityResolverFor(
  candidates: readonly ResolvedUtilityModel<ReturnType<typeof testModel>>[] = []
): NonNullable<PiSessionServiceDependencies["utilityModelResolver"]> {
  return {
    inspect: vi.fn().mockResolvedValue({ candidates, sessionModelOnly: false }),
    configuredCandidates: vi.fn().mockResolvedValue(candidates),
  };
}

function deferredTitleStream(modelId: string) {
  const stream = createAssistantMessageEventStream();
  return {
    stream,
    complete(text: string) {
      const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "anthropic-messages",
        provider: "anthropic",
        model: modelId,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      stream.push({ type: "done", reason: "stop", message });
      stream.end(message);
    },
  };
}

async function settleMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function makeFixture(sessionName = "session-race") {
  const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-restore-race-"));
  roots.push(root);
  const cwd = join(root, "workspace");
  await mkdir(cwd, { recursive: true });
  const sessionDirectory = join(root, "sessions");
  const gateway = createPiSessionManagerGateway({
    agentDir: join(root, "agent"),
    env: { HOME: root, PI_WEBUI_AGENT_SESSION_DIR: sessionDirectory },
    sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
  });
  const manager = SessionManager.create(cwd, sessionDirectory);
  const userEntryId = manager.appendMessage({
    role: "user",
    content: "Please fix the login bug",
    timestamp: 1,
  });
  const sessionFile = manager.getSessionFile();
  if (sessionFile === undefined) throw new Error("Expected a persisted session file");
  const archiveIndex = join(root, "state", "archived-sessions.json");
  const archiveDirectory = join(root, "state", "archived-sessions");
  const archiveStore = new SessionArchiveStore(archiveIndex, archiveDirectory);
  return {
    root,
    cwd,
    gateway,
    manager,
    sessionDirectory,
    userEntryId,
    sessionFile,
    archiveStore,
    archiveIndex,
    archiveDirectory,
    sessionName,
  };
}

async function makeFreshPromptFixture() {
  const fixture = await makeFixture();
  const previousSessionFile = fixture.sessionFile;
  const manager = requireSessionManager(fixture.gateway.create(fixture.cwd));
  manager.appendModelChange(testModel().provider, testModel().id);
  manager.appendThinkingLevelChange("off");
  const sessionFile = manager.getSessionFile();
  if (sessionFile === undefined) throw new Error("Expected a fresh session file path");
  if (fixture.gateway.commitInitialEntries === undefined) throw new Error("Expected initial-entry commit support");
  await fixture.gateway.commitInitialEntries(manager);
  await unlink(previousSessionFile);
  return { ...fixture, manager, sessionFile, userEntryId: "" };
}

function serviceFor(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  runtime?: PiSessionRuntime,
  overrides: Partial<PiSessionServiceDependencies> = {}
): PiSessionService {
  const service = new PiSessionService(new CapturingSessionEventHub(), {
    agentDir: join(fixture.root, "agent"),
    modelRuntime: testModelRuntime,
    archiveStore: fixture.archiveStore,
    ...(overrides.createAgentRuntime !== undefined
      ? { createAgentRuntime: overrides.createAgentRuntime }
      : runtime === undefined
        ? {}
        : { createAgentRuntime: () => Promise.resolve(runtime) }),
    sessionManager: fixture.gateway,
    utilityModelResolver: utilityResolverFor(),
    heartbeatIntervalMs: 60_000,
    ...overrides,
  });
  services.push(service);
  return service;
}


function privateService(service: PiSessionService) {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- exercise the service's private lifecycle seams without widening production exports.
  return service as unknown as {
    beginArchive(sessionId: string): void;
    endArchive(sessionId: string): void;
    archivingSessionIds: Map<string, number>;
    assertWritable(ref: { id: string; cwd: string }): Promise<void>;
    withArchiveMarkers<T>(ids: readonly string[], operation: () => Promise<T>): Promise<T>;
    active: Map<string, { runtime: PiSessionRuntime; unsubscribe: () => void }>;
    sessionManagerWriteLifecycle: SessionManagerWriteLifecycle;
    bindRuntime(
      active: { runtime: PiSessionRuntime; unsubscribe: () => void },
      session?: PiAgentSession,
      admission?: { admittedBeforeDisposal: true }
    ): void;
    getOrOpen(ref: { id: string; cwd: string }): Promise<PiAgentSession>;
    reserveSessionOpen(
      ref: { id: string; cwd: string },
      kind: "lookup",
      open: () => Promise<{ runtime: PiSessionRuntime; unsubscribe: () => void }>
    ): Promise<{ runtime: PiSessionRuntime; unsubscribe: () => void }>;
    isSessionEntryMutationActive(session: PiAgentSession): boolean;
    isModelPolicyMutationActive(session: PiAgentSession): boolean;
    forgetUnreadSessions(identities: readonly { sessionId: string; cwd: string }[]): Promise<void>;
    reportArchiveDiagnostic(diagnostic: SessionArchiveDiagnostic): void;
    resolveAvailableExactSelection(
      session: PiAgentSession,
      selection: ExactModelSelection
    ): Promise<{ model: ReturnType<typeof testModel>; selection: ExactModelSelection }>;
    closeActive(sessionId: string, policy?: { kind: "clear"; reason: "archive" }): Promise<void>;
    getOrOpenParentForSubsession(parentSessionId: string, childSessionId: string): Promise<PiAgentSession>;
    events: CapturingSessionEventHub;
    appendSessionCreationSource(
      session: PiAgentSession,
      source: SessionCreationSource
    ): MetadataWriteResult;
    appendSessionModelPolicy(
      session: PiAgentSession,
      policy: SessionModelPolicy
    ): MetadataWriteResult;
    persistSubsessionLink(link: {
      parentSessionId: string;
      childSessionId: string;
      childSessionFile?: string;
      parentSessionFile?: string;
      cwd?: string;
    }): void;
    persistSubsessionChildMarker(parentSessionId: string, childSessionId: string): void;
    registerVerifiedSubsession(link: {
      parentSessionId: string;
      childSessionId: string;
      childSessionFile?: string;
      parentSessionFile?: string;
      cwd?: string;
    }): Promise<void>;
    writeSessionName(
      session: PiAgentSession,
      name: string,
      description: "command session name" | "related session name"
    ): MetadataWriteResult;
    writeSessionMetadata(
      session: PiAgentSession,
      description: string,
      write: () => void
    ): MetadataWriteResult;
  };
}

async function expectPathMissing(path: string): Promise<void> {
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
}

function requireSessionManager(manager: PiSessionManager): SessionManager {
  if (!(manager instanceof SessionManager))
    throw new Error("Expected an SDK SessionManager in this integration fixture");
  return manager;
}

function makeRealSdkService(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  options: {
    appendDuringFactory?: boolean;
    dependencies?: Partial<PiSessionServiceDependencies>;
    setScopedModel?: boolean;
  } = {}
): {
  service: PiSessionService;
  runtime: { readonly current?: PiSessionRuntime | undefined };
  observedManagers: SessionManager[];
} {
  const observedManagers: SessionManager[] = [];
  const runtimeRef: { readonly current?: PiSessionRuntime | undefined } = {
    get current() {
      return [...privateService(service).active.values()].at(-1)?.runtime;
    },
  };
  const createRuntime: CreateAgentSessionRuntimeFactory = async (runtimeOptions) => {
    const manager = runtimeOptions.sessionManager;
    observedManagers.push(manager);
    if (options.appendDuringFactory === true) manager.appendSessionInfo("factory append");
    const services = {
      ...fakeAgentSessionServices(),
      cwd: runtimeOptions.cwd,
      ...(options.dependencies?.modelRuntime === undefined ? {} : { modelRuntime: options.dependencies.modelRuntime }),
    };
    const created = await createAgentSessionFromServices({
      services,
      sessionManager: manager,
      model: testModel(),
    });
    if (options.setScopedModel === true)
      created.session.setScopedModels([{ model: testModel(), thinkingLevel: "off" }]);
    return { ...created, services, diagnostics: [] };
  };
  const service = serviceFor(fixture, undefined, {
    createRuntime,
    ...options.dependencies,
  });
  return { service, runtime: runtimeRef, observedManagers };
}

async function expectBackfillSessionDirectory(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  expectedSessionId?: string
): Promise<void> {
  const activeSessionIds: string[] = [];
  for (const name of await readdir(fixture.sessionDirectory)) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(fixture.sessionDirectory, name);
    const firstLine = (await readFile(path, "utf8")).split("\n", 1)[0] ?? "";
    const header: unknown = JSON.parse(firstLine);
    if (!isRecord(header)) throw new Error(`Invalid active session header in ${path}`);
    const id = header["id"];
    expect(header["type"]).toBe("session");
    if (typeof id !== "string") throw new Error(`Invalid active session header in ${path}`);
    activeSessionIds.push(id);
  }
  if (expectedSessionId !== undefined) expect(activeSessionIds).toContain(expectedSessionId);
}

async function expectArchivedTranscriptRestorable(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  service: PiSessionService,
  sessionId: string,
  sessionFile: string,
  originalBytes: Buffer
): Promise<void> {
  await expectPathMissing(sessionFile);
  await expectBackfillSessionDirectory(fixture);
  const record = await fixture.archiveStore.get(sessionId);
  if (record?.archivePath === undefined) throw new Error("Expected archived transcript");
  expect(await readFile(record.archivePath)).toEqual(originalBytes);
  await service.restore({ id: sessionId, cwd: fixture.cwd });
  const restored = await readFile(sessionFile, "utf8");
  expect(JSON.parse(restored.split("\n")[0] ?? "{}")).toMatchObject({ type: "session", id: sessionId });
  expect(SessionManager.open(sessionFile).getSessionId()).toBe(sessionId);
  await expectBackfillSessionDirectory(fixture, sessionId);
  expect((await fixture.gateway.list(fixture.cwd)).map((session) => session.id)).toContain(sessionId);
}

function observeArchiveClose(service: PiSessionService) {
  const surface = privateService(service);
  const marked = deferred();
  const beginArchive = surface.beginArchive.bind(surface);
  vi.spyOn(surface, "beginArchive").mockImplementation((sessionId) => {
    beginArchive(sessionId);
    marked.resolve();
  });
  const closeActive = surface.closeActive.bind(surface);
  const observation = { finished: false };
  vi.spyOn(surface, "closeActive").mockImplementation(async (sessionId, policy) => {
    try {
      await closeActive(sessionId, policy);
    } finally {
      observation.finished = true;
    }
  });
  return { marked: marked.promise, observation };
}

async function holdHeaderOpen(sessionFile: string) {
  const started = deferred();
  const release = deferred();
  const { open } = await vi.importActual<typeof fs>("node:fs/promises");
  let held = false;
  vi.mocked(fs.open).mockImplementation(async (...args) => {
    const file = await open(...args);
    if (args[0] === sessionFile && args[1] === "r" && !held) {
      held = true;
      started.resolve();
      await release.promise;
    }
    return file;
  });
  return { started: started.promise, release: () => { release.resolve(); } };
}

async function makeTrackedFixture() {
  const fixture = await makeFixture();
  const childManager = SessionManager.create(fixture.cwd, fixture.sessionDirectory, {
    parentSession: fixture.sessionFile,
  });
  childManager.appendMessage({ role: "user", content: "Tracked work", timestamp: 2 });
  const childFile = childManager.getSessionFile();
  if (childFile === undefined) throw new Error("Expected a child transcript");
  const parentId = fixture.manager.getSessionId();
  const childId = childManager.getSessionId();
  fixture.manager.appendCustomEntry("pi-webui.subsession.link", {
    version: 1,
    spawnedBySessionId: parentId,
    spawnedSessionId: childId,
    spawnedSessionFile: childFile,
    cwd: fixture.cwd,
  });
  childManager.appendCustomEntry("pi-webui.subsession.spawned", {
    version: 1,
    spawnedBySessionId: parentId,
    spawnedSessionId: childId,
  });
  const parent = fakeRuntime(parentId, { sessionManager: fixture.manager, sessionFile: fixture.sessionFile });
  const child = fakeRuntime(childId, { sessionManager: childManager, sessionFile: childFile });
  const createRuntime = vi.fn<NonNullable<PiSessionServiceDependencies["createAgentRuntime"]>>(
    (_factory, options) => Promise.resolve(
      options.sessionManager.getSessionId() === parentId ? parent.runtime : child.runtime
    )
  );
  const service = serviceFor(fixture, undefined, { createAgentRuntime: createRuntime });
  return { fixture, service, parent, child, childFile, createRuntime };
}

type ArchiveEntryPoint = "single" | "bulk" | "tree" | "cleanup";

async function addPersistedSession(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  options: { parentSession?: string; cwd?: string } = {}
) {
  const cwd = options.cwd ?? fixture.cwd;
  await mkdir(cwd, { recursive: true });
  const manager = SessionManager.create(cwd, fixture.sessionDirectory,
    options.parentSession === undefined ? undefined : { parentSession: options.parentSession });
  manager.appendMessage({ role: "user", content: "Additional persisted work", timestamp: 2 });
  const path = manager.getSessionFile();
  if (path === undefined) throw new Error("Expected additional persisted transcript");
  return { manager, path, id: manager.getSessionId(), cwd };
}

async function archiveExecution(entryPoint: ArchiveEntryPoint) {
  const fixture = await makeFixture();
  const targets = [{ manager: fixture.manager, path: fixture.sessionFile,
    id: fixture.manager.getSessionId(), cwd: fixture.cwd }];
  if (entryPoint !== "single") {
    targets.push(await addPersistedSession(fixture, {
      ...(entryPoint === "tree" ? { parentSession: fixture.sessionFile } : {}),
    }));
  }
  const unaffected = await addPersistedSession(fixture, { cwd: join(fixture.root, "other-workspace") });
  const { service, observedManagers } = makeRealSdkService(fixture, {
    dependencies: { now: () => new Date("2099-01-01T00:00:00Z") },
  });
  for (const target of targets) await service.status({ id: target.id, cwd: target.cwd });
  const refs = targets.map(({ id, cwd }) => ({ id, cwd }));
  const rootRef = refs[0];
  if (rootRef === undefined) throw new Error("Expected an archive target");
  const run = () => {
    switch (entryPoint) {
      case "single": return service.archive(rootRef);
      case "bulk": return service.archiveMany(refs);
      case "tree": return service.archiveTree(rootRef);
      case "cleanup": return service.cleanup({ thresholds: { archiveIdleDays: 1 }, projectCwds: [fixture.cwd] });
    }
  };
  return { fixture, targets, unaffected, service, observedManagers, run };
}

async function expectFreshMetadataWrite(
  service: PiSessionService,
  target: { id: string; cwd: string; path: string }
): Promise<void> {
  await expect(service.runCommand({ id: target.id, cwd: target.cwd }, "/name reopened after failure"))
    .resolves.toMatchObject({ type: "done" });
  expect(SessionManager.open(target.path).getEntries()).toContainEqual(
    expect.objectContaining({ type: "session_info", name: "reopened after failure" })
  );
}

async function expectArchiveFailureRelease(
  entryPoint: ArchiveEntryPoint,
  phase: "pre-commit" | "post-commit"
): Promise<void> {
  const execution = await archiveExecution(entryPoint);
  const { fixture, service, targets, unaffected, observedManagers } = execution;
  const originalBytes = await Promise.all(targets.map(({ path }) => readFile(path)));
  const failure = new Error(`${phase} ${entryPoint} failure`);
  const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  if (phase === "pre-commit") {
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      if (to === fixture.archiveIndex) throw failure;
      return actualFs.rename(from, to);
    });
  } else {
    vi.mocked(fs.unlink).mockImplementation(async (path) => {
      if (path === targets[0]?.path) throw failure;
      return actualFs.unlink(path);
    });
  }
  if (entryPoint === "bulk") {
    await expect(execution.run()).resolves.toMatchObject({
      archivedSessionIds: [],
      failures: targets.map(({ id }) => ({ sessionId: id, error: failure.message })),
    });
  } else {
    await expect(execution.run()).rejects.toThrow(failure.message);
  }
  vi.mocked(fs.rename).mockImplementation(actualFs.rename);
  vi.mocked(fs.unlink).mockImplementation(actualFs.unlink);
  expect(privateService(service).archivingSessionIds.size).toBe(0);
  for (const [index, target] of targets.entries()) {
    const sourceBytes = await readFile(target.path).catch((error: unknown) => {
      expect(error).toMatchObject({ code: "ENOENT" });
      return undefined;
    });
    if (sourceBytes !== undefined || phase === "pre-commit") expect(sourceBytes).toEqual(originalBytes[index]);
    const manager = observedManagers[index];
    if (manager === undefined) throw new Error("Expected a retired runtime manager");
    manager.appendSessionInfo("old runtime stays fenced");
    if (sourceBytes === undefined) await expectPathMissing(target.path);
    else expect(await readFile(target.path)).toEqual(sourceBytes);
    const record = await fixture.archiveStore.get(target.id);
    if (phase === "pre-commit") {
      expect(record).toBeUndefined();
      await expectFreshMetadataWrite(service, target);
    } else {
      if (record?.archivePath === undefined) throw new Error("Expected committed archive");
      expect(await readFile(record.archivePath)).toEqual(originalBytes[index]);
      await expect(service.runCommand({ id: target.id, cwd: target.cwd }, "/name refused"))
        .rejects.toThrow(new Error("Archived sessions are read-only. Restore the session to continue."));
    }
  }
  await expectFreshMetadataWrite(service, unaffected);
}

async function postArchiveSweep(
  mode: "single" | "native-batch" | "fallback-batch",
  candidate: "historical" | "other" | "root-sync-failure"
) {
  const fixture = await makeFixture();
  const receivers: unknown[] = [];
  const logger = {
    info: vi.fn<(details: Record<string, unknown>, message: string) => void>(function (this: unknown) { receivers.push(this); }),
    warn: vi.fn<(details: Record<string, unknown>, message: string) => void>(function (this: unknown) { receivers.push(this); }),
  };
  const diagnostics: SessionArchiveDiagnostic[] = [];
  const store = new SessionArchiveStore(fixture.archiveIndex, fixture.archiveDirectory, {
    onDiagnostic: (diagnostic) => {
      diagnostics.push(diagnostic);
      privateService(service).reportArchiveDiagnostic(diagnostic);
    },
  });
  const repository = {
    list: store.list.bind(store), get: store.get.bind(store), archive: store.archive.bind(store),
    restore: store.restore.bind(store), isArchived: store.isArchived.bind(store),
    reclaimOrphan: store.reclaimOrphan.bind(store),
    ...(mode === "fallback-batch" ? {} : { archiveMany: store.archiveMany.bind(store) }),
  };
  const { service } = makeRealSdkService(fixture, { dependencies: { archiveStore: repository, logger } });
  const sessionId = fixture.manager.getSessionId();
  const ref = { id: sessionId, cwd: fixture.cwd };
  await service.status(ref);
  const archiveBytes = await readFile(fixture.sessionFile);
  let candidateBytes = Buffer.alloc(0);
  const archiveMany = store.archiveMany.bind(store);
  const failure = new Error("orphan root directory sync failed");
  const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  vi.spyOn(store, "archiveMany").mockImplementation(async (inputs) => {
    const records = await archiveMany(inputs);
    const record = records[0];
    if (record?.archivePath === undefined) throw new Error("Expected archived source");
    const parentId = SessionManager.open(record.archivePath).getLeafId();
    candidateBytes = Buffer.from(candidate === "other" ? "ordinary post-archive file\n" : `${JSON.stringify({
      type: "session_info", id: "orphan-entry", parentId,
      timestamp: "2026-11-21T12:00:03.000Z", name: "Generated session title",
    })}\n`);
    await writeFile(fixture.sessionFile, candidateBytes);
    if (candidate === "root-sync-failure") {
      vi.mocked(fs.open).mockImplementation(async (...args) => {
        const handle = await actualFs.open(...args);
        if (args[0] === fixture.archiveDirectory)
          vi.spyOn(handle, "sync").mockRejectedValue(failure);
        return handle;
      });
    }
    return records;
  });
  // Bind after installing the observer so native and fallback batches exercise the same disk barrier.
  if ("archiveMany" in repository) repository.archiveMany = store.archiveMany.bind(store);
  const reclaim = vi.spyOn(repository, "reclaimOrphan");
  if (mode === "single") await service.archive(ref);
  else await expect(service.archiveMany([ref])).resolves.toMatchObject({ archivedSessionIds: [sessionId], failures: [] });
  expect(reclaim).toHaveBeenCalledExactlyOnceWith(sessionId);
  expect(privateService(service).archivingSessionIds.size).toBe(0);
  expect(receivers.every((receiver) => receiver === logger)).toBe(true);
  const record = await store.get(sessionId);
  if (record?.archivePath === undefined) throw new Error("Expected retained archive record");
  expect(await readFile(record.archivePath)).toEqual(archiveBytes);
  return { fixture, service, record, archiveBytes, candidateBytes, diagnostics, logger, failure };
}

afterEach(async () => {
  vi.restoreAllMocks();
  const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  vi.mocked(fs.rename).mockReset().mockImplementation(actualFs.rename);
  vi.mocked(fs.unlink).mockReset().mockImplementation(actualFs.unlink);
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("PiSessionService archive and restore lifecycle races", () => {
  it("rejects a deferred policy append after archive releases its marker", async () => {
    const fixture = await makeFixture();
    const { service, runtime } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    const ref = { id: sessionId, cwd: fixture.cwd };
    await service.status(ref);
    if (runtime.current === undefined) throw new Error("Expected SDK runtime");
    const oldSession = runtime.current.session;
    vi.spyOn(testModelRuntime, "getAvailableSnapshot").mockReturnValue([testModel()]);
    const setModel = vi.spyOn(oldSession, "setModel");
    const surface = privateService(service);
    const validation = surface.resolveAvailableExactSelection.bind(surface);
    const started = deferred();
    const release = deferred();
    vi.spyOn(surface, "resolveAvailableExactSelection").mockImplementationOnce(async (session, selection) => {
      const target = await validation(session, selection);
      started.resolve();
      await release.promise;
      return target;
    });
    const selection: ExactModelSelection = {
      model: { provider: testModel().provider, id: testModel().id }, thinkingLevel: "off",
    };
    const changing = Promise.allSettled([service.setModelPolicy(ref, { mode: "exact", exact: selection })]);
    try {
      await started.promise;
      const bytes = await readFile(fixture.sessionFile);
      await service.archive(ref);
      expect(surface.archivingSessionIds.size).toBe(0);
      release.resolve();
      expect(await changing).toMatchObject([
        { status: "rejected", reason: { message: "Session runtime is retired. Open the session again to continue." } },
      ]);
      expect(setModel).not.toHaveBeenCalled();
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, bytes);
    } finally {
      release.resolve();
      await changing;
    }
  });

  it("rejects a deferred Exact model route after archive releases its marker", async () => {
    const fixture = await makeFixture();
    const { service, runtime } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    const ref = { id: sessionId, cwd: fixture.cwd };
    await service.status(ref);
    if (runtime.current === undefined) throw new Error("Expected SDK runtime");
    const setter = vi.spyOn(runtime.current.session, "setModel");
    const started = deferred();
    const release = deferred();
    const refresh = testModelRuntime.refresh.bind(testModelRuntime);
    vi.spyOn(testModelRuntime, "refresh").mockImplementationOnce(async (options) => {
      const result = await refresh(options);
      started.resolve();
      await release.promise;
      return result;
    });
    const changing = Promise.allSettled([service.setModel(ref, testModel().provider, testModel().id)]);
    try {
      await started.promise;
      const bytes = await readFile(fixture.sessionFile);
      await service.archive(ref);
      expect(privateService(service).archivingSessionIds.size).toBe(0);
      release.resolve();
      expect(await changing).toMatchObject([
        { status: "rejected", reason: { message: "Session runtime is retired. Open the session again to continue." } },
      ]);
      expect(setter).not.toHaveBeenCalled();
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, bytes);
    } finally {
      release.resolve();
      await changing;
    }
  });

  it("suppresses an SDK custom-message drain after teardown and marker release", async () => {
    const fixture = await makeFixture();
    const { service, runtime } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    const ref = { id: sessionId, cwd: fixture.cwd };
    await service.status(ref);
    if (runtime.current === undefined) throw new Error("Expected SDK runtime");
    // Drive the real SDK settled-action queue while holding its extension event boundary.
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the SDK settled boundary is private and has no public idle-event trigger.
    const sdk = runtime.current.session as PiAgentSession & {
      _emitAgentSettled(): Promise<void>;
      extensionRunner: { emit(event: { type: string }): Promise<unknown> };
    };
    const settled = deferred();
    const release = deferred();
    const emit = sdk.extensionRunner.emit.bind(sdk.extensionRunner);
    vi.spyOn(sdk.extensionRunner, "emit").mockImplementation(async (event) => {
      if (event.type === "agent_settled") {
        settled.resolve();
        await release.promise;
      }
      return emit(event);
    });
    const append = vi.spyOn(requireSessionManager(sdk.sessionManager), "appendCustomMessageEntry");
    const draining = sdk._emitAgentSettled();
    try {
      await settled.promise;
      const delivery = { triggerTurn: true };
      await sdk.sendCustomMessage({ customType: "test.settled", content: "queued notice", display: true }, delivery);
      expect(append).not.toHaveBeenCalled();
      const bytes = await readFile(fixture.sessionFile);
      await service.archive(ref);
      expect(privateService(service).archivingSessionIds.size).toBe(0);
      // The SDK captures delivery options by reference. Drain as a non-turn message
      // so the real append runs even after dispose disconnected agent-event persistence.
      delivery.triggerTurn = false;
      release.resolve();
      await draining;
      expect(append).toHaveBeenCalled();
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, bytes);
    } finally {
      release.resolve();
      await draining;
    }
  });

  it("suppresses a parent notification after its asynchronous open was retired", async () => {
    const { fixture, service, parent, child } = await makeTrackedFixture();
    await service.status({ id: child.session.sessionId, cwd: fixture.cwd });
    const surface = privateService(service);
    const getParent = surface.getOrOpenParentForSubsession.bind(surface);
    const started = deferred();
    const release = deferred();
    const open = vi.spyOn(surface, "getOrOpenParentForSubsession").mockImplementationOnce(async (...args) => {
      const session = await getParent(...args);
      started.resolve();
      await release.promise;
      return session;
    });
    child.session.isStreaming = true;
    child.emit({ type: "agent_start" });
    child.session.isStreaming = false;
    child.emit({ type: "agent_end" });
    try {
      await started.promise;
      const bytes = await readFile(fixture.sessionFile);
      await service.archive({ id: parent.session.sessionId, cwd: fixture.cwd });
      expect(surface.archivingSessionIds.size).toBe(0);
      release.resolve();
      await open.mock.results[0]?.value;
      await settleMicrotasks();
      expect(parent.calls.sendCustomMessage).toEqual([]);
      await expectArchivedTranscriptRestorable(fixture, service, parent.session.sessionId, fixture.sessionFile, bytes);
    } finally {
      release.resolve();
    }
  });

  it("finishes retired runtime teardown when a pending open reveals busy archive work", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager, sessionFile: fixture.sessionFile,
    });
    let first = true;
    const service = serviceFor(fixture, undefined, {
      createAgentRuntime: (_factory, options) => {
        if (first) {
          first = false;
          return Promise.resolve(fake.runtime);
        }
        const manager = requireSessionManager(options.sessionManager);
        const fresh = fakeRuntime(manager.getSessionId(), {
          sessionManager: manager,
          sessionFile: fixture.sessionFile,
          setSessionName: (name) => { manager.appendSessionInfo(name); },
        });
        return Promise.resolve(fresh.runtime);
      },
    });
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);
    const surface = privateService(service);
    const active = surface.active.get(ref.id);
    if (active === undefined) throw new Error("Expected an active runtime");
    const started = deferred();
    const release = deferred();
    const pending = surface.reserveSessionOpen({ ...ref, id: ref.id.slice(0, 8) }, "lookup", async () => {
      started.resolve();
      await release.promise;
      fake.session.isStreaming = true;
      return active;
    });
    await started.promise;
    const close = observeArchiveClose(service);
    const archive = vi.spyOn(fixture.archiveStore, "archiveMany");
    const archiving = service.archiveMany([ref]);
    try {
      await close.marked;
      await settleMicrotasks();
      expect(close.observation.finished).toBe(false);
      release.resolve();
      await pending;
      await expect(archiving).resolves.toMatchObject({ archivedSessionIds: [], failures: [
        { sessionId: ref.id, error: "Stop current session activity before archiving" },
      ] });
      expect(fake.calls.abort).toBe(1);
      expect(fake.calls.dispose).toBe(1);
      expect(archive).not.toHaveBeenCalled();
      expect(await fixture.archiveStore.get(ref.id)).toBeUndefined();
      expect(service.activeCount()).toBe(0);
      expect(surface.archivingSessionIds.size).toBe(0);
      await expectFreshMetadataWrite(service, { ...ref, path: fixture.sessionFile });
    } finally {
      release.resolve();
      await Promise.allSettled([pending, archiving]);
    }
  });

  it("refuses create binding while its id is being archived", async () => {
    for (const barrier of ["construction", "binding"] as const) {
      const fixture = await makeFixture();
      const bytes = await readFile(fixture.sessionFile);
      const started = deferred();
      const release = deferred();
      const fake = fakeRuntime(fixture.manager.getSessionId(), {
        sessionManager: fixture.manager, sessionFile: fixture.sessionFile,
      });
      if (barrier === "binding") fake.session.bindExtensions = async () => {
        started.resolve();
        await release.promise;
      };
      const service = serviceFor(fixture, undefined, {
        createAgentRuntime: async () => {
          if (barrier === "construction") { started.resolve(); await release.promise; }
          return fake.runtime;
        },
      });
      const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
      const opening = Promise.allSettled([service.status(ref)]);
      const close = observeArchiveClose(service);
      let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;
      try {
        await started.promise;
        archiving = service.archiveMany([ref]);
        await close.marked;
        await settleMicrotasks();
        expect(close.observation.finished).toBe(false);
        release.resolve();
        expect(await opening).toMatchObject([
          { status: "rejected", reason: { message: "Session archive or restore is in progress. Try again when it finishes." } },
        ]);
        expect(await archiving).toMatchObject({ archivedSessionIds: [ref.id], failures: [] });
        expect(fake.calls.dispose).toBe(1);
        expect(service.activeCount()).toBe(0);
        fixture.manager.appendSessionInfo("late factory append");
        await expectArchivedTranscriptRestorable(fixture, service, ref.id, fixture.sessionFile, bytes);
      } finally {
        release.resolve();
        await Promise.allSettled([opening, archiving]);
      }
    }
  });

  it("refuses archive while an entry mutation is active", async () => {
    const fixture = await makeFixture();
    const shellStarted = deferred();
    const releaseShell = deferred();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager, sessionFile: fixture.sessionFile,
      executeBash: async () => {
        shellStarted.resolve();
        await releaseShell.promise;
        fixture.manager.appendCustomEntry("test.shell", {});
        return { output: "done", exitCode: 0, cancelled: false, truncated: false };
      },
    });
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);
    const inputStarted = deferred();
    const releaseInput = deferred();
    const list = fixture.gateway.list.bind(fixture.gateway);
    vi.spyOn(fixture.gateway, "list").mockImplementationOnce(async (cwd) => {
      const sessions = await list(cwd);
      inputStarted.resolve();
      await releaseInput.promise;
      return sessions;
    });
    const archive = vi.spyOn(fixture.archiveStore, "archive");
    const archiving = Promise.allSettled([service.archive(ref)]);
    try {
      await inputStarted.promise;
      await service.shell(ref, "!fixture-command");
      await shellStarted.promise;
      releaseInput.resolve();
      expect(await archiving).toMatchObject([
        { status: "rejected", reason: { message: "Stop current session activity before archiving" } },
      ]);
      expect(archive).not.toHaveBeenCalled();
      expect(fake.calls.abort).toBe(0);
      expect(fake.calls.dispose).toBe(0);
      releaseShell.resolve();
      await settleMicrotasks();
      expect(SessionManager.open(fixture.sessionFile).getEntries()).toContainEqual(
        expect.objectContaining({ type: "custom", customType: "test.shell" })
      );
      await service.archive(ref);
      await service.restore(ref);
    } finally {
      releaseInput.resolve();
      releaseShell.resolve();
      await archiving;
    }
  });

  it("refuses archive while a model-policy mutation is active", async () => {
    const fixture = await makeFixture();
    const started = deferred();
    const release = deferred();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager, sessionFile: fixture.sessionFile,
      setModel: async () => { started.resolve(); await release.promise; },
    });
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    const archive = vi.spyOn(fixture.archiveStore, "archive");
    vi.spyOn(testModelRuntime, "getAvailableSnapshot").mockReturnValue([testModel()]);
    const changing = Promise.allSettled([service.setModelPolicy(ref, { mode: "exact", exact: {
      model: { provider: testModel().provider, id: testModel().id }, thinkingLevel: "off",
    } })]);
    try {
      await started.promise;
      expect(privateService(service).isModelPolicyMutationActive(fake.session)).toBe(true);
      expect(privateService(service).isSessionEntryMutationActive(fake.session)).toBe(true);
      await expect(service.archive(ref)).rejects.toThrow("Stop current session activity before archiving");
      expect(archive).not.toHaveBeenCalled();
      expect(fake.calls.dispose).toBe(0);
      release.resolve();
      expect(await changing).toMatchObject([{ status: "fulfilled" }]);
      expect(fixture.manager.getEntries()).toContainEqual(
        expect.objectContaining({ type: "custom", customType: "pi-webui.model-policy" })
      );
      await service.archive(ref);
      await service.restore(ref);
    } finally {
      release.resolve();
      await changing;
    }
  });

  it("archives successfully while holding its own tree-exclusive reservation", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    await service.status({ id: sessionId, cwd: fixture.cwd });
    const bytes = await readFile(fixture.sessionFile);
    await service.archive({ id: sessionId, cwd: fixture.cwd });
    await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, bytes);
  });

  it("serializes detach-parent file rewriting before archive removal", async () => {
    const fixture = await makeFixture();
    const child = await addPersistedSession(fixture, { parentSession: fixture.sessionFile });
    const started = deferred();
    const release = deferred();
    let rewritten: Buffer | undefined;
    const metadataStore = new SessionMetadataStore(join(fixture.root, "state", "session-metadata.json"));
    const { service } = makeRealSdkService(fixture, { dependencies: {
      metadataStore,
      clearParentSession: async (path) => {
        const content = await readFile(path, "utf8");
        const lines = content.trimEnd().split("\n");
        const header: unknown = JSON.parse(lines[0] ?? "{}");
        if (!isRecord(header)) throw new Error("Expected a session header");
        delete header["parentSession"];
        lines[0] = JSON.stringify(header);
        started.resolve();
        await release.promise;
        rewritten = Buffer.from(`${lines.join("\n")}\n`);
        await writeFile(path, rewritten);
      },
    } });
    const ref = { id: child.id, cwd: fixture.cwd };
    const detach = service.detachParent(ref);
    const archive = vi.spyOn(fixture.archiveStore, "archive");
    let archiving: Promise<void> | undefined;
    try {
      await started.promise;
      const opening = vi.spyOn(privateService(service), "getOrOpen");
      archiving = service.archive(ref);
      await settleMicrotasks();
      expect(opening).not.toHaveBeenCalled();
      expect(archive).not.toHaveBeenCalled();
      expect(await readFile(child.path, "utf8")).toContain('"parentSession"');
      release.resolve();
      await Promise.all([detach, archiving]);
      expect(await metadataStore.get(child.path)).toEqual({});
      if (rewritten === undefined) throw new Error("Expected completed detach rewrite");
      await expectArchivedTranscriptRestorable(fixture, service, child.id, child.path, rewritten);
      expect(SessionManager.open(child.path).getHeader()?.parentSession).toBeUndefined();
    } finally {
      release.resolve();
      await Promise.allSettled([detach, archiving]);
    }
  });

  it("releases the marker after a pre-commit single archive failure", async () => {
    await expectArchiveFailureRelease("single", "pre-commit");
  });

  it("releases the marker after a pre-commit bulk archive failure", async () => {
    await expectArchiveFailureRelease("bulk", "pre-commit");
  });

  it("releases the marker after a pre-commit tree archive failure", async () => {
    await expectArchiveFailureRelease("tree", "pre-commit");
  });

  it("releases the marker after a pre-commit cleanup failure", async () => {
    await expectArchiveFailureRelease("cleanup", "pre-commit");
  });

  it("keeps a session read-only after a post-commit single archive failure", async () => {
    await expectArchiveFailureRelease("single", "post-commit");
  });

  it("keeps sessions read-only after a post-commit bulk archive failure", async () => {
    await expectArchiveFailureRelease("bulk", "post-commit");
  });

  it("keeps sessions read-only after a post-commit tree archive failure", async () => {
    await expectArchiveFailureRelease("tree", "post-commit");
  });

  it("keeps sessions read-only after a post-commit cleanup failure", async () => {
    await expectArchiveFailureRelease("cleanup", "post-commit");
  });

  it("reports the affected-record state for each index write operation", async () => {
    const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
    for (const operation of ["archive", "restore", "delete"] as const) {
      for (const state of ["intended", "previous", "mixed", "unknown"] as const) {
        vi.mocked(fs.open).mockImplementation(actualFs.open);
        const fixture = await makeFixture();
        const additional = await addPersistedSession(fixture);
        const listed = await fixture.gateway.list(fixture.cwd);
        const inputs: ArchiveSessionInput[] = listed.map((entry) => ({
          sessionId: entry.id, cwd: entry.cwd, path: entry.path,
          created: entry.created.toISOString(), modified: entry.modified.toISOString(),
          messageCount: entry.messageCount, firstMessage: entry.firstMessage,
        }));
        // Archive controls update an existing ID and add another ID in the same write.
        if (operation === "archive") {
          const input = inputs.find((item) => item.sessionId === fixture.manager.getSessionId());
          if (input === undefined) throw new Error("Expected the existing archive input");
          const source = await readFile(input.path);
          await fixture.archiveStore.archive(input);
          await writeFile(input.path, source);
          input.name = "updated archive record";
        } else {
          await fixture.archiveStore.archiveMany(inputs);
        }
        const previous = await fixture.archiveStore.list();
        const sessionId = fixture.manager.getSessionId();
        const affectedIds = operation === "restore" ? [sessionId] : inputs.map((input) => input.sessionId);
        const failure = new Error(`${operation} index directory sync failed`);
        vi.mocked(fs.open).mockImplementation(async (...args) => {
          const handle = await actualFs.open(...args);
          if (args[0] === dirname(fixture.archiveIndex)) {
            vi.spyOn(handle, "sync").mockImplementation(async () => {
              const index: unknown = JSON.parse(await readFile(fixture.archiveIndex, "utf8"));
              if (!isRecord(index) || !Array.isArray(index["sessions"])) throw new Error("Expected archive records");
              const intended = index["sessions"].filter((record): record is ArchivedSessionRecord =>
                isRecord(record) && typeof record["sessionId"] === "string" && typeof record["cwd"] === "string" && typeof record["archivedAt"] === "string"
              );
              expect(intended).toHaveLength(index["sessions"].length);
              if (state === "previous") await writeFile(fixture.archiveIndex, JSON.stringify({ sessions: previous }));
              if (state === "unknown") await writeFile(fixture.archiveIndex, "unreadable index JSON");
              if (state === "mixed") {
                let mixed: ArchivedSessionRecord[];
                switch (operation) {
                  case "archive":
                    mixed = intended.filter((record) => record.sessionId === sessionId);
                    break;
                  case "delete":
                    mixed = previous.slice(0, 1);
                    break;
                  case "restore":
                    mixed = previous.map((record) => record.sessionId === sessionId
                      ? { ...record, name: "third record version" } : record);
                    break;
                }
                await writeFile(fixture.archiveIndex, JSON.stringify({ sessions: mixed }));
              }
              throw failure;
            });
          }
          return handle;
        });
        let error: unknown;
        if (operation === "archive") error = await fixture.archiveStore.archiveMany(inputs).catch((caught: unknown) => caught);
        if (operation === "restore") error = await fixture.archiveStore.restore(sessionId).catch((caught: unknown) => caught);
        if (operation === "delete") error = await fixture.archiveStore.deleteArchivedMany([sessionId, additional.id]).catch((caught: unknown) => caught);
        let indexFailure = error;
        while (indexFailure instanceof Error && !(indexFailure instanceof SessionArchiveIndexWriteError))
          indexFailure = indexFailure.cause;
        expect(indexFailure).toBeInstanceOf(SessionArchiveIndexWriteError);
        expect(indexFailure).toMatchObject({ operation, affectedSessionIds: affectedIds,
          archiveIndexPath: fixture.archiveIndex, observedIndexState: state, cause: failure });
        if (operation === "restore") {
          const expectedMessage = `Restored session is durable at ${fixture.sessionFile}, but the archive record could not be removed from ${fixture.archiveIndex}: ${failure.message}`;
          expect(error).toHaveProperty("message", state === "unknown"
            ? expect.stringContaining(`${expectedMessage} (archive index re-read failed: `) : expectedMessage);
          expect(indexFailure).toMatchObject({ originalPath: fixture.sessionFile });
        } else expect(error).toHaveProperty("message", expect.stringContaining(failure.message));
        if (state === "unknown") expect(indexFailure).toHaveProperty("message", expect.stringContaining("archive index re-read failed"));
      }
    }
  });

  it("preserves the candidate when the orphan root cannot be synchronized", async () => {
    const { fixture, service, candidateBytes, diagnostics, logger, failure } = await postArchiveSweep("single", "root-sync-failure");
    expect(await readFile(fixture.sessionFile)).toEqual(candidateBytes);
    expect(await readdir(join(fixture.archiveDirectory, "orphans"))).toEqual([]);
    expect(diagnostics).toContainEqual({ code: "orphan-reclaim-failed", sessionId: fixture.manager.getSessionId(),
      originalPath: fixture.sessionFile, error: failure });
    expect(logger.warn).toHaveBeenCalledWith({ sessionId: fixture.manager.getSessionId(), originalPath: fixture.sessionFile, err: failure },
      "could not reclaim archived session metadata orphan");
    await expect(service.runCommand({ id: fixture.manager.getSessionId(), cwd: fixture.cwd }, "/name refused"))
      .rejects.toThrow("Archived sessions are read-only");
  });

  it("quarantines a historical stub during the bounded post-archive sweep", async () => {
    for (const mode of ["single", "native-batch", "fallback-batch"] as const) {
      const { fixture, service, record, archiveBytes, candidateBytes, diagnostics, logger } = await postArchiveSweep(mode, "historical");
      const diagnostic = diagnostics.find((item) => item.code === "orphan-quarantined");
      if (diagnostic?.code !== "orphan-quarantined") throw new Error("Expected successful quarantine");
      expect(await readFile(diagnostic.quarantinePath)).toEqual(candidateBytes);
      expect(diagnostic).toMatchObject({ sessionId: record.sessionId, originalPath: fixture.sessionFile,
        byteLength: candidateBytes.length, sha256: createHash("sha256").update(candidateBytes).digest("hex") });
      expect(logger.info).toHaveBeenCalledWith({ sessionId: record.sessionId, originalPath: fixture.sessionFile,
        quarantinePath: diagnostic.quarantinePath, byteLength: candidateBytes.length,
        sha256: createHash("sha256").update(candidateBytes).digest("hex") }, "quarantined archived session metadata orphan");
      expect(logger.warn).not.toHaveBeenCalled();
      await expectArchivedTranscriptRestorable(fixture, service, record.sessionId, fixture.sessionFile, archiveBytes);
    }
  });

  it("preserves and reports a non-matching post-archive file", async () => {
    const { fixture, service, record, archiveBytes, candidateBytes, diagnostics, logger } = await postArchiveSweep("single", "other");
    expect(await readFile(fixture.sessionFile)).toEqual(candidateBytes);
    const diagnostic = diagnostics.find((item) => item.code === "orphan-preserved");
    if (diagnostic?.code !== "orphan-preserved") throw new Error("Expected preservation diagnostic");
    const invalidJsonError: unknown = expect.any(SyntaxError);
    expect(logger.warn).toHaveBeenCalledWith({ sessionId: record.sessionId, originalPath: fixture.sessionFile,
      reason: "candidate-invalid-json", err: invalidJsonError },
      "preserved file blocking archived session restore");
    const ref = { id: record.sessionId, cwd: fixture.cwd };
    await expect(service.runCommand(ref, "/name refused")).rejects.toThrow("Archived sessions are read-only");
    await expect(service.restore(ref)).rejects.toThrow(`Cannot restore archived session because a session already exists at ${fixture.sessionFile}`);
    expect(await readFile(fixture.sessionFile)).toEqual(candidateBytes);
    expect(await fixture.archiveStore.get(record.sessionId)).toEqual(record);
    if (record.archivePath === undefined) throw new Error("Expected retained archive");
    expect(await readFile(record.archivePath)).toEqual(archiveBytes);
  });

  it("keeps a committed archive when targeted recovery rejects", async () => {
    const fixture = await makeFixture();
    const logger = { info: vi.fn<(details: Record<string, unknown>, message: string) => void>() };
    const { service } = makeRealSdkService(fixture, { dependencies: { logger } });
    const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
    await service.status(ref);
    const bytes = await readFile(fixture.sessionFile);
    const failure = new Error("targeted recovery rejected");
    vi.spyOn(fixture.archiveStore, "reclaimOrphan").mockRejectedValueOnce(failure);
    await service.archive(ref);
    const record = await fixture.archiveStore.get(ref.id);
    if (record?.archivePath === undefined) throw new Error("Expected committed archive");
    expect(logger.info).toHaveBeenCalledWith({ sessionId: ref.id, originalPath: fixture.sessionFile, err: failure }, "could not reclaim archived session metadata orphan");
    expect(logger.info.mock.contexts.every((receiver) => receiver === logger)).toBe(true);
    expect(privateService(service).archivingSessionIds.size).toBe(0);
    await expectArchivedTranscriptRestorable(fixture, service, ref.id, fixture.sessionFile, bytes);
  });

  it("preserves a live session after a transient archive-index lookup failure", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
    await service.status(ref);

    const failure = Object.assign(new Error("archive index temporarily unavailable"), { code: "EIO" });
    const lookup = vi.spyOn(fixture.archiveStore, "get");
    lookup.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
    await expect(service.runCommand(ref, "/name while archive index is unavailable"))
      .rejects.toBe(failure);
    expect(service.activeCount()).toBe(1);
    lookup.mockRestore();

    await expect(service.runCommand(ref, "/name after archive index recovery"))
      .resolves.toMatchObject({ type: "done" });
    expect(SessionManager.open(fixture.sessionFile).getEntries()).toContainEqual(
      expect.objectContaining({
        type: "session_info",
        name: "after archive index recovery",
      })
    );
  });
  it("rejects a stale writable lookup after archive marker release", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    const ref = { id: sessionId, cwd: fixture.cwd };
    await service.status(ref);
    const originalBytes = await readFile(fixture.sessionFile);
    const lookupStarted = deferred();
    const releaseLookup = deferred();
    vi.spyOn(fixture.archiveStore, "get").mockImplementationOnce(async () => {
      lookupStarted.resolve();
      await releaseLookup.promise;
      return undefined;
    });

    const staleCommand = service.runCommand(ref, "/name stale archive lookup");
    try {
      await lookupStarted.promise;
      await service.archive(ref);
      expect(privateService(service).archivingSessionIds.size).toBe(0);
      releaseLookup.resolve();
      await expect(staleCommand).rejects.toThrow(
        "Archived sessions are read-only. Restore the session to continue."
      );
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, originalBytes);
    } finally {
      releaseLookup.resolve();
      await staleCommand.catch(() => undefined);
    }
  });

  it("keeps tracked-child validation when a normal lookup shares its reservation", async () => {
    const { fixture, service: setupService, parent, child, childFile } = await makeTrackedFixture();
    const createRuntime = vi.fn<NonNullable<PiSessionServiceDependencies["createAgentRuntime"]>>(
      (_factory, options) => {
        const manager = requireSessionManager(options.sessionManager);
        return Promise.resolve(
          fakeRuntime(manager.getSessionId(), {
            sessionManager: manager,
            sessionFile: manager.getSessionFile(),
          }).runtime
        );
      }
    );
    const service = serviceFor(fixture, undefined, { createAgentRuntime: createRuntime });
    await service.status({ id: parent.session.sessionId, cwd: fixture.cwd });
    await service.listSubsessions(parent.session.sessionId, fixture.sessionFile);

    const copiedPath = join(fixture.sessionDirectory, "copied-child.jsonl");
    await writeFile(copiedPath, await readFile(childFile));
    const copiedManager = SessionManager.open(copiedPath);
    copiedManager.appendMessage({ role: "user", content: "Copied transcript", timestamp: 3 });
    const originalList = fixture.gateway.list.bind(fixture.gateway);
    const lookupStarted = deferred();
    const releaseLookup = deferred();
    let held = false;
    vi.spyOn(fixture.gateway, "list").mockImplementation(async (cwd) => {
      const listed = await originalList(cwd);
      if (!held) {
        held = true;
        lookupStarted.resolve();
        await releaseLookup.promise;
      }
      const copiedEntry = listed.find((entry) => entry.id === child.session.sessionId);
      if (copiedEntry === undefined) throw new Error("Expected copied child entry");
      return [
        ...listed.filter((entry) => entry.id !== child.session.sessionId),
        { ...copiedEntry, path: copiedPath },
        ...listed.filter((entry) => entry.id === child.session.sessionId),
      ];
    });

    const normalLookup = service.status({ id: child.session.sessionId, cwd: fixture.cwd });
    try {
      await lookupStarted.promise;
      const trackedLookup = service.checkSubsession(
        parent.session.sessionId,
        child.session.sessionId,
        fixture.sessionFile
      );
      releaseLookup.resolve();
      await normalLookup;
      const checked = await trackedLookup;
      expect(checked.messageCount).toBe(1);
      const active = privateService(service).active.get(child.session.sessionId);
      expect(active?.runtime.session.sessionFile).toBe(childFile);
    } finally {
      releaseLookup.resolve();
      await Promise.allSettled([normalLookup, setupService.dispose()]);
    }
  });

  it("preserves a post-archive full transcript during listing reconciliation", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    const ref = { id: sessionId, cwd: fixture.cwd };
    await service.status(ref);
    const originalBytes = await readFile(fixture.sessionFile);
    await service.archive(ref);
    await mkdir(dirname(fixture.sessionFile), { recursive: true });
    await writeFile(fixture.sessionFile, originalBytes);

    await service.list(fixture.cwd);

    expect(await readFile(fixture.sessionFile)).toEqual(originalBytes);
    const record = await fixture.archiveStore.get(sessionId);
    if (record?.archivePath === undefined) throw new Error("Expected archived transcript");
    expect(await readFile(record.archivePath)).toEqual(originalBytes);
  });

  it("releases one archive marker reference without releasing another owner", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const sessionId = fixture.manager.getSessionId();
    const ref = { id: sessionId, cwd: fixture.cwd };
    const surface = privateService(service);
    const first = deferred();
    const second = deferred();
    const ownerOne = surface.withArchiveMarkers([sessionId, sessionId], () => first.promise);
    const ownerTwo = surface.withArchiveMarkers([sessionId], () => second.promise);
    try {
      expect(surface.archivingSessionIds.get(sessionId)).toBe(2);
      await expect(service.status(ref)).rejects.toThrow("archive or restore is in progress");
      first.resolve();
      await ownerOne;
      expect(surface.archivingSessionIds.get(sessionId)).toBe(1);
      await expect(service.runCommand({ ...ref, id: sessionId.slice(0, 8) }, "/name refused"))
        .rejects.toThrow("archive or restore is in progress");
      second.resolve();
      await ownerTwo;
      expect(surface.archivingSessionIds.size).toBe(0);
      await expectFreshMetadataWrite(service, { ...ref, path: fixture.sessionFile });
    } finally {
      first.resolve();
      second.resolve();
      await Promise.allSettled([ownerOne, ownerTwo]);
    }
  });

  it("releases restore markers after success and failure", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
    await service.archive(ref);
    const failure = new Error("restore before publication failed");
    const restore = vi.spyOn(fixture.archiveStore, "restore").mockRejectedValueOnce(failure);
    await expect(service.restore(ref)).rejects.toBe(failure);
    expect(privateService(service).archivingSessionIds.size).toBe(0);
    await expect(service.runCommand(ref, "/name refused")).rejects.toThrow("Archived sessions are read-only");
    restore.mockRestore();
    await service.restore(ref);
    expect(privateService(service).archivingSessionIds.size).toBe(0);
    await expectFreshMetadataWrite(service, { ...ref, path: fixture.sessionFile });
  });

  it("releases deletion markers while keeping retired managers fenced", async () => {
    for (const bulk of [false, true]) {
      for (const fails of [false, true]) {
        const fixture = await makeFixture();
        const { service, runtime } = makeRealSdkService(fixture);
        const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
        await service.archive(ref);
        await service.status(ref);
        if (runtime.current === undefined) throw new Error("Expected archived runtime");
        const oldManager = requireSessionManager(runtime.current.session.sessionManager);
        const oldPath = oldManager.getSessionFile();
        if (oldPath === undefined) throw new Error("Expected archived runtime path");
        const bytes = await readFile(oldPath);
        const failure = new Error("delete before index removal failed");
        const deletion = vi.spyOn(fixture.archiveStore, "deleteArchivedMany");
        if (fails) deletion.mockRejectedValueOnce(failure);
        if (bulk) await expect(service.deleteArchivedMany([ref])).resolves.toMatchObject({
          deletedSessionIds: fails ? [] : [ref.id],
          failures: fails ? [{ sessionId: ref.id, error: failure.message }] : [],
        });
        else if (fails) await expect(service.deleteArchived(ref)).rejects.toBe(failure);
        else await service.deleteArchived(ref);
        expect(privateService(service).archivingSessionIds.size).toBe(0);
        oldManager.appendSessionInfo("deleted runtime stays fenced");
        if (fails) {
          expect(await readFile(oldPath)).toEqual(bytes);
          await expect(service.runCommand(ref, "/name refused")).rejects.toThrow("Archived sessions are read-only");
        } else {
          await expectPathMissing(oldPath);
          await expect(service.status(ref)).rejects.toThrow(new Error("Session not found"));
        }
      }
    }
  });

  it("releases force-cleanup markers after failure while retaining archived read-only state", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
    await service.archive(ref);
    const record = await fixture.archiveStore.get(ref.id);
    if (record?.archivePath === undefined) throw new Error("Expected committed archive");
    const bytes = await readFile(record.archivePath);
    const failure = new Error("force cleanup deletion failed");
    vi.spyOn(fixture.archiveStore, "deleteArchivedMany").mockRejectedValueOnce(failure);
    await expect(service.forceCleanup()).rejects.toBe(failure);
    expect(privateService(service).archivingSessionIds.size).toBe(0);
    expect(await fixture.archiveStore.get(ref.id)).toEqual(record);
    expect(await readFile(record.archivePath)).toEqual(bytes);
    await expect(service.runCommand(ref, "/name refused")).rejects.toThrow("Archived sessions are read-only");
  });

  it("releases every marker when runtime teardown or unread cleanup fails", async () => {
    for (const entryPoint of ["single", "bulk", "tree", "cleanup"] as const) {
      for (const failurePoint of ["abort", "dispose", "unread"] as const) {
        const { fixture, service, targets, unaffected, run } = await archiveExecution(entryPoint);
        const surface = privateService(service);
        const failure = new Error(`${entryPoint} ${failurePoint} failed`);
        const started = deferred();
        const release = deferred();
        const fail = async () => { started.resolve(); await release.promise; throw failure; };
        const first = targets[0];
        if (first === undefined) throw new Error("Expected archive target");
        if (failurePoint === "unread") vi.spyOn(surface, "forgetUnreadSessions").mockImplementationOnce(fail);
        else {
          const runtime = surface.active.get(first.id)?.runtime;
          if (runtime === undefined) throw new Error("Expected active SDK runtime");
          if (failurePoint === "abort") vi.spyOn(runtime.session, "abort").mockImplementationOnce(fail);
          else {
            const dispose = runtime.dispose.bind(runtime);
            vi.spyOn(runtime, "dispose").mockImplementationOnce(async () => { await dispose(); await fail(); });
          }
        }
        const executing = Promise.allSettled([run()]);
        try {
          await started.promise;
          for (const target of targets) {
            await expect(service.status({ id: target.id, cwd: target.cwd })).rejects.toThrow("archive or restore is in progress");
          }
          release.resolve();
          const outcomes = await executing;
          if (entryPoint === "bulk" && failurePoint !== "unread") {
            expect(outcomes).toMatchObject([{ status: "fulfilled", value: { failures: [{ sessionId: first.id, error: failure.message }] } }]);
          } else expect(outcomes).toMatchObject([{ status: "rejected", reason: { message: failure.message } }]);
          expect(surface.archivingSessionIds.size).toBe(0);
          for (const target of targets) {
            const record = await fixture.archiveStore.get(target.id);
            if (record === undefined) await expectFreshMetadataWrite(service, target);
            else await expect(service.runCommand({ id: target.id, cwd: target.cwd }, "/name refused"))
              .rejects.toThrow("Archived sessions are read-only");
          }
          await expectFreshMetadataWrite(service, unaffected);
        } finally {
          release.resolve();
          await executing;
        }
      }
    }
  });

  it("rechecks marker admission after an archive lookup returns no record", async () => {
    const fixture = await makeFixture();
    const { service } = makeRealSdkService(fixture);
    const surface = privateService(service);
    const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
    const started = deferred();
    const release = deferred();
    vi.spyOn(fixture.archiveStore, "get").mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return undefined;
    });
    const checking = Promise.allSettled([surface.assertWritable(ref)]);
    try {
      await started.promise;
      surface.beginArchive(ref.id);
      release.resolve();
      expect(await checking).toMatchObject([
        { status: "rejected", reason: { message: "Session archive or restore is in progress. Try again when it finishes." } },
      ]);
    } finally {
      release.resolve();
      if (surface.archivingSessionIds.has(ref.id)) surface.endArchive(ref.id);
      await checking;
    }
    await expectFreshMetadataWrite(service, { ...ref, path: fixture.sessionFile });
  });

  it("tracks an open before archive lookup and retires or refuses its late runtime", async () => {
    const fixture = await makeFixture();
    const sessionId = fixture.manager.getSessionId();
    const originalBytes = await readFile(fixture.sessionFile);
    const { service, observedManagers } = makeRealSdkService(fixture);
    const lookupStarted = deferred();
    const releaseLookup = deferred();
    const getArchived = fixture.archiveStore.get.bind(fixture.archiveStore);
    vi.spyOn(fixture.archiveStore, "get").mockImplementationOnce(async (id) => {
      const record = await getArchived(id);
      lookupStarted.resolve();
      await releaseLookup.promise;
      return record;
    });
    const close = observeArchiveClose(service);
    const ref = { id: sessionId, cwd: fixture.cwd };
    const opening = Promise.allSettled([service.status(ref)]);
    let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;
    try {
      await lookupStarted.promise;
      archiving = service.archiveMany([ref]);
      await close.marked;
      await settleMicrotasks();
      expect(close.observation.finished).toBe(false);
      releaseLookup.resolve();
      expect(await opening).toMatchObject([
        { status: "rejected", reason: { message: "Session archive or restore is in progress. Try again when it finishes." } },
      ]);
      expect(await archiving).toMatchObject({ archivedSessionIds: [sessionId], failures: [] });
      expect(observedManagers).toHaveLength(0);
      expect(service.activeCount()).toBe(0);
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, originalBytes);
    } finally {
      releaseLookup.resolve();
      await Promise.allSettled([opening, archiving]);
    }
  });

  it("tracks a prefix lookup before session listing and refuses its late runtime", async () => {
    const fixture = await makeFixture();
    const sessionId = fixture.manager.getSessionId();
    const originalBytes = await readFile(fixture.sessionFile);
    const { service, observedManagers } = makeRealSdkService(fixture);
    const listStarted = deferred();
    const releaseList = deferred();
    const list = fixture.gateway.list.bind(fixture.gateway);
    vi.spyOn(fixture.gateway, "list").mockImplementationOnce(async (cwd) => {
      const records = await list(cwd);
      listStarted.resolve();
      await releaseList.promise;
      return records;
    });
    const close = observeArchiveClose(service);
    const opening = Promise.allSettled([service.status({ id: sessionId.slice(0, 8), cwd: fixture.cwd })]);
    let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;
    try {
      await listStarted.promise;
      archiving = service.archiveMany([{ id: sessionId, cwd: fixture.cwd }]);
      await close.marked;
      await settleMicrotasks();
      expect(close.observation.finished).toBe(false);
      releaseList.resolve();
      expect(await opening).toMatchObject([
        { status: "rejected", reason: { message: "Session archive or restore is in progress. Try again when it finishes." } },
      ]);
      expect(await archiving).toMatchObject({ archivedSessionIds: [sessionId], failures: [] });
      expect(observedManagers).toHaveLength(0);
      expect(service.activeCount()).toBe(0);
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, originalBytes);
    } finally {
      releaseList.resolve();
      await Promise.allSettled([opening, archiving]);
    }
  });

  it("keeps resolved single-flight opening across exact and prefix lookup reservations", async () => {
    const fixture = await makeFixture();
    const sessionId = fixture.manager.getSessionId();
    const bindingStarted = deferred();
    const releaseBinding = deferred();
    const failure = new Error("Deferred extension binding failed");
    const runtimes: ReturnType<typeof fakeRuntime>[] = [];
    const createRuntime = vi.fn<NonNullable<PiSessionServiceDependencies["createAgentRuntime"]>>(
      (_factory, options) => {
        const fake = fakeRuntime(sessionId, {
          sessionManager: options.sessionManager,
          sessionFile: fixture.sessionFile,
        });
        if (runtimes.length === 0) {
          fake.session.bindExtensions = async () => {
            bindingStarted.resolve();
            await releaseBinding.promise;
            throw failure;
          };
        }
        runtimes.push(fake);
        return Promise.resolve(fake.runtime);
      }
    );
    const service = serviceFor(fixture, undefined, { createAgentRuntime: createRuntime });
    const getArchived = vi.spyOn(fixture.archiveStore, "get");
    const open = vi.spyOn(fixture.gateway, "open");
    const exactRef = { id: sessionId, cwd: fixture.cwd };
    const prefixRef = { id: sessionId.slice(0, 8), cwd: fixture.cwd };
    const listingFinished = deferred();
    let completedLists = 0;
    const list = fixture.gateway.list.bind(fixture.gateway);
    vi.spyOn(fixture.gateway, "list").mockImplementation(async (cwd) => {
      const records = await list(cwd);
      completedLists += 1;
      if (completedLists === 2) listingFinished.resolve();
      return records;
    });
    const exact = service.status(exactRef);
    const duplicate = service.status({ ...exactRef, cwd: `${fixture.cwd}/.` });
    const prefix = service.status(prefixRef);
    const failed = Promise.allSettled([exact, duplicate, prefix]);
    try {
      await bindingStarted.promise;
      await listingFinished.promise;
      await settleMicrotasks();
      expect(getArchived).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledOnce();
      expect(createRuntime).toHaveBeenCalledOnce();
      releaseBinding.resolve();
      for (const outcome of await failed) {
        expect(outcome.status).toBe("rejected");
        if (outcome.status === "rejected") expect(outcome.reason).toBe(failure);
      }
      const retried = await Promise.all([service.status(exactRef), service.status(prefixRef)]);
      expect(retried.map((status) => status.sessionId)).toEqual([sessionId, sessionId]);
      expect(open).toHaveBeenCalledTimes(2);
      expect(createRuntime).toHaveBeenCalledTimes(2);
      expect(service.activeCount()).toBe(1);
    } finally {
      releaseBinding.resolve();
      await failed;
    }
  });

  it("refuses status and runtime opens throughout restore publication", async () => {
    const fixture = await makeFixture();
    const sessionId = fixture.manager.getSessionId();
    const { service, observedManagers } = makeRealSdkService(fixture);
    const ref = { id: sessionId, cwd: fixture.cwd };
    await service.archiveMany([ref]);
    await service.status(ref);
    const closeStarted = deferred();
    const releaseClose = deferred();
    const surface = privateService(service);
    const closeActive = surface.closeActive.bind(surface);
    vi.spyOn(surface, "closeActive").mockImplementationOnce(async (id, policy) => {
      closeStarted.resolve();
      await releaseClose.promise;
      await closeActive(id, policy);
    });
    const restoreStarted = deferred();
    const releaseRestore = deferred();
    const published = deferred();
    const releasePublication = deferred();
    const restore = fixture.archiveStore.restore.bind(fixture.archiveStore);
    vi.spyOn(fixture.archiveStore, "restore").mockImplementation(async (id) => {
      restoreStarted.resolve();
      await releaseRestore.promise;
      await restore(id);
      published.resolve();
      await releasePublication.promise;
    });
    const open = vi.spyOn(fixture.gateway, "open");
    const restoring = service.restore(ref);
    try {
      await closeStarted.promise;
      await expect(service.status(ref)).rejects.toThrow("archive or restore is in progress");
      await expect(service.systemPrompt(sessionId)).rejects.toThrow("archive or restore is in progress");
      expect(open).not.toHaveBeenCalled();
      releaseClose.resolve();
      await restoreStarted.promise;
      await expect(service.status(ref)).rejects.toThrow("archive or restore is in progress");
      await expect(service.systemPrompt(sessionId)).rejects.toThrow("archive or restore is in progress");
      expect(open).not.toHaveBeenCalled();
      releaseRestore.resolve();
      await published.promise;
      await expect(service.status({ id: sessionId.slice(0, 8), cwd: fixture.cwd })).rejects.toThrow("archive or restore is in progress");
      await expect(service.systemPrompt(ref)).rejects.toThrow("archive or restore is in progress");
      expect(open).not.toHaveBeenCalled();
      expect(observedManagers).toHaveLength(1);
      releasePublication.resolve();
      await restoring;
      await expect(service.status(ref)).resolves.toMatchObject({ sessionId });
      expect(open).toHaveBeenCalledExactlyOnceWith(fixture.sessionFile);
    } finally {
      releaseClose.resolve();
      releaseRestore.resolve();
      releasePublication.resolve();
      await restoring;
    }
  });

  it("reserves a tracked-child open before its header read is released", async () => {
    const { fixture, service, parent, child, childFile, createRuntime } = await makeTrackedFixture();
    await service.status({ id: parent.session.sessionId, cwd: fixture.cwd });
    await service.listSubsessions(parent.session.sessionId, fixture.sessionFile);
    const originalBytes = await readFile(childFile);
    const heldHeader = await holdHeaderOpen(childFile);
    const close = observeArchiveClose(service);
    const opening = Promise.allSettled([
      service.checkSubsession(parent.session.sessionId, child.session.sessionId, fixture.sessionFile),
    ]);
    let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;
    try {
      await heldHeader.started;
      archiving = service.archiveMany([{ id: child.session.sessionId, cwd: fixture.cwd }]);
      await close.marked;
      await settleMicrotasks();
      expect(close.observation.finished).toBe(false);
      heldHeader.release();
      expect(await opening).toMatchObject([
        { status: "rejected", reason: { message: "Session archive or restore is in progress. Try again when it finishes." } },
      ]);
      expect(await archiving).toMatchObject({ archivedSessionIds: [child.session.sessionId], failures: [] });
      expect(createRuntime).toHaveBeenCalledOnce();
      await expectArchivedTranscriptRestorable(fixture, service, child.session.sessionId, childFile, originalBytes);
    } finally {
      heldHeader.release();
      await Promise.allSettled([opening, archiving]);
    }
  });

  it("reserves a parent-notification open before its header read is released", async () => {
    const { fixture, service, parent, child, createRuntime } = await makeTrackedFixture();
    await service.status({ id: child.session.sessionId, cwd: fixture.cwd });
    const originalBytes = await readFile(fixture.sessionFile);
    const heldHeader = await holdHeaderOpen(fixture.sessionFile);
    const close = observeArchiveClose(service);
    const openParent = vi.spyOn(privateService(service), "getOrOpenParentForSubsession");
    child.session.isStreaming = true;
    child.emit({ type: "agent_start" });
    child.session.isStreaming = false;
    child.emit({ type: "agent_end" });
    let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;
    try {
      await heldHeader.started;
      const opening = Promise.allSettled([openParent.mock.results[0]?.value]);
      archiving = service.archiveMany([{ id: parent.session.sessionId, cwd: fixture.cwd }]);
      await close.marked;
      await settleMicrotasks();
      expect(close.observation.finished).toBe(false);
      heldHeader.release();
      expect(await opening).toMatchObject([
        { status: "rejected", reason: { message: "Session archive or restore is in progress. Try again when it finishes." } },
      ]);
      expect(await archiving).toMatchObject({ archivedSessionIds: [parent.session.sessionId], failures: [] });
      expect(createRuntime).toHaveBeenCalledOnce();
      expect(parent.calls.sendCustomMessage).toEqual([]);
      await expectArchivedTranscriptRestorable(fixture, service, parent.session.sessionId, fixture.sessionFile, originalBytes);
    } finally {
      heldHeader.release();
      await Promise.allSettled([archiving]);
    }
  });

  it("restores a session archived before a deferred generated title completes", async () => {
    const fixture = await makeFreshPromptFixture();
    const activeModel = testModel();
    const title = deferredTitleStream(activeModel.id);
    const stream = vi.fn<StreamFn>(() => title.stream);
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
      agent: { streamFunction: stream },
    });
    fake.session.setSessionName = (name) => {
      requireSessionManager(fixture.manager).appendSessionInfo(name);
      fake.session.sessionName = name;
    };
    fake.session.prompt = () => {
      requireSessionManager(fixture.manager).appendMessage({
        role: "user",
        content: "Please fix the login bug",
        timestamp: 2,
      });
      return Promise.resolve();
    };
    const service = serviceFor(fixture, fake.runtime);
    const nameEvent = vi.spyOn(privateService(service).events, "publish");

    try {
      await service.prompt({ id: fake.session.sessionId, cwd: fixture.cwd }, "Please fix the login bug");
      await vi.waitFor(() => { expect(stream).toHaveBeenCalledOnce(); });
      const originalBytes = await readFile(fixture.sessionFile);
      expect(originalBytes.toString("utf8")).toContain('"type":"message"');
      await service.archive({ id: fake.session.sessionId, cwd: fixture.cwd });

      title.complete("Archived title");
      await settleMicrotasks();

      expect(fake.session.sessionName).toBeUndefined();
      expect(nameEvent.mock.calls.flatMap(([, event]) => event.type === "session.name" ? [event] : [])).toEqual([]);
      await expectArchivedTranscriptRestorable(
        fixture, service, fake.session.sessionId, fixture.sessionFile, originalBytes
      );
    } finally {
      title.complete("release deferred title");
    }
  });

  it("rejects a retired fork continuation after asynchronous related-name lookup", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
      getUserMessagesForForking: () => [{ entryId: fixture.userEntryId, text: "Please fix the login bug" }],
    });
    const fork = vi.fn(() => Promise.resolve({ cancelled: false }));
    fake.runtime.fork = fork;
    const service = serviceFor(fixture, fake.runtime);
    const nameLookup = deferred();
    const lookupStarted = deferred();
    const originalList = fixture.gateway.list.bind(fixture.gateway);
    let holdFirstList = false;
    let held = false;
    fixture.gateway.list = async (cwd) => {
      if (holdFirstList && !held) {
        held = true;
        lookupStarted.resolve();
        await nameLookup.promise;
      }
      return originalList(cwd);
    };
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);
    const select = await service.runCommand(ref, "/fork");
    if (select.type !== "select") throw new Error("Expected fork message selection");
    holdFirstList = true;
    const responding = service.respondToCommand(
      { id: fake.session.sessionId, cwd: fixture.cwd },
      select.requestId,
      fixture.userEntryId
    );
    await lookupStarted.promise;
    const originalBytes = await readFile(fixture.sessionFile);
    await service.archive({ id: fake.session.sessionId, cwd: fixture.cwd });
    nameLookup.resolve();

    await expect(responding).rejects.toThrow("Session runtime is retired");
    expect(fork).not.toHaveBeenCalled();
    await expectArchivedTranscriptRestorable(
      fixture, service, fake.session.sessionId, fixture.sessionFile, originalBytes
    );
  });

  it("rejects a retired clone continuation after asynchronous related-name lookup", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const fork = vi.fn(() => Promise.resolve({ cancelled: false }));
    fake.runtime.fork = fork;
    const service = serviceFor(fixture, fake.runtime);
    const nameLookup = deferred();
    const lookupStarted = deferred();
    const originalList = fixture.gateway.list.bind(fixture.gateway);
    let holdFirstList = false;
    let held = false;
    fixture.gateway.list = async (cwd) => {
      if (holdFirstList && !held) {
        held = true;
        lookupStarted.resolve();
        await nameLookup.promise;
      }
      return originalList(cwd);
    };
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);
    holdFirstList = true;
    const cloning = service.runCommand(ref, "/clone");
    await lookupStarted.promise;
    const originalBytes = await readFile(fixture.sessionFile);
    await service.archive({ id: fake.session.sessionId, cwd: fixture.cwd });
    nameLookup.resolve();

    await expect(cloning).rejects.toThrow("Session runtime is retired");
    expect(fork).not.toHaveBeenCalled();
    await expectArchivedTranscriptRestorable(
      fixture, service, fake.session.sessionId, fixture.sessionFile, originalBytes
    );
  });

  it("suppresses the SDK model append when deferred auth completes after archive", async () => {
    const fixture = await makeFixture();
    const { service, runtime } = makeRealSdkService(fixture);
    await service.status({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });
    if (runtime.current === undefined) throw new Error("Expected real SDK runtime");
    const auth = deferred<AuthCheck | undefined>();
    const checkAuth = vi.spyOn(testModelRuntime, "checkAuth").mockReturnValue(auth.promise);
    const changingModel = runtime.current.session.setModel(testModel());
    await vi.waitFor(() => { expect(checkAuth).toHaveBeenCalled(); });
    const originalBytes = await readFile(fixture.sessionFile);
    await service.archive({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });

    auth.resolve({ type: "api_key" });
    await changingModel;

    await expectArchivedTranscriptRestorable(
      fixture, service, fixture.manager.getSessionId(), fixture.sessionFile, originalBytes
    );
    expect(SessionManager.open(fixture.sessionFile).getEntries().some((entry) => entry.type === "model_change")).toBe(false);
  });

  it("suppresses a related-session rename whose replacement was retired", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
      sessionName: "Original",
    });
    const replacement = fakeRuntime(fake.session.sessionId, {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
      sessionName: "Original",
    });
    let rebind: ((session: PiAgentSession) => Promise<void>) | undefined;
    let currentSession = fake.session;
    Object.defineProperty(fake.runtime, "session", { get: () => currentSession });
    fake.runtime.setRebindSession = (callback) => { rebind = callback; };
    fake.runtime.fork = async () => {
      currentSession = replacement.session;
      await rebind?.(replacement.session);
      await service.stop({ id: fake.session.sessionId, cwd: fixture.cwd });
      return { cancelled: false };
    };
    const service = serviceFor(fixture, fake.runtime);
    const names = vi.spyOn(privateService(service).events, "publish");

    await service.runCommand({ id: fake.session.sessionId, cwd: fixture.cwd }, "/clone");

    expect(names.mock.calls.flatMap(([, event]) => event.type === "session.name" ? [event] : [])).toEqual([]);
    expect(replacement.session.sessionName).toBe("Original");
  });

  it("suppresses parent and child link writes after asynchronous subsession setup", async () => {
    const parent = await makeFixture();
    const childManager = SessionManager.create(parent.cwd, parent.sessionDirectory, {
      parentSession: parent.sessionFile,
    });
    const childEntryId = childManager.appendMessage({
      role: "user",
      content: "subtask",
      timestamp: 2,
    });
    void childEntryId;
    const childFile = childManager.getSessionFile();
    if (childFile === undefined) throw new Error("Expected a child transcript");
    const parentFake = fakeRuntime(parent.manager.getSessionId(), {
      sessionManager: parent.manager,
      sessionFile: parent.sessionFile,
    });
    const childFake = fakeRuntime(childManager.getSessionId(), {
      sessionManager: childManager,
      sessionFile: childFile,
    });
    const byId = new Map([
      [parentFake.session.sessionId, parentFake.runtime],
      [childFake.session.sessionId, childFake.runtime],
    ]);
    const service = serviceFor(parent, parentFake.runtime, {
      createAgentRuntime: (_factory, options) => {
        const runtime = byId.get(options.sessionManager.getSessionId());
        return runtime === undefined
          ? Promise.reject(new Error("Unexpected session runtime"))
          : Promise.resolve(runtime);
      },
    });
    const parentRef = { id: parentFake.session.sessionId, cwd: parent.cwd };
    const childRef = { id: childFake.session.sessionId, cwd: parent.cwd };
    await service.status(parentRef);
    await service.status(childRef);
    const link = {
      parentSessionId: parentFake.session.sessionId,
      childSessionId: childFake.session.sessionId,
      parentSessionFile: parent.sessionFile,
      childSessionFile: childFile,
      cwd: parent.cwd,
    };
    await privateService(service).registerVerifiedSubsession(link);
    const setup = deferred();
    const lateSetup = setup.promise.then(() => {
      privateService(service).persistSubsessionLink(link);
      privateService(service).persistSubsessionChildMarker(link.parentSessionId, link.childSessionId);
    });
    const parentBytes = await readFile(parent.sessionFile);
    const childBytes = await readFile(childFile);
    await service.archive(parentRef);
    await service.archive(childRef);
    setup.resolve();
    await lateSetup;
    expect(
      privateService(service).writeSessionMetadata(parentFake.session, "subsession parent link", () => {
        parent.manager.appendCustomEntry("pi-webui.subsession.link", {});
      })
    ).toEqual({ status: "suppressed", reason: "retired" });
    expect(
      privateService(service).writeSessionMetadata(childFake.session, "subsession child marker", () => {
        childManager.appendCustomEntry("pi-webui.subsession.spawned", {});
      })
    ).toEqual({ status: "suppressed", reason: "retired" });

    await expectArchivedTranscriptRestorable(
      parent, service, link.parentSessionId, parent.sessionFile, parentBytes
    );
    await expectArchivedTranscriptRestorable(
      parent, service, link.childSessionId, childFile, childBytes
    );
  });

  it("suppresses deferred tree work after its runtime is stopped", async () => {
    const fixture = await makeFixture();
    const activeModel = testModel();
    const title = deferredTitleStream(activeModel.id);
    const stream = vi.fn<StreamFn>(() => title.stream);
    const navigation = deferred<{ cancelled: boolean }>();
    const navigateTree = vi.fn(async () => navigation.promise);
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
      agent: { streamFunction: stream },
      navigateTree,
    });
    fake.session.setSessionName = (name) => {
      fixture.manager.appendSessionInfo(name);
      fake.session.sessionName = name;
    };
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    let navigating: Promise<unknown> | undefined;
    try {
      await service.prompt(ref, "Please fix the login bug");
      await vi.waitFor(() => { expect(stream).toHaveBeenCalledOnce(); });
      navigating = service.navigateTree(ref, {
        targetId: fixture.userEntryId,
        expectedLeafId: fixture.manager.getLeafId(),
        summary: { mode: "none" },
      });
      await vi.waitFor(() => { expect(navigateTree).toHaveBeenCalledOnce(); });
      title.complete("Deferred title");
      await settleMicrotasks();
      const beforeStop = await readFile(fixture.sessionFile);
      await service.stop(ref);
      navigation.resolve({ cancelled: false });
      await navigating;
      await settleMicrotasks();
      expect(await readFile(fixture.sessionFile)).toEqual(beforeStop);
      expect(fake.session.sessionName).toBeUndefined();
    } finally {
      title.complete("release title");
      navigation.resolve({ cancelled: false });
      if (navigating !== undefined) await navigating;
    }
  });

  it.each([
    { operation: "archive", timing: "synchronous" },
    { operation: "archive", timing: "deferred" },
    { operation: "restore", timing: "synchronous" },
    { operation: "restore", timing: "deferred" },
    { operation: "stop", timing: "synchronous" },
    { operation: "stop", timing: "deferred" },
    { operation: "dispose", timing: "synchronous" },
    { operation: "dispose", timing: "deferred" },
  ] as const)("suppresses a $timing SDK shutdown handler during $operation", async ({ operation, timing }) => {
    const fixture = await makeFixture();
    fixture.manager.appendThinkingLevelChange("off");
    const ref = { id: fixture.manager.getSessionId(), cwd: fixture.cwd };
    let sourcePath = fixture.sessionFile;
    if (operation === "restore") {
      const record = await fixture.archiveStore.archive({
        sessionId: ref.id,
        cwd: ref.cwd,
        path: sourcePath,
        created: "2026-11-21T12:00:00.000Z",
        modified: "2026-11-21T12:00:01.000Z",
        messageCount: 1,
        firstMessage: "Please fix the login bug",
      });
      if (record.archivePath === undefined) throw new Error("Expected archived transcript");
      sourcePath = record.archivePath;
    }
    const shutdownStarted = deferred();
    const releaseAppend = deferred();
    const appendAttempted = deferred();
    const finishShutdown = deferred();
    const logger = { info: vi.fn() };
    const hub = new CapturingSessionEventHub();
    const service = new PiSessionService(hub, {
      agentDir: join(fixture.root, "agent"),
      sessionManager: fixture.gateway,
      archiveStore: fixture.archiveStore,
      modelRuntime: testModelRuntime,
      heartbeatIntervalMs: 60_000,
      logger,
      createRuntime: async (options) => {
        const baseServices = fakeAgentSessionServices();
        const resourceLoader = new DefaultResourceLoader({
          cwd: options.cwd,
          agentDir: options.agentDir,
          settingsManager: baseServices.settingsManager,
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          extensionFactories: [(api) => {
            api.on("session_shutdown", async () => {
              shutdownStarted.resolve();
              if (timing === "deferred") await releaseAppend.promise;
              api.setSessionName("shutdown metadata must be suppressed");
              appendAttempted.resolve();
              await finishShutdown.promise;
            });
          }],
        });
        await resourceLoader.reload();
        const services = { ...baseServices, cwd: options.cwd, resourceLoader };
        const created = await createAgentSessionFromServices({
          services,
          sessionManager: options.sessionManager,
          model: testModel(),
        });
        return { ...created, services, diagnostics: [] };
      },
    });
    services.push(service);
    await service.status(ref);
    const bytes = await readFile(sourcePath);
    const closing = operation === "dispose" ? service.dispose() : service[operation](ref);
    try {
      await shutdownStarted.promise;
      releaseAppend.resolve();
      await appendAttempted.promise;
      expect(await readFile(sourcePath)).toEqual(bytes);
      expect(logger.info).toHaveBeenCalledExactlyOnceWith(
        { sessionId: ref.id, reason: "retired", description: "SDK append session_info" },
        "suppressed session metadata write"
      );
      expect(hub.sessionEvents.some(({ event }) => event.type === "session.error")).toBe(false);
      finishShutdown.resolve();
      await closing;
      if (operation === "archive") {
        await expectArchivedTranscriptRestorable(fixture, service, ref.id, fixture.sessionFile, bytes);
        expect(await readFile(fixture.sessionFile)).toEqual(bytes);
      } else {
        expect(await readFile(fixture.sessionFile)).toEqual(bytes);
        if (operation === "restore") {
          await expectPathMissing(sourcePath);
          expect(await fixture.archiveStore.get(ref.id)).toBeUndefined();
        }
      }
    } finally {
      releaseAppend.resolve();
      finishShutdown.resolve();
      await closing;
    }
  });

  it("suppresses late shell and compaction appends after runtime retirement", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);
    await service.stop(ref);
    await unlink(fixture.sessionFile);

    fixture.manager.appendSessionInfo("late shell title");
    fixture.manager.appendCompaction("late summary", fixture.userEntryId, 1);

    await expectPathMissing(fixture.sessionFile);
  });

  it("retires the registered session before closeActive awaits a pending open", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const binding = deferred();
    const bindingStarted = deferred();
    fake.session.bindExtensions = async () => {
      bindingStarted.resolve();
      await binding.promise;
    };
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    try {
      const opening = service.status(ref);
      await bindingStarted.promise;
      const stopping = service.stop(fake.session.sessionId);
      await unlink(fixture.sessionFile);
      fixture.manager.appendSessionInfo("while stop waits for open");
      await expectPathMissing(fixture.sessionFile);
      binding.resolve();
      await Promise.allSettled([opening, stopping]);
      await expectPathMissing(fixture.sessionFile);
    } finally {
      binding.resolve();
    }
  });

  it("keeps the same session writable after in-place reload", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);

    await service.runCommand(ref, "/reload");
    fixture.manager.appendSessionInfo("still live after reload");

    expect(fake.calls.reload).toBe(1);
    expect(SessionManager.open(fixture.sessionFile).getEntries().some((entry) => entry.type === "session_info")).toBe(true);
  });

  it("retires the replaced object before an asynchronous rebind continues", async () => {
    const fixture = await makeFixture();
    const replacementDirectory = join(fixture.root, "replacement-sessions");
    const replacementManager = SessionManager.create(
      fixture.cwd,
      replacementDirectory,
      { id: fixture.manager.getSessionId() }
    );
    replacementManager.appendMessage({ role: "user", content: "replacement", timestamp: 2 });
    const replacementFile = replacementManager.getSessionFile();
    if (replacementFile === undefined) throw new Error("Expected replacement transcript");
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const replacement = fakeRuntime(fake.session.sessionId, {
      sessionManager: replacementManager,
      sessionFile: replacementFile,
    });
    let rebind: ((session: PiAgentSession) => Promise<void>) | undefined;
    fake.runtime.setRebindSession = (callback) => { rebind = callback; };
    const service = serviceFor(fixture, fake.runtime);
    await service.status({ id: fake.session.sessionId, cwd: fixture.cwd });
    const binding = rebind;
    if (binding === undefined) throw new Error("Expected rebind callback");
    const rebinding = binding(replacement.session);
    const oldBytes = await readFile(fixture.sessionFile);
    fixture.manager.appendSessionInfo("retired during rebind");
    expect(await readFile(fixture.sessionFile)).toEqual(oldBytes);
    await rebinding;
    replacementManager.appendSessionInfo("replacement is live");
    expect((await readFile(replacementFile)).toString()).toContain("replacement is live");
  });

  it("retires both existing and pending sessions during service disposal", async () => {
    const fixture = await makeFixture();
    const secondManager = SessionManager.create(fixture.cwd, fixture.sessionDirectory);
    secondManager.appendMessage({ role: "user", content: "pending", timestamp: 3 });
    const secondFile = secondManager.getSessionFile();
    if (secondFile === undefined) throw new Error("Expected second transcript");
    const currentFake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const pendingFake = fakeRuntime(secondManager.getSessionId(), {
      sessionManager: secondManager,
      sessionFile: secondFile,
    });
    const pendingStarted = deferred();
    const releasePending = deferred();
    const registeredPending = deferred();
    const finishPending = deferred();
    const service = serviceFor(fixture, currentFake.runtime, {
      createAgentRuntime: async (_factory, options) => {
        if (options.sessionManager.getSessionId() === secondManager.getSessionId()) {
          pendingStarted.resolve();
          await releasePending.promise;
          options.sessionWriteLifecycle.decorate(secondManager);
          options.sessionWriteLifecycle.register(pendingFake.session);
          registeredPending.resolve();
          await finishPending.promise;
          return pendingFake.runtime;
        }
        return currentFake.runtime;
      },
    });
    await service.status({ id: currentFake.session.sessionId, cwd: fixture.cwd });
    const surface = privateService(service);
    const bind = vi.spyOn(surface.active, "set");
    const subscribe = vi.spyOn(pendingFake.session, "subscribe");
    const opening = Promise.allSettled([service.status({ id: pendingFake.session.sessionId, cwd: fixture.cwd })]);
    await pendingStarted.promise;
    let disposed = false;
    const disposing = service.dispose().then(() => { disposed = true; });
    try {
      await unlink(fixture.sessionFile);
      fixture.manager.appendSessionInfo("disposed existing session");
      await expectPathMissing(fixture.sessionFile);
      await unlink(secondFile);
      releasePending.resolve();
      await registeredPending.promise;
      expect(disposed).toBe(false);
      secondManager.appendSessionInfo("pending session registered during disposal");
      await expectPathMissing(secondFile);
      expect(privateService(service).writeSessionMetadata(pendingFake.session, "session model policy", () => {
        secondManager.appendCustomEntry("pi-webui.model-policy", {});
      })).toEqual({ status: "suppressed", reason: "retired" });
      finishPending.resolve();
      expect(await opening).toMatchObject([
        { status: "rejected", reason: { message: "Session runtime is retired. Open the session again to continue." } },
      ]);
      await disposing;
      expect(bind).not.toHaveBeenCalled();
      expect(subscribe).not.toHaveBeenCalled();
      expect(surface.events.globalEvents.some((event) =>
        event.type === "status.update" && event.status.sessionId === pendingFake.session.sessionId
      )).toBe(false);
      expect(pendingFake.calls.dispose).toBe(1);
      expect(service.activeCount()).toBe(0);
      secondManager.appendSessionInfo("disposed pending session");
      await expectPathMissing(secondFile);
    } finally {
      releasePending.resolve();
      finishPending.resolve();
      await Promise.allSettled([opening, disposing]);
    }
  });

  it("refuses final binding of a disposal-retired runtime with an earlier open admission", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const service = serviceFor(fixture, fake.runtime);
    const surface = privateService(service);
    surface.sessionManagerWriteLifecycle.register(fake.session);
    await service.dispose();
    const bind = vi.spyOn(surface.active, "set");
    const subscribe = vi.spyOn(fake.session, "subscribe");

    expect(() => {
      surface.bindRuntime(
        { runtime: fake.runtime, unsubscribe: () => undefined },
        undefined,
        { admittedBeforeDisposal: true }
      );
    }).toThrow("Session runtime is retired. Open the session again to continue.");
    expect(bind).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(service.activeCount()).toBe(0);
    expect(surface.events.globalEvents.some((event) => event.type === "status.update")).toBe(false);
  });

  it("rejects status opens that begin after service disposal starts", async () => {
    const fixture = await makeFixture();
    const laterManager = SessionManager.create(fixture.cwd, fixture.sessionDirectory);
    laterManager.appendMessage({ role: "user", content: "later open", timestamp: 3 });
    const laterFile = laterManager.getSessionFile();
    if (laterFile === undefined) throw new Error("Expected a later session transcript");
    const current = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const later = fakeRuntime(laterManager.getSessionId(), {
      sessionManager: laterManager,
      sessionFile: laterFile,
    });
    const createAgentRuntime = vi.fn<NonNullable<PiSessionServiceDependencies["createAgentRuntime"]>>(
      (_factory, options) => Promise.resolve(
        options.sessionManager.getSessionId() === fixture.manager.getSessionId()
          ? current.runtime
          : later.runtime
      )
    );
    const disposalStarted = deferred();
    const releaseDisposal = deferred();
    const disposeRuntime = current.runtime.dispose.bind(current.runtime);
    current.runtime.dispose = async () => {
      disposalStarted.resolve();
      await releaseDisposal.promise;
      await disposeRuntime();
    };
    const service = serviceFor(fixture, undefined, { createAgentRuntime });
    await service.status({ id: current.session.sessionId, cwd: fixture.cwd });

    const disposing = service.dispose();
    try {
      await disposalStarted.promise;
      await expect(
        service.status({ id: later.session.sessionId, cwd: fixture.cwd })
      ).rejects.toThrow("Session service is disposing");
      expect(createAgentRuntime).toHaveBeenCalledOnce();
      expect(service.activeCount()).toBe(0);
    } finally {
      releaseDisposal.resolve();
      await disposing;
    }
  });

  it("rejects a model mutation resumed after its session is retired by disposal", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const refreshStarted = deferred();
    const releaseRefresh = deferred();
    const originalRefresh = testModelRuntime.refresh.bind(testModelRuntime);
    const refresh = vi.spyOn(testModelRuntime, "refresh").mockImplementationOnce(async (options) => {
      refreshStarted.resolve();
      await releaseRefresh.promise;
      return originalRefresh(options);
    });
    const setModel = vi.spyOn(fake.session, "setModel");
    const service = serviceFor(fixture, fake.runtime);
    const ref = { id: fake.session.sessionId, cwd: fixture.cwd };
    await service.status(ref);

    const changing = service.setModel(ref, testModel().provider, testModel().id);
    try {
      await refreshStarted.promise;
      await service.dispose();
      releaseRefresh.resolve();
      await expect(changing).rejects.toThrow("Session runtime is retired");
      expect(setModel).not.toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      releaseRefresh.resolve();
      await Promise.allSettled([changing]);
    }
  });

  it("gives an active archive marker precedence over disposal retirement", async () => {
    const fixture = await makeFixture();
    const sessionId = fixture.manager.getSessionId();
    const originalBytes = await readFile(fixture.sessionFile);
    const fake = fakeRuntime(sessionId, {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const factoryStarted = deferred();
    const releaseFactory = deferred();
    let lifecycle: Parameters<NonNullable<PiSessionServiceDependencies["createAgentRuntime"]>>[1]["sessionWriteLifecycle"] | undefined;
    const service = serviceFor(fixture, undefined, {
      createAgentRuntime: async (_factory, options) => {
        lifecycle = options.sessionWriteLifecycle;
        factoryStarted.resolve();
        await releaseFactory.promise;
        return fake.runtime;
      },
    });
    const ref = { id: sessionId, cwd: fixture.cwd };
    const close = observeArchiveClose(service);
    const opening = Promise.allSettled([service.status(ref)]);
    await factoryStarted.promise;
    const disposing = service.dispose();
    let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;

    try {
      archiving = service.archiveMany([ref]);
      await close.marked;
      const write = vi.fn(() => fixture.manager.appendSessionInfo("archive admission probe"));
      lifecycle?.decorate(fixture.manager);
      lifecycle?.register(fake.session);
      expect(
        privateService(service).writeSessionMetadata(
          fake.session,
          "command session name",
          write
        )
      ).toEqual({ status: "suppressed", reason: "retired" });
      expect(write).not.toHaveBeenCalled();

      releaseFactory.resolve();
      expect(await opening).toMatchObject([
        {
          status: "rejected",
          reason: { message: "Session archive or restore is in progress. Try again when it finishes." },
        },
      ]);
      expect(await archiving).toMatchObject({ archivedSessionIds: [sessionId], failures: [] });
      await disposing;
      expect(fake.calls.dispose).toBe(1);
      expect(service.activeCount()).toBe(0);
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, originalBytes);
    } finally {
      releaseFactory.resolve();
      await Promise.allSettled([opening, archiving, disposing]);
    }
  });

  it("rejects a disposal-retired pending runtime when an archive marker appears during binding", async () => {
    const fixture = await makeFixture();
    const sessionId = fixture.manager.getSessionId();
    const originalBytes = await readFile(fixture.sessionFile);
    const fake = fakeRuntime(sessionId, {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const bindingStarted = deferred();
    const releaseBinding = deferred();
    const logger = { info: vi.fn() };
    fake.session.bindExtensions = async () => {
      bindingStarted.resolve();
      await releaseBinding.promise;
    };
    const service = serviceFor(fixture, fake.runtime, { logger });
    const ref = { id: sessionId, cwd: fixture.cwd };
    const close = observeArchiveClose(service);
    const opening = Promise.allSettled([service.status(ref)]);
    await bindingStarted.promise;
    const disposing = service.dispose();
    let archiving: ReturnType<PiSessionService["archiveMany"]> | undefined;

    try {
      archiving = service.archiveMany([ref]);
      await close.marked;
      const write = vi.fn();
      expect(privateService(service).writeSessionMetadata(fake.session, "command session name", write))
        .toEqual({ status: "suppressed", reason: "retired" });
      expect(write).not.toHaveBeenCalled();
      fixture.manager.appendSessionInfo("suppressed while disposal and archive overlap");
      expect(logger.info).toHaveBeenCalledWith(
        { sessionId, reason: "retired", description: "SDK append session_info" },
        "suppressed session metadata write"
      );
      expect(await readFile(fixture.sessionFile)).toEqual(originalBytes);

      releaseBinding.resolve();
      expect(await opening).toMatchObject([
        {
          status: "rejected",
          reason: { message: "Session archive or restore is in progress. Try again when it finishes." },
        },
      ]);
      expect(await archiving).toMatchObject({ archivedSessionIds: [sessionId], failures: [] });
      await disposing;
      expect(fake.calls.dispose).toBe(1);
      expect(service.activeCount()).toBe(0);
      await expectArchivedTranscriptRestorable(fixture, service, sessionId, fixture.sessionFile, originalBytes);
    } finally {
      releaseBinding.resolve();
      await Promise.allSettled([opening, archiving, disposing]);
    }
  });

  it("guards initial and SDK-created replacement managers before their first append", async () => {
    const fixture = await makeFixture();
    const factorySnapshots: { manager: SessionManager; before: Buffer; after: Buffer }[] = [];
    const createRuntime: CreateAgentSessionRuntimeFactory = async (runtimeOptions) => {
      const manager = requireSessionManager(runtimeOptions.sessionManager);
      const sessionFile = manager.getSessionFile();
      if (sessionFile === undefined) throw new Error("Expected a persisted session file");
      const surface = privateService(service);
      surface.beginArchive(manager.getSessionId());
      try {
        const before = await readFile(sessionFile);
        manager.appendSessionInfo("factory append");
        const after = await readFile(sessionFile);
        factorySnapshots.push({ manager, before, after });
      } finally {
        surface.endArchive(manager.getSessionId());
      }
      const services = {
        ...fakeAgentSessionServices(),
        cwd: runtimeOptions.cwd,
        modelRuntime: testModelRuntime,
      };
      const created = await createAgentSessionFromServices({
        services,
        sessionManager: manager,
        model: testModel(),
      });
      return { ...created, services, diagnostics: [] };
    };
    const service = serviceFor(fixture, undefined, { createRuntime });
    await service.status({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });
    const active = privateService(service).active.get(fixture.manager.getSessionId());
    if (active === undefined) throw new Error("Expected an active runtime");

    const initialManager = requireSessionManager(active.runtime.session.sessionManager);

    await active.runtime.fork(fixture.userEntryId, { position: "at" });

    expect(factorySnapshots).toHaveLength(2);
    const initialSnapshot = factorySnapshots[0];
    const replacementSnapshot = factorySnapshots[1];
    if (initialSnapshot === undefined || replacementSnapshot === undefined) throw new Error("Expected initial and replacement snapshots");
    expect(initialSnapshot.manager).toBe(initialManager);
    expect(replacementSnapshot.manager).not.toBe(initialManager);
    expect(replacementSnapshot.manager).toBeInstanceOf(SessionManager);
    for (const snapshot of factorySnapshots) {
      expect(snapshot.after).toEqual(snapshot.before);
      expect(snapshot.after.toString("utf8")).not.toContain("factory append");
    }
  });

  it("guards a manager created by the real SDK fork path", async () => {
    const fixture = await makeFixture();
    const { service, runtime } = makeRealSdkService(fixture);
    await service.status({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });
    const forked = await service.forkFromHere(
      { id: fixture.manager.getSessionId(), cwd: fixture.cwd },
      fixture.userEntryId
    );
    if (forked.cancelled) throw new Error("Expected SDK fork to complete");
    if (runtime.current === undefined) throw new Error("Expected runtime after fork");
    const forkManager = requireSessionManager(runtime.current.session.sessionManager);
    const forkFile = forkManager.getSessionFile();
    if (forkFile === undefined) throw new Error("Expected persisted fork file");
    forkManager.appendMessage({ role: "user", content: "materialize fork", timestamp: 4 });
    const originalBytes = await readFile(forkFile);
    await service.archive(forkManager.getSessionId());

    forkManager.appendSessionInfo("late fork metadata");

    await expectArchivedTranscriptRestorable(
      fixture, service, forkManager.getSessionId(), forkFile, originalBytes
    );
  });

  it("follows the replacement owner when the SDK reuses one manager for an in-memory fork", async () => {
    const fixture = await makeFixture();
    const manager = SessionManager.inMemory(fixture.cwd);
    const userId = manager.appendMessage({ role: "user", content: "in-memory prompt", timestamp: 1 });
    const memoryGateway = {
      ...fixture.gateway,
      list: () => Promise.resolve([{
        id: manager.getSessionId(),
        path: "in-memory-session",
        cwd: fixture.cwd,
        created: new Date(),
        modified: new Date(),
        messageCount: 1,
        firstMessage: "in-memory prompt",
        allMessagesText: "in-memory prompt",
      }]),
      open: () => manager,
    };
    const { service, runtime } = makeRealSdkService(fixture, {
      dependencies: { sessionManager: memoryGateway },
    });
    await service.status({ id: manager.getSessionId(), cwd: fixture.cwd });
    const initialRuntime = runtime.current;
    if (initialRuntime === undefined) throw new Error("Expected in-memory runtime");
    const initialManager = requireSessionManager(initialRuntime.session.sessionManager);
    const oldSession = initialRuntime.session;

    await initialRuntime.fork(userId);

    const replacementRuntime = runtime.current;
    if (replacementRuntime === undefined) throw new Error("Expected replacement runtime");
    const replacementManager = requireSessionManager(replacementRuntime.session.sessionManager);
    expect(replacementManager).toBe(initialManager);
    const surface = privateService(service);
    const oldResult = surface.writeSessionName(oldSession, "old object", "related session name");

    replacementManager.appendSessionInfo("replacement owner append");

    expect(oldResult).toEqual({ status: "suppressed", reason: "retired" });
    expect(replacementManager.getEntries()).toContainEqual(expect.objectContaining({
      type: "session_info", name: "replacement owner append",
    }));
  });

  it("permits policy and creation-source appends before initial runtime binding", async () => {
    const fixture = await makeFixture();
    const credentials = new InMemoryCredentialStore();
    await seedCredential(credentials, "anthropic", { type: "api_key", key: "sk-test" });
    const modelRuntime = await createTestModelRuntime(credentials);
    const { service } = makeRealSdkService(fixture, {
      dependencies: { modelRuntime },
      setScopedModel: true,
    });
    const model = testModel();

    const created = await service.start(fixture.cwd, {
      creationSource: "session-list-plus",
      initialModelPolicy: {
        mode: "exact",
        exact: { model: { provider: model.provider, id: model.id }, thinkingLevel: "off" },
      },
    });

    expect(created.path).not.toBe("");
    const manager = SessionManager.open(created.path);
    expect(manager.getEntries()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "custom", customType: "pi-webui.model-policy" }),
      expect.objectContaining({ type: "custom", customType: "pi-webui.session-creation-source" }),
    ]));
  });

  it("rethrows genuine metadata persistence failures unchanged", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const service = serviceFor(fixture, fake.runtime);
    const failure = new Error("session metadata persistence failed");
    vi.spyOn(fixture.manager, "_persist").mockImplementation(() => { throw failure; });
    const append = () => fixture.manager.appendSessionInfo("failure probe");

    try {
      privateService(service).writeSessionMetadata(fake.session, "command session name", append);
      throw new Error("Expected metadata persistence to fail");
    } catch (error: unknown) {
      expect(error).toBe(failure);
    }
  });
});
