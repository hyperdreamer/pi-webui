import * as fs from "node:fs/promises";
import { access, mkdir, mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AuthCheck,
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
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
import { SessionArchiveStore } from "./sessionArchiveStore.js";
import type { MetadataWriteResult } from "./sessionManagerWriteGuard.js";
import {
  CapturingSessionEventHub,
  fakeAgentSessionServices,
  fakeRuntime,
  testModel,
  testModelRuntime,
} from "./piSessionService.testSupport.js";
import type { ResolvedUtilityModel } from "./utilityModelResolver.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, open: vi.fn(actual.open) };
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
    sessionName,
  };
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
    createAgentRuntime:
      overrides.createAgentRuntime ??
      (() => runtime === undefined
        ? Promise.reject(new Error("No fixture runtime was supplied"))
        : Promise.resolve(runtime)),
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
  options: { appendDuringFactory?: boolean } = {}
): {
  service: PiSessionService;
  runtime: { current?: PiSessionRuntime };
  observedManagers: SessionManager[];
} {
  const observedManagers: SessionManager[] = [];
  const runtimeRef: { current?: PiSessionRuntime } = {};
  const createRuntime: CreateAgentSessionRuntimeFactory = async (runtimeOptions) => {
    const manager = runtimeOptions.sessionManager;
    observedManagers.push(manager);
    if (options.appendDuringFactory === true) manager.appendSessionInfo("factory append");
    const services = { ...fakeAgentSessionServices(), cwd: runtimeOptions.cwd };
    const created = await createAgentSessionFromServices({
      services,
      sessionManager: manager,
      model: testModel(),
    });
    return { ...created, services, diagnostics: [] };
  };
  const createAgentRuntime: NonNullable<PiSessionServiceDependencies["createAgentRuntime"]> =
    async (factory, runtimeOptions) => {
      const runtime = await createAgentSessionRuntime(factory, {
        cwd: runtimeOptions.cwd,
        agentDir: runtimeOptions.agentDir,
        sessionManager: requireSessionManager(runtimeOptions.sessionManager),
      });
      runtimeRef.current = runtime;
      return runtime;
    };
  const service = serviceFor(fixture, undefined, {
    createRuntime,
    createAgentRuntime,
  });
  return { service, runtime: runtimeRef, observedManagers };
}

