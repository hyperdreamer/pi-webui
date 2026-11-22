import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DefaultResourceLoader, SessionManager, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { PiSessionService } from "./piSessionService.js";
import { SessionNotificationStore } from "./sessionNotificationStore.js";
import { createPiSessionManagerGateway } from "./piSessionManagerGateway.js";
import { SessionArchiveStore } from "./sessionArchiveStore.js";
import { CapturingSessionEventHub, fakeAgentSessionServices, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModel, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-webui-test-agent";

describe("PiSessionService archive and cleanup", () => {
  it("clears an active notification inbox when archiving", async () => {
    const store = new SessionNotificationStore({ daemonInstanceId: "daemon-archive-test" });
    const hub = new CapturingSessionEventHub();
    const fake = fakeRuntime("archive-notification-session", {
      sessionManager: fakeSessionManager("/workspace", { getSessionId: () => "archive-notification-session" }),
    });
    const service = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore: store,
      createAgentRuntime: runtimeCreator(fake.runtime),
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: sessionGateway([sessionRecord("archive-notification-session")]),
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("archive-notification-session"));
    const generation = store.currentGeneration("archive-notification-session", resolve("/workspace"));
    if (generation === undefined) throw new Error("expected active notification generation");
    store.addNotification(generation, "archive me", "warning");

    await service.archive(sessionRef("archive-notification-session"));

    expect(() => store.inboxSnapshot("archive-notification-session", "/workspace")).toThrow("Session not found");
    expect(hub.notificationSummaryEvents.at(-1)).toMatchObject({
      summary: { sessionId: "archive-notification-session", retainedCount: 0 },
    });
    await service.dispose();
  });

  it("archives a session subtree within the root workspace", async () => {
    const archivedInputs: string[] = [];
    const root = sessionRecord("root");
    const directChild = { ...sessionRecord("direct-child"), path: "/sessions/direct-child.jsonl", parentSessionPath: root.path };
    const archivedChild = { ...sessionRecord("archived-child"), path: "/sessions/archived-child.jsonl", parentSessionPath: root.path };
    const grandchild = { ...sessionRecord("grandchild"), path: "/sessions/grandchild.jsonl", parentSessionPath: archivedChild.path };
    const otherWorkspaceChild = { ...sessionRecord("other-child", "/other"), path: "/sessions/other-child.jsonl", parentSessionPath: root.path };
    const fake = fakeRuntime("root", { sessionFile: root.path });
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-tree-test" });
    const archivedRegistration = notificationStore.registerSession("archived-child", "/workspace");
    notificationStore.addNotification(archivedRegistration.generation, "residual archived child", "warning");
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      createAgentRuntime: runtimeCreator(fake.runtime),
      archiveStore: {
        list: () => Promise.resolve([{ sessionId: "archived-child", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", originalPath: archivedChild.path, archivePath: "/archive/archived-child.jsonl", created: "2026-01-01T00:00:00.000Z", modified: "2026-01-01T00:01:00.000Z", messageCount: 1, firstMessage: "archived", parentSessionPath: root.path }]),
        get: () => Promise.resolve(undefined),
        archive: (input) => {
          archivedInputs.push(input.sessionId);
          return Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" });
        },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => Promise.resolve(cwd === "/workspace" ? [root, directChild, archivedChild, grandchild] : [otherWorkspaceChild]),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    await expect(service.archiveTree(sessionRef("root"))).resolves.toEqual({
      archived: true,
      sessionIds: ["root", "direct-child", "grandchild"],
      archivedCount: 3,
      skippedAlreadyArchivedCount: 1,
    });
    expect(archivedInputs).toEqual(["root", "direct-child", "grandchild"]);
    expect(() => notificationStore.inboxSnapshot("archived-child", "/workspace")).toThrow("Session not found");

    await service.dispose();
  });

  it("defensively removes residual notification state while listing archived sessions", async () => {
    const store = new SessionNotificationStore({ daemonInstanceId: "daemon-reconcile-test" });
    const registration = store.registerSession("archived", "/workspace");
    store.addNotification(registration.generation, "residual", "error");
    const hub = new CapturingSessionEventHub();
    const archivedRecord = {
      sessionId: "archived",
      cwd: "/workspace",
      archivedAt: "2026-01-02T00:00:00.000Z",
      originalPath: "/sessions/archived.jsonl",
      archivePath: "/archive/archived.jsonl",
    };
    const service = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore: store,
      archiveStore: {
        list: () => Promise.resolve([archivedRecord]),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(true),
      },
      sessionManager: sessionGateway([]),
      heartbeatIntervalMs: 60_000,
    });

    await service.list("/workspace");

    expect(store.catalogSnapshot().sessions).toEqual([]);
    expect(() => store.inboxSnapshot("archived", "/workspace")).toThrow("Session not found");
    expect(hub.notificationSummaryEvents.at(-1)).toMatchObject({ summary: { sessionId: "archived", retainedCount: 0 } });
    await service.dispose();
  });

  it("does not register notifications while opening an archived session read-only", async () => {
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-archived-open-test" });
    const archivedRuntime = fakeRuntime("archived", {
      bindExtensions: (bindings) => {
        bindings.uiContext?.notify("archived startup", "error");
        return Promise.resolve();
      },
    });
    const archivedRecord = { sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" };
    const hub = new CapturingSessionEventHub();
    const service = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      createAgentRuntime: runtimeCreator(archivedRuntime.runtime),
      archiveStore: {
        list: () => Promise.resolve([archivedRecord]),
        get: () => Promise.resolve(archivedRecord),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(true),
      },
      sessionManager: sessionGateway([]),
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("archived"));

    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    expect(() => notificationStore.inboxSnapshot("archived", "/workspace")).toThrow("Session not found");
    expect(hub.sessionEvents).toContainEqual({
      sessionId: "archived",
      event: { type: "command.output", level: "error", message: "archived startup" },
    });
    await service.dispose();
  });

  it("preserves archived bytes across real SDK status construction and extension startup", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-status-"));
    let service: PiSessionService | undefined;
    try {
      const sessionDirectory = join(root, "sessions");
      const gateway = createPiSessionManagerGateway({
        agentDir: join(root, "agent"),
        env: { HOME: root, PI_WEBUI_AGENT_SESSION_DIR: sessionDirectory },
        sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
      });
      const manager = SessionManager.create(root, sessionDirectory);
      manager.appendMessage({ role: "user", content: "Legacy session without thinking metadata", timestamp: 1 });
      const sessionFile = manager.getSessionFile();
      if (sessionFile === undefined) throw new Error("Expected persisted legacy session");
      const bytes = await readFile(sessionFile);
      const archiveStore = new SessionArchiveStore(join(root, "archive.json"), join(root, "archive"));
      const ref = { id: manager.getSessionId(), cwd: root };
      const record = await archiveStore.archive({
        sessionId: ref.id,
        cwd: root,
        path: sessionFile,
        created: "2026-11-21T12:00:00.000Z",
        modified: "2026-11-21T12:00:01.000Z",
        messageCount: 1,
        firstMessage: "Legacy session without thinking metadata",
      });
      if (record.archivePath === undefined) throw new Error("Expected archived legacy session");
      const managers: SessionManager[] = [];
      let startupCalls = 0;
      const logger = { info: vi.fn() };
      service = new PiSessionService(new CapturingSessionEventHub(), {
        agentDir: join(root, "agent"),
        sessionManager: gateway,
        archiveStore,
        modelRuntime: testModelRuntime,
        logger,
        heartbeatIntervalMs: 60_000,
        createRuntime: async (options) => {
          managers.push(options.sessionManager);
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
              api.on("session_start", async () => {
                await Promise.resolve();
                startupCalls += 1;
                api.setSessionName("extension startup metadata");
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

      await expect(service.status(ref)).resolves.toMatchObject({ sessionId: ref.id });
      expect(startupCalls).toBe(1);
      expect(await readFile(record.archivePath)).toEqual(bytes);
      expect(logger.info).toHaveBeenCalledWith(
        { sessionId: ref.id, reason: "archiving", description: "SDK append thinking_level_change" },
        "suppressed session metadata write"
      );
      expect(logger.info).toHaveBeenCalledWith(
        { sessionId: ref.id, reason: "archiving", description: "SDK append session_info" },
        "suppressed session metadata write"
      );
      await service.status(ref);
      expect(await readFile(record.archivePath)).toEqual(bytes);
      expect(await archiveStore.get(ref.id)).toEqual(record);
      await service.restore(ref);
      expect(await readFile(sessionFile)).toEqual(bytes);

      await service.status(ref);
      expect(SessionManager.open(sessionFile).getEntries()).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "thinking_level_change" }),
        expect.objectContaining({ type: "session_info", name: "extension startup metadata" }),
      ]));
      const fresh = await service.start(root);
      const freshManager = managers.at(-1);
      if (freshManager === undefined) throw new Error("Expected fresh active manager");
      expect(freshManager.getSessionId()).toBe(fresh.id);
      freshManager.appendMessage({ role: "user", content: "Persist fresh initialization", timestamp: 2 });
      expect(SessionManager.open(fresh.path).getEntries()).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "model_change" }),
        expect.objectContaining({ type: "thinking_level_change" }),
        expect.objectContaining({ type: "session_info", name: "extension startup metadata" }),
      ]));
      expect(startupCalls).toBe(3);
    } finally {
      await service?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves archived bytes across legacy and current read-only runtime construction", async () => {
    const variants = [
      {
        version: 2,
        tail: "opaque archived tail that must survive verbatim\n",
        finalLf: true,
      },
      { version: 3, tail: "", finalLf: false },
    ];

    for (const [index, variant] of variants.entries()) {
      const root = await mkdtemp(join(tmpdir(), `pi-webui-archive-view-${String(index)}-`));
      let service: PiSessionService | undefined;
      let reopenedService: PiSessionService | undefined;
      try {
        const cwd = join(root, "workspace");
        const sessionDirectory = join(root, "sessions");
        await mkdir(cwd, { recursive: true });
        await mkdir(sessionDirectory, { recursive: true });
        const sessionId = `archive-view-${String(index)}`;
        const sessionFile = join(sessionDirectory, `${sessionId}.jsonl`);
        const header = {
          type: "session",
          version: variant.version,
          id: sessionId,
          timestamp: "2026-11-21T12:00:00.000Z",
          cwd,
        };
        const message = {
          type: "message",
          id: "user-entry",
          parentId: null,
          timestamp: "2026-11-21T12:00:01.000Z",
          message: { role: "user", content: "read-only archive", timestamp: 1 },
        };
        const text = `${JSON.stringify(header)}\n${JSON.stringify(message)}\n${variant.tail}`;
        const originalBytes = Buffer.from(variant.finalLf ? text : text.replace(/\n$/u, ""), "utf8");
        await writeFile(sessionFile, originalBytes);
        const gateway = createPiSessionManagerGateway({
          agentDir: join(root, "agent"),
          env: { HOME: root, PI_WEBUI_AGENT_SESSION_DIR: sessionDirectory },
          sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
        });
        const archiveStore = new SessionArchiveStore(
          join(root, "archive.json"),
          join(root, "archive")
        );
        const record = await archiveStore.archive({
          sessionId,
          cwd,
          path: sessionFile,
          created: header.timestamp,
          modified: "2026-11-21T12:00:01.000Z",
          messageCount: 1,
          firstMessage: "read-only archive",
        });
        if (record.archivePath === undefined) throw new Error("Expected archive path");

        const createRuntime = async (options: {
          cwd: string;
          agentDir: string;
          sessionManager: Parameters<typeof createAgentSessionFromServices>[0]["sessionManager"];
        }) => {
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
              api.on("session_start", async () => {
                await Promise.resolve();
                api.setSessionName("read-only extension startup");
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
        };
        const makeService = () => new PiSessionService(new CapturingSessionEventHub(), {
          agentDir: join(root, "agent"),
          archiveStore,
          modelRuntime: testModelRuntime,
          sessionManager: gateway,
          createRuntime,
          heartbeatIntervalMs: 60_000,
        });

        service = makeService();
        const ref = { id: sessionId, cwd };
        await service.status(ref);
        await service.messages(ref);
        expect(await readFile(record.archivePath)).toEqual(originalBytes);
        await service.dispose();
        service = undefined;
        expect(await readFile(record.archivePath)).toEqual(originalBytes);

        reopenedService = makeService();
        await reopenedService.status(ref);
        expect(await readFile(record.archivePath)).toEqual(originalBytes);
        await reopenedService.restore(ref);
        expect(await readFile(sessionFile)).toEqual(originalBytes);
      } finally {
        await service?.dispose();
        await reopenedService?.dispose();
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("preserves a legacy archived record without archivePath through read-only status", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-legacy-archive-view-"));
    let service: PiSessionService | undefined;
    let reopenedService: PiSessionService | undefined;
    try {
      const cwd = join(root, "workspace");
      const sessionDirectory = join(root, "sessions");
      await mkdir(cwd, { recursive: true });
      await mkdir(sessionDirectory, { recursive: true });
      const sessionId = "legacy-archive-view";
      const sessionFile = join(sessionDirectory, `${sessionId}.jsonl`);
      const originalBytes = Buffer.from([
        JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: "2026-11-21T12:00:00.000Z", cwd }),
        JSON.stringify({ type: "message", id: "legacy-entry", parentId: null, timestamp: "2026-11-21T12:00:01.000Z", message: { role: "user", content: "legacy archive" } }),
      ].join("\n"), "utf8");
      await writeFile(sessionFile, originalBytes);
      const record = { sessionId, cwd, archivedAt: "2026-11-21T12:00:02.000Z", originalPath: sessionFile };
      const archiveStore = {
        list: () => Promise.resolve([record]),
        get: () => Promise.resolve(record),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(true),
      };
      const gateway = createPiSessionManagerGateway({
        agentDir: join(root, "agent"),
        env: { HOME: root, PI_WEBUI_AGENT_SESSION_DIR: sessionDirectory },
        sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
      });
      const createRuntime = async (options: {
        cwd: string;
        agentDir: string;
        sessionManager: Parameters<typeof createAgentSessionFromServices>[0]["sessionManager"];
      }) => {
        const baseServices = fakeAgentSessionServices();
        const services = { ...baseServices, cwd: options.cwd };
        const created = await createAgentSessionFromServices({
          services,
          sessionManager: options.sessionManager,
          model: testModel(),
        });
        return { ...created, services, diagnostics: [] };
      };
      const makeService = () => new PiSessionService(new CapturingSessionEventHub(), {
        agentDir: join(root, "agent"),
        archiveStore,
        modelRuntime: testModelRuntime,
        sessionManager: gateway,
        createRuntime,
        heartbeatIntervalMs: 60_000,
      });

      service = makeService();
      const ref = { id: sessionId, cwd };
      await service.status(ref);
      await service.messages(ref);
      expect(await readFile(sessionFile)).toEqual(originalBytes);
      await service.dispose();
      service = undefined;
      reopenedService = makeService();
      await reopenedService.status(ref);
      expect(await readFile(sessionFile)).toEqual(originalBytes);
      await reopenedService.restore(ref);
      expect(await readFile(sessionFile)).toEqual(originalBytes);
    } finally {
      await service?.dispose();
      await reopenedService?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
  it("permanently deletes archived sessions through the archive store", async () => {
    const deletedSessionIds: string[] = [];
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-delete-test" });
    const registration = notificationStore.registerSession("archived", "/workspace");
    notificationStore.addNotification(registration.generation, "delete me", "info");
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      archiveStore: {
        list: () => Promise.resolve([]),
        get: (sessionId) => Promise.resolve(sessionId === "archived" || "archived".startsWith(sessionId)
          ? { sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" }
          : undefined),
        archive: () => { throw new Error("archive should not be called for records that already have archive files"); },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: (sessionId) => {
          deletedSessionIds.push(sessionId);
          return Promise.resolve();
        },
      },
      sessionManager: sessionGateway([sessionRecord("active")]),
      heartbeatIntervalMs: 60_000,
    });

    await expect(service.deleteArchived("arch")).resolves.toBeUndefined();
    await expect(service.deleteArchived("active")).rejects.toThrow("Archived session not found");

    expect(deletedSessionIds).toEqual(["archived"]);
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    await service.dispose();
  });

  it("clears residual notifications before restoring an archived session", async () => {
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-restore-test" });
    const registration = notificationStore.registerSession("archived", "/workspace");
    notificationStore.addNotification(registration.generation, "restore me", "info");
    const restore = vi.fn(() => Promise.resolve());
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve({ sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" }),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore,
        isArchived: () => Promise.resolve(true),
      },
      sessionManager: sessionGateway([]),
      heartbeatIntervalMs: 60_000,
    });

    await service.restore(sessionRef("archived"));

    expect(restore).toHaveBeenCalledWith("archived");
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    await service.dispose();
  });

  it("bulk archives inactive sessions by cwd without opening runtimes", async () => {
    const recordsByCwd = new Map([
      ["/one", [sessionRecord("a", "/one"), sessionRecord("b", "/one")]],
      ["/two", [sessionRecord("c", "/two")]],
    ]);
    const listCalls: string[] = [];
    const open = vi.fn(() => { throw new Error("bulk archive should not open inactive runtimes"); });
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }))));
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-bulk-archive-test" });
    for (const [sessionId, cwd] of [["a", "/one"], ["b", "/one"], ["c", "/two"]] as const) {
      const registration = notificationStore.registerSession(sessionId, cwd);
      notificationStore.addNotification(registration.generation, `notice ${sessionId}`, "info");
    }
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => {
          listCalls.push(cwd);
          return Promise.resolve(recordsByCwd.get(cwd) ?? []);
        },
        open,
      },
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.archiveMany([{ id: "a", cwd: "/one" }, { id: "b", cwd: "/one" }, { id: "c", cwd: "/two" }]);

    expect(result).toMatchObject({ archived: true, archivedSessionIds: ["a", "b", "c"], failures: [] });
    expect(listCalls).toEqual(["/one", "/two"]);
    expect(open).not.toHaveBeenCalled();
    expect(archiveMany).toHaveBeenCalledTimes(1);
    expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["a", "b", "c"]);
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    await service.dispose();
  });

  it("bulk archive reports per-session failures without aborting other archives", async () => {
    const busy = fakeRuntime("busy", { isStreaming: true });
    let createCalls = 0;
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }))));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: () => {
        createCalls += 1;
        return Promise.resolve(busy.runtime);
      },
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: () => Promise.resolve([sessionRecord("busy"), sessionRecord("ok")]),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("busy"));
    const result = await service.archiveMany([{ id: "busy", cwd: "/workspace" }, { id: "ok", cwd: "/workspace" }, { id: "missing", cwd: "/workspace" }]);

    expect(createCalls).toBe(1);
    expect(busy.calls.abort).toBe(0);
    expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["ok"]);
    expect(result.archivedSessionIds).toEqual(["ok"]);
    expect(result.failures).toEqual([
      { sessionId: "busy", error: "Stop current session activity before archiving" },
      { sessionId: "missing", error: "Session not found" },
    ]);
    await service.dispose();
  });

  it("bulk deletes only archived sessions and skips busy active archived runtimes", async () => {
    const busyRecord = { sessionId: "busy-archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/busy.jsonl" };
    const idleRecord = { sessionId: "idle-archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/idle.jsonl" };
    const busy = fakeRuntime("busy-archived", { isStreaming: true });
    const deleteArchivedMany = vi.fn((sessionIds: readonly string[]) => Promise.resolve([...sessionIds]));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(busy.runtime),
      archiveStore: {
        list: () => Promise.resolve([busyRecord, idleRecord]),
        get: (sessionId) => Promise.resolve(sessionId === "busy-archived" ? busyRecord : undefined),
        archive: () => { throw new Error("archive should not be called for records that already have archive files"); },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.resolve(),
        deleteArchivedMany,
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: () => Promise.resolve([sessionRecord("unarchived")]),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("busy-archived"));
    const result = await service.deleteArchivedMany([{ id: "busy-archived", cwd: "/workspace" }, { id: "idle-archived", cwd: "/workspace" }, { id: "unarchived", cwd: "/workspace" }]);

    expect(busy.calls.abort).toBe(0);
    expect(deleteArchivedMany).toHaveBeenCalledWith(["idle-archived"]);
    expect(result.deletedSessionIds).toEqual(["idle-archived"]);
    expect(result.failures).toEqual([
      { sessionId: "busy-archived", error: "Stop current session activity before deleting archived session" },
      { sessionId: "unarchived", error: "Archived session not found" },
    ]);
    await service.dispose();
  });

  it("bulk delete moves legacy archived records with one workspace scan before deleting", async () => {
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z", archivePath: `/archive/${input.sessionId}.jsonl` }))));
    const deleteArchivedMany = vi.fn((sessionIds: readonly string[]) => Promise.resolve([...sessionIds]));
    const listCalls: string[] = [];
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      archiveStore: {
        list: () => Promise.resolve([
          { sessionId: "legacy-a", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z" },
          { sessionId: "legacy-b", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z" },
          { sessionId: "moved", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/moved.jsonl" },
        ]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.resolve(),
        deleteArchivedMany,
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => {
          listCalls.push(cwd);
          return Promise.resolve([sessionRecord("legacy-a"), sessionRecord("legacy-b"), sessionRecord("unarchived")]);
        },
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.deleteArchivedMany([{ id: "legacy-a", cwd: "/workspace" }, { id: "legacy-b", cwd: "/workspace" }, { id: "moved", cwd: "/workspace" }]);

    expect(listCalls).toEqual(["/workspace"]);
    expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["legacy-a", "legacy-b"]);
    expect(deleteArchivedMany).toHaveBeenCalledWith(["legacy-a", "legacy-b", "moved"]);
    expect(result.deletedSessionIds).toEqual(["legacy-a", "legacy-b", "moved"]);
    expect(result.failures).toEqual([]);
    await service.dispose();
  });

  it("previews session cleanup without mutating and executes a recomputed plan", async () => {
    const archivedInputs: string[] = [];
    const deletedSessionIds: string[] = [];
    let listAllCalls = 0;
    const archived = { sessionId: "archived-old", cwd: "/old-project", archivedAt: "2026-04-01T00:00:00.000Z", archivePath: "/archive/archived-old.jsonl" };
    const otherArchived = { sessionId: "archived-other", cwd: "/other-project", archivedAt: "2026-04-01T00:00:00.000Z", archivePath: "/archive/archived-other.jsonl" };
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-cleanup-test" });
    for (const sessionId of ["execute-only", "archived-old"]) {
      const registration = notificationStore.registerSession(sessionId, "/old-project");
      notificationStore.addNotification(registration.generation, `notice ${sessionId}`, "warning");
    }
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      archiveStore: {
        list: () => Promise.resolve([archived, otherArchived]),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("cleanup should use archiveMany")),
        archiveMany: (inputs) => {
          archivedInputs.push(...inputs.map((input) => input.sessionId));
          return Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-06-25T00:00:00.000Z" })));
        },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.reject(new Error("cleanup should use deleteArchivedMany")),
        deleteArchivedMany: (sessionIds) => {
          deletedSessionIds.push(...sessionIds);
          return Promise.resolve([...sessionIds]);
        },
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: () => Promise.resolve([]),
        listAll: () => {
          listAllCalls += 1;
          return Promise.resolve([
            listAllCalls === 1 ? sessionRecord("preview-only", "/old-project") : sessionRecord("execute-only", "/old-project"),
            listAllCalls === 1 ? sessionRecord("preview-other", "/other-project") : sessionRecord("execute-other", "/other-project"),
          ]);
        },
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    const preview = await service.cleanupPreview({ thresholds: { archiveIdleDays: 30, deleteArchivedDays: 30 }, projectCwds: ["/old-project"] });
    expect(preview.totals).toEqual({ archiveCount: 1, deleteCount: 1 });
    expect(preview.projects).toEqual([{ cwd: "/old-project", archiveCount: 1, deleteCount: 1 }]);
    expect(archivedInputs).toEqual([]);
    expect(deletedSessionIds).toEqual([]);
    expect(notificationStore.catalogSnapshot().sessions).toHaveLength(2);

    const result = await service.cleanup({ thresholds: { archiveIdleDays: 30, deleteArchivedDays: 30 }, projectCwds: ["/old-project"] });
    expect(result.archivedSessionIds).toEqual(["execute-only"]);
    expect(result.deletedSessionIds).toEqual(["archived-old"]);
    expect(archivedInputs).toEqual(["execute-only"]);
    expect(deletedSessionIds).toEqual(["archived-old"]);
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);

    await service.dispose();
  });

  it("moves legacy cleanup delete records with one workspace scan before batch deleting", async () => {
    const listCalls: string[] = [];
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-06-25T00:00:00.000Z", archivePath: `/archive/${input.sessionId}.jsonl` }))));
    const deleteArchivedMany = vi.fn((sessionIds: readonly string[]) => Promise.resolve([...sessionIds]));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      archiveStore: {
        list: () => Promise.resolve([
          { sessionId: "legacy-a", cwd: "/old-project", archivedAt: "2026-04-01T00:00:00.000Z" },
          { sessionId: "legacy-b", cwd: "/old-project", archivedAt: "2026-04-01T00:00:00.000Z" },
        ]),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("cleanup should use archiveMany")),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.reject(new Error("cleanup should use deleteArchivedMany")),
        deleteArchivedMany,
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => {
          listCalls.push(cwd);
          return Promise.resolve([sessionRecord("legacy-a", cwd), sessionRecord("legacy-b", cwd)]);
        },
        listAll: () => Promise.resolve([]),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.cleanup({ thresholds: { deleteArchivedDays: 30 }, projectCwds: ["/old-project"] });

    expect(listCalls).toEqual(["/old-project"]);
    expect(archiveMany).toHaveBeenCalledTimes(1);
    expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["legacy-a", "legacy-b"]);
    expect(deleteArchivedMany).toHaveBeenCalledWith(["legacy-a", "legacy-b"]);
    expect(result.deletedSessionIds).toEqual(["legacy-a", "legacy-b"]);

    await service.dispose();
  });

  it("skips busy active sessions during cleanup execution", async () => {
    const fake = fakeRuntime("busy-open", { isStreaming: true, sessionManager: fakeSessionManager("/old-project"), sessionFile: "/sessions/busy-open.jsonl" });
    const archivedInputs: string[] = [];
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      createAgentRuntime: runtimeCreator(fake.runtime),
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => {
          archivedInputs.push(input.sessionId);
          return Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-06-25T00:00:00.000Z" });
        },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager("/old-project"),
        list: () => Promise.resolve([sessionRecord("busy-open", "/old-project")]),
        listAll: () => Promise.resolve([sessionRecord("busy-open", "/old-project")]),
        open: () => fakeSessionManager("/old-project"),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status("busy-open");
    const result = await service.cleanup({ thresholds: { archiveIdleDays: 1 } });

    expect(result.archivedSessionIds).toEqual([]);
    expect(result.skippedBusySessionIds).toEqual(["busy-open"]);
    expect(archivedInputs).toEqual([]);
    expect(fake.calls.abort).toBe(0);

    await service.dispose();
  });

});
