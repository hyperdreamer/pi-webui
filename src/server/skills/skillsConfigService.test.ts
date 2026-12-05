import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveAgentProfileDescriptor, SkillInfo } from "../../shared/apiTypes.js";
import { SkillsCatalogSupersededError, SkillsConfigNotFoundError, SkillsConfigService } from "./skillsConfigService.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  const directories = temporaryDirectories.splice(0);
  await Promise.all(directories.map(async (path) => {
    await rm(path, { recursive: true, force: true });
  }));
});

describe("SkillsConfigService", () => {
  it("toggles disable-model-invocation only for a skill loaded in the selected workspace", async () => {
    const root = await temporaryDirectory();
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const filePath = join(cwd, ".pi", "skills", "testing", "SKILL.md");
    await mkdir(join(filePath, ".."), { recursive: true });
    await writeFile(filePath, "---\nname: testing\n---\nTest safely.\n", "utf8");
    const loadedSkill: SkillInfo = {
      name: "testing",
      description: "Test safely.",
      filePath,
      baseDir: join(filePath, ".."),
      disableModelInvocation: false,
      sourceInfo: { scope: "project" },
    };
    const loadSkills = vi.fn().mockResolvedValue([loadedSkill]);
    const skills = new SkillsConfigService(serviceDependencies({ agentDir, loadSkills }));

    await expect(skills.toggle({ cwd, filePath, disableModelInvocation: true })).resolves.toEqual({ success: true });
    await expect(readFile(filePath, "utf8")).resolves.toBe("---\ndisable-model-invocation: true\nname: testing\n---\nTest safely.\n");
    await expect(skills.toggle({ cwd, filePath, disableModelInvocation: false })).resolves.toEqual({ success: true });
    await expect(readFile(filePath, "utf8")).resolves.toBe("---\nname: testing\n---\nTest safely.\n");
    expect(loadSkills).toHaveBeenCalledWith(cwd, agentDir);
  });

  it("replaces an explicit false toggle with one parsable true frontmatter key", async () => {
    const root = await temporaryDirectory();
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const filePath = join(cwd, ".pi", "skills", "testing", "SKILL.md");
    await mkdir(join(filePath, ".."), { recursive: true });
    await writeFile(filePath, "---\nname: testing\ndisable-model-invocation: false\n---\nTest safely.\n", "utf8");
    const loadedSkill: SkillInfo = {
      name: "testing",
      description: "Test safely.",
      filePath,
      baseDir: join(filePath, ".."),
      disableModelInvocation: false,
      sourceInfo: { scope: "project" },
    };
    const skills = new SkillsConfigService(serviceDependencies({ agentDir, loadSkills: () => Promise.resolve([loadedSkill]) }));

    await expect(skills.toggle({ cwd, filePath, disableModelInvocation: true })).resolves.toEqual({ success: true });

    const updated = await readFile(filePath, "utf8");
    expect(updated).toBe("---\nname: testing\ndisable-model-invocation: true\n---\nTest safely.\n");
    expect(parseFrontmatter(updated).frontmatter).toMatchObject({
      name: "testing",
      "disable-model-invocation": true,
    });
  });

  it("rejects a toggle request for a path that the selected workspace did not load", async () => {
    const root = await temporaryDirectory();
    const cwd = join(root, "project");
    const skills = new SkillsConfigService(serviceDependencies({ agentDir: join(root, "agent"), loadSkills: () => Promise.resolve([]) }));

    await expect(skills.toggle({
      cwd,
      filePath: join(cwd, ".pi", "skills", "unloaded", "SKILL.md"),
      disableModelInvocation: true,
    })).rejects.toBeInstanceOf(SkillsConfigNotFoundError);
  });

  it("returns parsable CLI results when skills.sh and the CLI both fail after producing output", async () => {
    const cliError = Object.assign(new Error("skills find exited unsuccessfully"), {
      stdout: "owner/repo@testing  2K installs\n└ https://skills.sh/owner/repo/testing\n",
      stderr: "",
    });
    const skills = new SkillsConfigService(serviceDependencies({
      agentDir: "/agent",
      loadSkills: () => Promise.resolve([]),
      fetcher: () => Promise.resolve(new Response("Unavailable", { status: 503 })),
      runNpx: () => Promise.reject(cliError),
    }));

    await expect(skills.search({ query: "testing", limit: 1 })).resolves.toEqual({
      results: [{
        package: "owner/repo@testing",
        installs: "2K installs",
        url: "https://skills.sh/owner/repo/testing",
      }],
    });
  });
});

const profile: ActiveAgentProfileDescriptor = {
  schemaVersion: 1,
  revision: `sha256:${"a".repeat(64)}`,
  command: "pi",
  dir: "/agent",
  sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
};

