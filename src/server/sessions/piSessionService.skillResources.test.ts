import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseSlashCommand } from "../../client/src/api/parsers.js";
import type { SessionSkillResource } from "../../shared/apiTypes.js";
import { canPublishSkillResources, PiSessionService, type PiSessionRuntime } from "./piSessionService.js";
import { CapturingSessionEventHub, emptyArchiveStore, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime, type RuntimeCreator } from "./piSessionService.testSupport.js";

const deferredSkillReads = vi.hoisted(() => new Map<string, {
  started(): void;
  promise: Promise<void>;
}>());

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (
      path: Parameters<typeof actual.readFile>[0],
      options?: Parameters<typeof actual.readFile>[1],
    ) => {
      const gate = typeof path === "string" ? deferredSkillReads.get(path) : undefined;
      gate?.started();
      await gate?.promise;
      return await actual.readFile(path, options);
    },
  };
});

const TEST_AGENT_DIR = "/tmp/pi-webui-test-agent";
const skillSource: SessionSkillResource["sourceInfo"] = {
  source: "extension:project-manager",
  scope: "temporary",
};

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function skillRecord(filePath: string, name = "project-manager", sourceInfo = skillSource) {
  return { name, description: "Project Manager skill", filePath, sourceInfo };
}

function makeService(
  runtime: PiSessionRuntime,
  createAgentRuntime: RuntimeCreator = runtimeCreator(runtime),
  archiveStore: NonNullable<ConstructorParameters<typeof PiSessionService>[1]["archiveStore"]> = emptyArchiveStore(),
) {
  return new PiSessionService(new CapturingSessionEventHub(), {
    agentDir: TEST_AGENT_DIR,
    modelRuntime: testModelRuntime,
    createAgentRuntime,
    sessionManager: sessionGateway([sessionRecord(runtime.session.sessionId)]),
    archiveStore,
    heartbeatIntervalMs: 60_000,
  });
}

async function writeSkillFile(root: string, name = "project-manager"): Promise<string> {
  const skillDir = join(root, name);
  await mkdir(skillDir, { recursive: true });
  const filePath = join(skillDir, "SKILL.md");
  await writeFile(filePath, `---\nname: ${name}\ndescription: A current skill resource.\n---\n\nInstructions.\n`, "utf8");
  return filePath;
}