async function expectArchivedTranscriptRestorable(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  service: PiSessionService,
  sessionId: string,
  sessionFile: string,
  originalBytes: Buffer
): Promise<void> {
  await expectPathMissing(sessionFile);
  const record = await fixture.archiveStore.get(sessionId);
  if (record?.archivePath === undefined) throw new Error("Expected archived transcript");
  expect(await readFile(record.archivePath)).toEqual(originalBytes);
  await service.restore({ id: sessionId, cwd: fixture.cwd });
  const restored = await readFile(sessionFile, "utf8");
  expect(JSON.parse(restored.split("\n")[0] ?? "{}")).toMatchObject({ type: "session", id: sessionId });
  expect(SessionManager.open(sessionFile).getSessionId()).toBe(sessionId);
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

afterEach(async () => {
  vi.restoreAllMocks();
  const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("PiSessionService archive and restore lifecycle races", () => {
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
    const fixture = await makeFixture();
    const activeModel = testModel();
    const title = deferredTitleStream(activeModel.id);
    const stream = vi.fn<StreamFn>(() => title.stream);
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
      agent: { streamFunction: stream },
    });
    fake.session.setSessionName = (name) => {
      fixture.manager.appendSessionInfo(name);
      fake.session.sessionName = name;
    };
    const service = serviceFor(fixture, fake.runtime);
    const nameEvent = vi.spyOn(privateService(service).events, "publish");

    try {
      await service.prompt({ id: fake.session.sessionId, cwd: fixture.cwd }, "Please fix the login bug");
      await vi.waitFor(() => { expect(stream).toHaveBeenCalledOnce(); });
      await service.archive({ id: fake.session.sessionId, cwd: fixture.cwd });
      const archived = await fixture.archiveStore.get(fake.session.sessionId);
      if (archived?.archivePath === undefined) throw new Error("Expected archived transcript");
      const archivedBytes = await readFile(archived.archivePath);

      title.complete("Archived title");
      await settleMicrotasks();

      await expectPathMissing(fixture.sessionFile);
      expect(await readFile(archived.archivePath)).toEqual(archivedBytes);
      expect(fake.session.sessionName).toBeUndefined();
      expect(nameEvent.mock.calls.flatMap(([, event]) => event.type === "session.name" ? [event] : [])).toEqual([]);
      await service.restore({ id: fake.session.sessionId, cwd: fixture.cwd });
      const restored = await readFile(fixture.sessionFile, "utf8");
      expect(JSON.parse(restored.split("\n")[0] ?? "{}")).toMatchObject({ type: "session" });
      expect((await fixture.gateway.list(fixture.cwd)).map((session) => session.id)).toContain(fake.session.sessionId);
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
    await service.archive({ id: fake.session.sessionId, cwd: fixture.cwd });
    nameLookup.resolve();

    await expect(responding).rejects.toThrow("Session runtime is retired");
    expect(fork).not.toHaveBeenCalled();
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
    await service.archive({ id: fake.session.sessionId, cwd: fixture.cwd });
    nameLookup.resolve();

    await expect(cloning).rejects.toThrow("Session runtime is retired");
    expect(fork).not.toHaveBeenCalled();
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
    await service.archive({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });
    const record = await fixture.archiveStore.get(fixture.manager.getSessionId());
    if (record?.archivePath === undefined) throw new Error("Expected archived session");
    const archivedBeforeLateAppend = await readFile(record.archivePath);

    auth.resolve({ type: "api_key" });
    await changingModel;

    await expectPathMissing(fixture.sessionFile);
    expect(await readFile(record.archivePath)).toEqual(archivedBeforeLateAppend);
    await service.restore({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });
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

    await expectPathMissing(parent.sessionFile);
    await expectPathMissing(childFile);
    expect((await parent.archiveStore.get(link.parentSessionId))?.archivePath).toBeDefined();
    expect((await parent.archiveStore.get(link.childSessionId))?.archivePath).toBeDefined();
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
        { status: "fulfilled", value: { sessionId: pendingFake.session.sessionId } },
      ]);
      await disposing;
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
      const record = await fixture.archiveStore.get(sessionId);
      if (record?.archivePath === undefined) throw new Error("Expected an archived transcript");
      await expectPathMissing(fixture.sessionFile);
      expect(await readFile(record.archivePath)).toEqual(originalBytes);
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
    const { service, runtime, observedManagers } = makeRealSdkService(fixture, {
      appendDuringFactory: true,
    });
    await service.status({ id: fixture.manager.getSessionId(), cwd: fixture.cwd });
    if (runtime.current === undefined) throw new Error("Expected real SDK runtime");
    await runtime.current.fork(fixture.userEntryId);

    expect(observedManagers.length).toBeGreaterThanOrEqual(2);
    for (const manager of observedManagers)
      expect(Object.hasOwn(manager, "_appendEntry")).toBe(true);
    expect((await readFile(fixture.sessionFile, "utf8")).includes("factory append")).toBe(true);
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
    await service.archive(forkManager.getSessionId());

    forkManager.appendSessionInfo("late fork metadata");

    await expectPathMissing(forkFile);
    expect((await fixture.archiveStore.get(forkManager.getSessionId()))?.archivePath).toBeDefined();
  });

  it("follows the replacement owner when the SDK reuses one manager for an in-memory fork", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const replacement = fakeRuntime(fake.session.sessionId, {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    let rebind: ((session: PiAgentSession) => Promise<void>) | undefined;
    fake.runtime.setRebindSession = (callback) => { rebind = callback; };
    const service = serviceFor(fixture, fake.runtime);
    await service.status({ id: fake.session.sessionId, cwd: fixture.cwd });
    const oldSession = fake.session;
    await rebind?.(replacement.session);
    const surface = privateService(service);
    const oldResult = surface.writeSessionName(oldSession, "old object", "related session name");
    const beforeAppend = await readFile(fixture.sessionFile);

    fixture.manager.appendSessionInfo("replacement owner append");

    expect(oldResult).toEqual({ status: "suppressed", reason: "retired" });
    expect((await readFile(fixture.sessionFile)).equals(beforeAppend)).toBe(false);
  });

  it("permits policy and creation-source appends before initial runtime binding", async () => {
    const fixture = await makeFixture();
    const fake = fakeRuntime(fixture.manager.getSessionId(), {
      sessionManager: fixture.manager,
      sessionFile: fixture.sessionFile,
    });
    const service = serviceFor(fixture, fake.runtime);
    const selection: ExactModelSelection = {
      model: { provider: fake.session.model?.provider ?? "anthropic", id: fake.session.model?.id ?? "unknown" },
      thinkingLevel: fake.session.thinkingLevel,
    };
    const surface = privateService(service);

    expect(surface.appendSessionModelPolicy(fake.session, { mode: "exact", exact: selection })).toEqual({ status: "written" });
    expect(surface.appendSessionCreationSource(fake.session, "session-list-plus")).toEqual({ status: "written" });
    const entries = fixture.manager.getEntries();
    expect(entries.some((entry) => entry.type === "custom" && entry.customType === "pi-webui.model-policy")).toBe(true);
    expect(entries.some((entry) => entry.type === "custom" && entry.customType === "pi-webui.session-creation-source")).toBe(true);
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