function generationStore(initial = 0) {
  let generation = initial;
  return {
    current: vi.fn(() => Promise.resolve(generation)),
    advanceDirectMutation: vi.fn(() => { generation += 1; return Promise.resolve(generation); }),
    acknowledge: vi.fn((request: { mutationId: string }) => Promise.resolve({ acknowledged: true as const, mutationId: request.mutationId, catalogGeneration: generation })),
    advance: () => { generation += 1; return generation; },
  };
}

function checkedSettingsAdapter() {
  return {
    flushChecked: vi.fn(() => Promise.resolve()),
    observeChecked: vi.fn((configurationScope: "global" | "project", cwd: string) => Promise.resolve({
      configurationScope,
      cwd,
      configurationDigest: "b".repeat(64),
      observedAt: "2026-11-25T12:00:00.000Z",
    })),
  };
}

function serviceDependencies(overrides: Partial<ConstructorParameters<typeof SkillsConfigService>[0]>): ConstructorParameters<typeof SkillsConfigService>[0] {
  return {
    agentDir: "/agent",
    profileIdentity: profile,
    generationStore: generationStore(),
    checkedSettingsAdapter: checkedSettingsAdapter(),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-webui-skills-config-service-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("SkillsConfigService catalog admission", () => {
  it("preserves skills resolved from global, project, explicit, package, and extension sources", async () => {
    const sources: SkillInfo[] = [
      { name: "global-skill", description: "", filePath: "/agent/skills/global/SKILL.md", baseDir: "/agent/skills/global", disableModelInvocation: false, sourceInfo: { scope: "user" } },
      { name: "project-skill", description: "", filePath: "/repo/.pi/skills/project/SKILL.md", baseDir: "/repo/.pi/skills/project", disableModelInvocation: false, sourceInfo: { scope: "project" } },
      { name: "explicit-skill", description: "", filePath: "/shared/custom.md", baseDir: "/shared", disableModelInvocation: false, sourceInfo: { source: "/shared/custom.md", scope: "project" } },
      { name: "package-skill", description: "", filePath: "/agent/npm/package/skills/pkg/SKILL.md", baseDir: "/agent/npm/package/skills/pkg", disableModelInvocation: false, sourceInfo: { source: "owner/package", scope: "user" } },
      { name: "extension-skill", description: "", filePath: "/tmp/extension/SKILL.md", baseDir: "/tmp/extension", disableModelInvocation: false, sourceInfo: { source: "extension:project-manager", scope: "temporary" } },
    ];
    const service = new SkillsConfigService(serviceDependencies({ loadSkills: () => Promise.resolve(sources) }));

    await expect(service.list("/repo")).resolves.toEqual({ skills: sources });
  });

  it("coalesces an identical in-flight catalog key", async () => {
    const gate = deferred<SkillInfo[]>();
    const loadSkills = vi.fn(() => gate.promise);
    const store = generationStore();
    const service = new SkillsConfigService(serviceDependencies({ agentDir: "/agent", generationStore: store, loadSkills }));

    const first = service.list("/repo");
    const second = service.list("/repo");
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledOnce(); });
    gate.resolve([]);
    await expect(Promise.all([first, second])).resolves.toEqual([{ skills: [] }, { skills: [] }]);
  });

  it("keeps one active reload and replaces the one pending key without saturation", async () => {
    const active = deferred<SkillInfo[]>();
    const latest = deferred<SkillInfo[]>();
    const loadSkills = vi.fn((cwd: string) => cwd === "/active" ? active.promise : latest.promise);
    const service = new SkillsConfigService(serviceDependencies({ agentDir: "/agent", loadSkills }));

    const activeRequest = service.list("/active");
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledTimes(1); });
    const displacedRequest = service.list("/displaced");
    const latestRequest = service.list("/latest");
    await expect(displacedRequest).rejects.toBeInstanceOf(SkillsCatalogSupersededError);
    expect(loadSkills).toHaveBeenCalledTimes(1);

    active.resolve([]);
    await activeRequest;
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledTimes(2); });
    expect(loadSkills.mock.calls[1]?.[0]).toBe("/latest");
    latest.resolve([]);
    await expect(latestRequest).resolves.toEqual({ skills: [] });
  });

  it("removes one aborted pending waiter without rejecting its coalesced peer", async () => {
    const active = deferred<SkillInfo[]>();
    const pending = deferred<SkillInfo[]>();
    const loadSkills = vi.fn((cwd: string) => cwd === "/active" ? active.promise : pending.promise);
    const service = new SkillsConfigService(serviceDependencies({ agentDir: "/agent", loadSkills }));
    const activeRequest = service.list("/active");
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledTimes(1); });
    const controller = new AbortController();
    const abortedWaiter = service.list("/pending", controller.signal);
    const remainingWaiter = service.list("/pending");
    controller.abort();

    await expect(abortedWaiter).rejects.toMatchObject({ name: "AbortError" });
    active.resolve([]);
    await activeRequest;
    await vi.waitFor(() => { expect(loadSkills).toHaveBeenCalledTimes(2); });
    pending.resolve([]);
    await expect(remainingWaiter).resolves.toEqual({ skills: [] });
  });

  it("rejects a completed loader result after the shared mutation generation advances", async () => {
    const loader = deferred<SkillInfo[]>();
    const store = generationStore();
    const service = new SkillsConfigService(serviceDependencies({ agentDir: "/agent", generationStore: store, loadSkills: () => loader.promise }));
    const read = service.list("/repo");
    await vi.waitFor(() => { expect(store.current).toHaveBeenCalledOnce(); });
    store.advance();
    loader.resolve([]);

    await expect(read).rejects.toMatchObject({ code: "SKILLS_CATALOG_SUPERSEDED", retryable: true });
  });

  it("advances the shared generation only after a successful skill install", async () => {
    const store = generationStore();
    const runNpx = vi.fn(() => Promise.resolve({ stdout: "Installation complete", stderr: "" }));
    const service = new SkillsConfigService(serviceDependencies({ generationStore: store, runNpx }));

    await expect(service.install({ cwd: "/repo", package: "owner/repository", scope: "project" })).resolves.toEqual({ success: true });
    expect(store.advanceDirectMutation).toHaveBeenCalledOnce();
    expect(runNpx).toHaveBeenCalledOnce();
  });

  it("advances after package update success and performs the result lookup at the new generation", async () => {
    const root = await temporaryDirectory();
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const filePath = join(cwd, ".pi", "skills", "testing", "SKILL.md");
    await mkdir(join(filePath, ".."), { recursive: true });
    await writeFile(filePath, "---\nname: testing\n---\nTest safely.\n", "utf8");
    await writeFile(join(cwd, "skills-lock.json"), JSON.stringify({
      skills: { testing: { source: "owner/repository", sourceType: "github", skillPath: "testing", computedHash: "old" } },
    }), "utf8");
    const loadedSkill: SkillInfo = {
      name: "testing", description: "Test safely.", filePath, baseDir: join(filePath, ".."),
      disableModelInvocation: false, sourceInfo: { scope: "project" },
    };
    const store = generationStore();
    const loadSkills = vi.fn(() => Promise.resolve([loadedSkill]));
    const runNpx = vi.fn(() => Promise.resolve({ stdout: "updated", stderr: "" }));
    const service = new SkillsConfigService(serviceDependencies({ agentDir, generationStore: store, loadSkills, runNpx }));

    await expect(service.update({ cwd, package: "owner/repository@testing", scope: "project" })).resolves.toMatchObject({ success: true });
    expect(store.advanceDirectMutation).toHaveBeenCalledOnce();
    expect(loadSkills).toHaveBeenCalledTimes(2);
    expect(store.current.mock.calls).toHaveLength(4);
  });

  it("does not advance when the direct install operation fails", async () => {
    const store = generationStore();
    const service = new SkillsConfigService(serviceDependencies({
      generationStore: store,
      runNpx: () => Promise.reject(new Error("install failed")),
    }));

    await expect(service.install({ cwd: "/repo", package: "owner/repository", scope: "project" })).rejects.toThrow("install failed");
    expect(store.advanceDirectMutation).not.toHaveBeenCalled();
  });

  it("advances the shared generation only after a successful toggle write", async () => {
    const root = await temporaryDirectory();
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const filePath = join(cwd, ".pi", "skills", "testing", "SKILL.md");
    await mkdir(join(filePath, ".."), { recursive: true });
    await writeFile(filePath, "---\nname: testing\n---\nTest safely.\n", "utf8");
    const loadedSkill: SkillInfo = {
      name: "testing", description: "Test safely.", filePath, baseDir: join(filePath, ".."),
      disableModelInvocation: false, sourceInfo: { scope: "project" },
    };
    const store = generationStore();
    const service = new SkillsConfigService(serviceDependencies({ agentDir, generationStore: store, loadSkills: () => Promise.resolve([loadedSkill]) }));

    await service.toggle({ cwd, filePath, disableModelInvocation: true });
    expect(store.advanceDirectMutation).toHaveBeenCalledOnce();
    expect(await readFile(filePath, "utf8")).toContain("disable-model-invocation: true");
  });
});