describe("PiSessionService active skill resources", () => {
  it("returns verified current skill metadata from an active ready runtime", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-session-skills-"));
    const filePath = await writeSkillFile(directory);
    const fake = fakeRuntime("active-skills", {
      resourceLoader: { getSkills: () => ({ skills: [skillRecord(filePath)] }) },
    });
    const service = makeService(fake.runtime);

    try {
      await service.status(sessionRef("active-skills"));

      const response = await service.skillResources(sessionRef("active-skills"));
      expect(response.runtimeGeneration).toBeGreaterThan(0);
      expect(response).toMatchObject({
        sessionId: "active-skills",
        runtimeStatus: "ready",
        ready: true,
        skills: [{ name: "project-manager", filePath, sourceInfo: skillSource }],
      });
    } finally {
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["inactive", "archived", "missing"])("returns generation zero without opening a %s session", async (kind) => {
    const fake = fakeRuntime("never-opened");
    const createAgentRuntime = vi.fn(runtimeCreator(fake.runtime));
    const archiveStore = {
      ...emptyArchiveStore(),
      isArchived: vi.fn(() => Promise.resolve(kind === "archived")),
    };
    const service = makeService(fake.runtime, createAgentRuntime, archiveStore);
    const id = kind === "missing" ? "missing" : "never-opened";

    try {
      await expect(service.skillResources(sessionRef(id))).resolves.toEqual({
        sessionId: id,
        runtimeGeneration: 0,
        runtimeStatus: "absent",
        ready: false,
        skills: [],
      });
      expect(createAgentRuntime).not.toHaveBeenCalled();
      expect(archiveStore.isArchived).not.toHaveBeenCalled();
    } finally {
      await service.dispose();
    }
  });

  it("returns absent for an already-open archive-view runtime", async () => {
    const manager = fakeSessionManager();
    const fake = fakeRuntime("archive-view", { sessionManager: manager });
    const createAgentRuntime = vi.fn(runtimeCreator(fake.runtime));
    const readSkills = vi.spyOn(fake.session.resourceLoader, "getSkills");
    const archiveRecord = {
      sessionId: "archive-view",
      cwd: "/workspace",
      archivedAt: "2026-01-02T00:00:00.000Z",
      archivePath: "/archive/archive-view.jsonl",
    };
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime,
      sessionManager: { ...sessionGateway([]), openReadOnly: () => manager },
      archiveStore: {
        ...emptyArchiveStore(),
        get: () => Promise.resolve(archiveRecord),
        isArchived: () => Promise.resolve(true),
      },
      heartbeatIntervalMs: 60_000,
    });

    try {
      await service.status(sessionRef("archive-view"));
      await expect(service.skillResources(sessionRef("archive-view"))).resolves.toEqual({
        sessionId: "archive-view",
        runtimeGeneration: 0,
        runtimeStatus: "absent",
        ready: false,
        skills: [],
      });
      expect(createAgentRuntime).toHaveBeenCalledTimes(1);
      expect(readSkills).not.toHaveBeenCalled();
    } finally {
      await service.dispose();
    }
  });

  it("rejects a deferred live read after an archive-view runtime replaces it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-session-skills-archive-"));
    const filePath = await writeSkillFile(directory);
    const sessionId = "archive-during-read";
    const record = {
      sessionId,
      cwd: "/workspace",
      archivedAt: "2026-01-02T00:00:00.000Z",
      archivePath: "/archive/archive-during-read.jsonl",
    };
    let archived = false;
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: (_factory, options) => Promise.resolve(fakeRuntime(sessionId, {
        sessionManager: options.sessionManager,
        resourceLoader: { getSkills: () => ({ skills: [skillRecord(filePath)] }) },
      }).runtime),
      sessionManager: sessionGateway([sessionRecord(sessionId)]),
      archiveStore: {
        ...emptyArchiveStore(),
        get: () => Promise.resolve(archived ? record : undefined),
        isArchived: () => Promise.resolve(archived),
        archive: () => {
          archived = true;
          return Promise.resolve(record);
        },
      },
      heartbeatIntervalMs: 60_000,
    });
    const gate = deferred();
    const readStarted = deferred();

    try {
      await service.status(sessionRef(sessionId));
      deferredSkillReads.set(filePath, { started: () => { readStarted.resolve(); }, promise: gate.promise });
      const oldRead = service.skillResources(sessionRef(sessionId));
      await readStarted.promise;
      await service.archive(sessionRef(sessionId));
      await service.status(sessionRef(sessionId));
      gate.resolve();
      await expect(oldRead).resolves.toEqual({
        sessionId,
        runtimeGeneration: 0,
        runtimeStatus: "absent",
        ready: false,
        skills: [],
      });
    } finally {
      deferredSkillReads.delete(filePath);
      gate.resolve();
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports discovering resources during an in-place runtime reload", async () => {
    const fake = fakeRuntime("discovering-skills");
    const reloadStarted = deferred();
    const finishReload = deferred();
    fake.session.reload = async () => {
      reloadStarted.resolve();
      await finishReload.promise;
    };
    const service = makeService(fake.runtime);

    try {
      await service.status(sessionRef("discovering-skills"));
      const reload = service.runCommand(sessionRef("discovering-skills"), "/reload");
      await reloadStarted.promise;

      const discovering = await service.skillResources(sessionRef("discovering-skills"));
      expect(discovering).toMatchObject({
        sessionId: "discovering-skills",
        runtimeStatus: "discovering",
        ready: false,
        skills: [],
      });
      expect(discovering.runtimeGeneration).toBeGreaterThan(0);

      finishReload.resolve();
      await reload;
      await expect(service.skillResources(sessionRef("discovering-skills"))).resolves.toMatchObject({
        runtimeGeneration: discovering.runtimeGeneration,
        runtimeStatus: "ready",
        ready: true,
      });
    } finally {
      finishReload.resolve();
      await service.dispose();
    }
  });

  it("omits malformed and deleted SKILL.md files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-session-skills-invalid-"));
    const malformedPath = join(directory, "malformed", "SKILL.md");
    const deletedPath = await writeSkillFile(directory, "deleted");
    const missingDescriptionPath = await writeSkillFile(directory, "missing-description");
    const mismatchedNamePath = await writeSkillFile(directory, "mismatched-name");
    const validPath = await writeSkillFile(directory);
    await writeFile(missingDescriptionPath, "---\nname: missing-description\n---\nInstructions.\n", "utf8");
    await rm(deletedPath);
    await mkdir(join(directory, "malformed"), { recursive: true });
    await writeFile(malformedPath, "---\nname: [invalid\ndescription: broken\n---\n", "utf8");
    const fake = fakeRuntime("invalid-skills", {
      resourceLoader: {
        getSkills: () => ({
          skills: [
            skillRecord(validPath),
            skillRecord(malformedPath),
            skillRecord(deletedPath, "deleted"),
            skillRecord(missingDescriptionPath, "missing-description"),
            skillRecord(mismatchedNamePath, "previous-name"),
          ],
        }),
      },
    });
    const service = makeService(fake.runtime);

    try {
      await service.status(sessionRef("invalid-skills"));

      await expect(service.skillResources(sessionRef("invalid-skills"))).resolves.toMatchObject({
        runtimeStatus: "ready",
        ready: true,
        skills: [{ name: "project-manager", filePath: validPath, sourceInfo: skillSource }],
      });
    } finally {
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves supplied skill metadata through the commands parser and omits missing metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-session-commands-"));
    const filePath = await writeSkillFile(directory);
    const fake = fakeRuntime("skill-commands", {
      resourceLoader: {
        getSkills: () => ({
          skills: [
            skillRecord(filePath),
            { name: "legacy-skill", description: "No current metadata" },
            { name: "missing-source", description: "Missing source data", filePath },
            { name: "missing-file", description: "Missing file path", sourceInfo: skillSource },
          ],
        }),
      },
    });
    const service = makeService(fake.runtime);

    try {
      await service.status(sessionRef("skill-commands"));
      const commands = await service.commands(sessionRef("skill-commands"));
      const skillCommands = commands.filter((command) => command.source === "skill");
      const projectManager = skillCommands.find((command) => command.name === "skill:project-manager");

      expect(projectManager).toBeDefined();
      expect(parseSlashCommand(projectManager)).toMatchObject({
        name: "skill:project-manager",
        source: "skill",
        skillResource: { name: "project-manager", filePath, sourceInfo: skillSource },
      });
      expect(skillCommands.find((command) => command.name === "skill:legacy-skill")).not.toHaveProperty("skillResource");
      expect(skillCommands.find((command) => command.name === "skill:missing-source")).not.toHaveProperty("skillResource");
      expect(skillCommands.find((command) => command.name === "skill:missing-file")).not.toHaveProperty("skillResource");

      fake.session.resourceLoader.getSkills = () => ({ skills: [{ name: "project-manager" }] });
      const refreshedCommand = (await service.commands(sessionRef("skill-commands")))
        .find((command) => command.name === "skill:project-manager");
      expect(refreshedCommand).toBeDefined();
      expect(parseSlashCommand(refreshedCommand)).not.toHaveProperty("skillResource");
    } finally {
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps resources hidden when in-place discovery fails", async () => {
    const fake = fakeRuntime("failed-discovery");
    const service = makeService(fake.runtime);

    try {
      await service.status(sessionRef("failed-discovery"));
      const prior = await service.skillResources(sessionRef("failed-discovery"));
      fake.session.reload = () => Promise.reject(new Error("discovery failed"));

      await expect(service.runCommand(sessionRef("failed-discovery"), "/reload")).resolves.toMatchObject({
        message: "Reload failed: discovery failed",
      });
      const failed = await service.skillResources(sessionRef("failed-discovery"));
      expect(failed.runtimeGeneration).toBeGreaterThan(prior.runtimeGeneration);
      expect(failed).toMatchObject({ runtimeStatus: "discovering", ready: false, skills: [] });
    } finally {
      await service.dispose();
    }
  });

  it("rejects a deferred read when an in-place reload advances its generation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-session-skills-reload-"));
    const filePath = await writeSkillFile(directory);
    const fake = fakeRuntime("in-place-generation", {
      resourceLoader: { getSkills: () => ({ skills: [skillRecord(filePath)] }) },
    });
    const service = makeService(fake.runtime);
    const gate = deferred();
    const readStarted = deferred();

    try {
      await service.status(sessionRef("in-place-generation"));
      const before = await service.skillResources(sessionRef("in-place-generation"));
      deferredSkillReads.set(filePath, { started: () => { readStarted.resolve(); }, promise: gate.promise });
      const oldRead = service.skillResources(sessionRef("in-place-generation"));
      await readStarted.promise;

      await service.runCommand(sessionRef("in-place-generation"), "/reload");
      deferredSkillReads.delete(filePath);
      const after = await service.skillResources(sessionRef("in-place-generation"));
      expect(after.runtimeGeneration).toBeGreaterThan(before.runtimeGeneration);
      expect(after.skills).toHaveLength(1);

      gate.resolve();
      await expect(oldRead).resolves.toEqual({
        sessionId: "in-place-generation",
        runtimeGeneration: after.runtimeGeneration,
        runtimeStatus: "discovering",
        ready: false,
        skills: [],
      });
    } finally {
      deferredSkillReads.delete(filePath);
      gate.resolve();
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("makes an archive-transition read absent without opening another runtime", async () => {
    const fake = fakeRuntime("archiving-skills");
    const createAgentRuntime = vi.fn(runtimeCreator(fake.runtime));
    const archiveStarted = deferred();
    const finishArchive = deferred<never>();
    const archiveStore = {
      ...emptyArchiveStore(),
      archive: () => {
        archiveStarted.resolve();
        return finishArchive.promise;
      },
    };
    const service = makeService(fake.runtime, createAgentRuntime, archiveStore);

    try {
      await service.status(sessionRef("archiving-skills"));
      const archive = service.archive(sessionRef("archiving-skills"));
      const archiveResult = expect(archive).rejects.toThrow("archive interrupted");
      await archiveStarted.promise;

      await expect(service.skillResources(sessionRef("archiving-skills"))).resolves.toEqual({
        sessionId: "archiving-skills",
        runtimeGeneration: 0,
        runtimeStatus: "absent",
        ready: false,
        skills: [],
      });
      expect(createAgentRuntime).toHaveBeenCalledTimes(1);
      finishArchive.reject(new Error("archive interrupted"));
      await archiveResult;
    } finally {
      finishArchive.reject(new Error("archive interrupted"));
      await service.dispose();
    }
  });

  it("keeps exact workspace lookups isolated and does not widen absent ids to prefixes", async () => {
    const fake = fakeRuntime("exact-skill-session");
    const createAgentRuntime = vi.fn(runtimeCreator(fake.runtime));
    const service = makeService(fake.runtime, createAgentRuntime);

    try {
      await service.status(sessionRef("exact-skill-session"));
      const readSkills = vi.spyOn(fake.session.resourceLoader, "getSkills");
      await expect(service.skillResources(sessionRef("exact-skill-session", "/another-workspace"))).rejects.toMatchObject({ code: "session-mismatch" });
      expect(readSkills).not.toHaveBeenCalled();
      await expect(service.skillResources(sessionRef("exact-skill"))).resolves.toEqual({
        sessionId: "exact-skill",
        runtimeGeneration: 0,
        runtimeStatus: "absent",
        ready: false,
        skills: [],
      });
      await expect(service.skillResources(sessionRef("missing-skill", "/another-workspace"))).resolves.toEqual({
        sessionId: "missing-skill",
        runtimeGeneration: 0,
        runtimeStatus: "absent",
        ready: false,
        skills: [],
      });
      expect(createAgentRuntime).toHaveBeenCalledTimes(1);
    } finally {
      await service.dispose();
    }
  });

  it("rejects a deferred old-generation read after the same session is reopened", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-session-skills-race-"));
    const filePath = await writeSkillFile(directory);
    const first = fakeRuntime("replacement-skills", {
      resourceLoader: { getSkills: () => ({ skills: [skillRecord(filePath)] }) },
    });
    const second = fakeRuntime("replacement-skills", {
      resourceLoader: { getSkills: () => ({ skills: [skillRecord(filePath)] }) },
    });
    const runtimes = [first.runtime, second.runtime];
    let createCalls = 0;
    const createAgentRuntime: RuntimeCreator = async () => {
      await Promise.resolve();
      const runtime = runtimes[createCalls];
      createCalls += 1;
      if (runtime === undefined) throw new Error("unexpected runtime creation");
      return runtime;
    };
    const service = makeService(first.runtime, createAgentRuntime);
    const gate = deferred();
    const readStarted = deferred();

    try {
      await service.status(sessionRef("replacement-skills"));
      const firstGeneration = (await service.skillResources(sessionRef("replacement-skills"))).runtimeGeneration;
      deferredSkillReads.set(filePath, { started: () => { readStarted.resolve(); }, promise: gate.promise });
      const oldRead = service.skillResources(sessionRef("replacement-skills"));
      await readStarted.promise;

      await service.reload(sessionRef("replacement-skills"));
      deferredSkillReads.delete(filePath);
      const replacement = await service.skillResources(sessionRef("replacement-skills"));
      expect(replacement.runtimeGeneration).toBeGreaterThan(firstGeneration);
      expect(canPublishSkillResources({
        requestedSessionId: "replacement-skills",
        requestedCwd: "/workspace",
        activeSession: { runtime: second.runtime, unsubscribe: () => undefined },
        capturedSession: first.session,
        capturedGeneration: firstGeneration,
        currentGeneration: replacement.runtimeGeneration,
        capturedReady: true,
        currentReady: true,
      })).toBe(false);

      gate.resolve();
      await expect(oldRead).resolves.toMatchObject({
        sessionId: "replacement-skills",
        runtimeGeneration: replacement.runtimeGeneration,
        runtimeStatus: "discovering",
        ready: false,
        skills: [],
      });
    } finally {
      deferredSkillReads.delete(filePath);
      gate.resolve();
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("canPublishSkillResources", () => {
  it("requires the exact requested session, workspace, captured session, generation, and both readiness values", () => {
    const fake = fakeRuntime("resource-publication");
    const input: Parameters<typeof canPublishSkillResources>[0] = {
      requestedSessionId: "resource-publication",
      requestedCwd: "/workspace",
      activeSession: { runtime: fake.runtime, unsubscribe: () => undefined },
      capturedSession: fake.session,
      capturedGeneration: 3,
      currentGeneration: 3,
      capturedReady: true,
      currentReady: true,
    };
    expect(canPublishSkillResources(input)).toBe(true);
    const changes: Partial<typeof input>[] = [
      { requestedSessionId: "resource" },
      { requestedSessionId: "different-session" },
      { requestedCwd: "/different-workspace" },
      { activeSession: undefined },
      { capturedSession: undefined },
      { capturedSession: fakeRuntime("resource-publication").session },
      { capturedGeneration: 0, currentGeneration: 0 },
      { currentGeneration: 4 },
      { capturedReady: false },
      { currentReady: false },
    ];
    for (const change of changes) {
      expect(canPublishSkillResources({ ...input, ...change }), JSON.stringify(change)).toBe(false);
    }
  });
});
