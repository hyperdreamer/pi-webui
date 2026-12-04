import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DefaultPackageManager, SettingsManager, type PackageSource } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveAgentProfileProvider } from "./activeAgentProfileProvider.js";
import { ActiveProfilePiPackagePluginsConfigService, DefaultPiPackagePluginsConfigService, createActiveProfilePiPackagePluginsConfigService, type PiPackagePluginsConfigService } from "./piPackagePluginsConfigService.js";
import { createActiveProfilePiPackageService, type PiPackageMutationContext, type PiPackageMutationCoordinator } from "./piPackageService.js";
import { SkillCatalogInvalidationOutbox } from "./skills/skillCatalogInvalidationOutbox.js";

function coordination(events: string[] = []) {
  const coordinator: PiPackageMutationCoordinator = {
    async executeMutation({ prepare, mutate }) {
      const prepared = await prepare();
      events.push("persist");
      const result = await mutate(prepared);
      events.push("ack");
      return result;
    },
  };
  const executeMutation = vi.spyOn(coordinator, "executeMutation");
  const context: PiPackageMutationContext = { profileIdentity: availableProfile("a", "/agent").profile, coordinator };
  return { context, executeMutation };
}

const source = "npm:@acme/tools@1.2.3";
const temporaryDirectories: string[] = [];
const outboxes: SkillCatalogInvalidationOutbox[] = [];

afterEach(async () => {
  for (const outbox of outboxes.splice(0)) outbox.dispose();
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function resolvedResources() {
  return {
    extensions: [{
      path: "/packages/tools/extensions/index.ts",
      enabled: true,
      metadata: { source, scope: "user" as const, origin: "package" as const, baseDir: "/packages/tools" },
    }],
    skills: [{
      path: "/packages/tools/skills/review/SKILL.md",
      enabled: true,
      metadata: { source, scope: "user" as const, origin: "package" as const, baseDir: "/packages/tools" },
    }],
    prompts: [],
    themes: [],
  };
}

describe("DefaultPiPackagePluginsConfigService", () => {
  it.each([
    { scope: "global", source, expectedScope: "user" },
    { scope: "project", source, expectedScope: "project" },
    { scope: "global", source: undefined, expectedScope: "user" },
    { scope: "project", source: undefined, expectedScope: "project" },
  ] as const)("updates only $scope entries for source $source", async (row) => {
    const root = await temporaryDirectory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await mkdir(join(root, ".pi"));
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [source] }));
    await writeFile(join(root, ".pi", "settings.json"), JSON.stringify({ packages: [source] }));
    const workers: string[] = [];
    vi.spyOn(DefaultPackageManager.prototype, "update").mockImplementation(function (this: DefaultPackageManager) {
      const settings: unknown = Reflect.get(this, "settingsManager");
      if (!(settings instanceof SettingsManager)) throw new Error("Missing SDK settings manager");
      workers.push((settings.getGlobalSettings().packages?.length ?? 0) > 0 ? "user" : "project");
      return Promise.resolve();
    });
    const { context } = coordination();
    const service = new DefaultPiPackagePluginsConfigService(agentDir, undefined, context);
    await service.mutate({ cwd: root, action: "update", scope: row.scope, ...(row.source === undefined ? {} : { source: row.source }) });
    expect(workers).toEqual([row.expectedScope]);
  });

  it.each(["construction", "reload", "layer"] as const)("keeps plugin %s failures outside durable mutation evidence", async (phase) => {
    const root = await temporaryDirectory();
    const agentDir = join(root, "agent");
    const profileIdentity = availableProfile("a", agentDir).profile;
    const original = new Error(`${phase} failed`);
    const acknowledge = vi.fn(({ mutationId }: { mutationId: string }) => Promise.resolve({ acknowledged: true as const, mutationId, catalogGeneration: 1 }));
    const observeChecked = vi.fn((configurationScope: "global" | "project", cwd: string) => Promise.resolve({ configurationScope, cwd, configurationDigest: "a".repeat(64), observedAt: new Date().toISOString() }));
    const outbox = new SkillCatalogInvalidationOutbox({ filePath: join(root, "outbox.json"), checkedSettingsAdapter: { flushChecked: () => Promise.resolve(), observeChecked }, acknowledge });
    outboxes.push(outbox);
    const coordinator: PiPackageMutationCoordinator = {
      async executeMutation(input) {
        const prepared = await input.prepare();
        return await outbox.executeMutation({ identity: { ...input.identity, mutationId: "plugin-setup" }, mutate: () => input.mutate(prepared) });
      },
    };
    const update = vi.spyOn(DefaultPackageManager.prototype, "update").mockResolvedValue(undefined);
    if (phase === "construction") vi.spyOn(SettingsManager, "create").mockImplementationOnce(() => { throw original; });
    if (phase === "reload") vi.spyOn(SettingsManager.prototype, "reload").mockRejectedValueOnce(original);
    if (phase === "layer") vi.spyOn(SettingsManager.prototype, "getGlobalSettings").mockImplementationOnce(() => { throw original; });
    await expect(new DefaultPiPackagePluginsConfigService(agentDir, undefined, { profileIdentity, coordinator }).mutate({ cwd: root, action: "update", source })).rejects.toThrow(original.message);
    await outbox.drain(profileIdentity);
    expect(update).not.toHaveBeenCalled();
    expect(observeChecked).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(outbox.hasPending(profileIdentity)).toBe(false);
  });

  it("loads both service families' settings only after shared mutation admission", async () => {
    const root = await temporaryDirectory();
    const agentDir = join(root, "agent");
    const cwd = join(root, "workspace");
    const firstPackage = join(root, "first-package");
    const secondPackage = join(root, "second-package");
    await mkdir(firstPackage);
    await mkdir(secondPackage);
    await writeFile(join(firstPackage, "package.json"), "{}");
    await writeFile(join(secondPackage, "package.json"), "{}");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let tail: Promise<unknown> = gate;
    const coordinator: PiPackageMutationCoordinator = {
      async executeMutation({ prepare, mutate }) {
        const result = tail.then(async () => mutate(await prepare()));
        tail = result.catch(() => undefined);
        return await result;
      },
    };
    const execute = vi.spyOn(coordinator, "executeMutation");
    const provider = { getActiveAgentProfile: () => Promise.resolve(availableProfile("a", agentDir)) };
    const create = vi.spyOn(SettingsManager, "create");
    try {
      const first = createActiveProfilePiPackageService(provider, coordinator).install(cwd, firstPackage);
      await vi.waitFor(() => { expect(execute).toHaveBeenCalledOnce(); });
      const second = createActiveProfilePiPackagePluginsConfigService(provider, coordinator).mutate({ cwd, source: secondPackage, action: "install" });
      await Promise.resolve();
      await Promise.resolve();
      expect(create).not.toHaveBeenCalled();
      release();
      await Promise.all([first, second]);
      const saved = SettingsManager.create(cwd, agentDir).getGlobalSettings().packages;
      expect(saved).toEqual([relative(agentDir, firstPackage), relative(agentDir, secondPackage)]);
    } finally { release(); create.mockRestore(); }
  });

  it.each(["install", "remove", "update", "enable", "disable"] as const)("coordinates %s for both settings scopes before shaping", async (action) => {
    for (const scope of ["global", "project"] as const) {
      const events: string[] = [];
      const path = join(await temporaryDirectory(), "outbox.json");
      const outbox = new SkillCatalogInvalidationOutbox({
        filePath: path,
        checkedSettingsAdapter: {
          flushChecked: () => Promise.resolve(),
          observeChecked: (configurationScope, cwd) => Promise.resolve({ configurationScope, cwd, configurationDigest: "a".repeat(64), observedAt: new Date().toISOString() }),
        },
        acknowledge: ({ mutationId }) => {
          events.push("ack");
          return Promise.resolve({ acknowledged: true, mutationId, catalogGeneration: 1 });
        },
      });
      outboxes.push(outbox);
      const coordinator: PiPackageMutationCoordinator = {
        executeMutation: async ({ identity, prepare, mutate }) => {
          const prepared = await prepare();
          return await outbox.executeMutation({
            identity: { ...identity, mutationId: "plugin-mapping" },
            mutate: async () => {
              const persisted: unknown = JSON.parse(await readFile(path, "utf8"));
              expect(persisted).toMatchObject({ records: [{ identity: { ...identity, mutationId: "plugin-mapping" }, state: { kind: "PREPARED", invocationState: "INVOKING" } }] });
              events.push("persist");
              return await mutate(prepared);
            },
          });
        },
      };
      const executeMutation = vi.spyOn(coordinator, "executeMutation");
      const context = { profileIdentity: availableProfile("a", "/agent").profile, coordinator };
      let globalPackages: PackageSource[] = [source];
      let projectPackages: PackageSource[] = [source];
      const packageManager = {
        resolve: vi.fn(() => { events.push("shape"); return Promise.resolve({ extensions: [], skills: [], prompts: [], themes: [] }); }),
        listConfiguredPackages: vi.fn(() => []),
        installAndPersist: vi.fn(() => { events.push("manager"); return Promise.resolve(); }),
        removeAndPersist: vi.fn(() => { events.push("manager"); return Promise.resolve(true); }),
        update: vi.fn(() => { events.push("manager"); return Promise.resolve(); }),
      };
      const settingsManager = {
        getGlobalSettings: () => ({ packages: globalPackages }),
        getProjectSettings: () => ({ packages: projectPackages }),
        setPackages: (packages: PackageSource[]) => { events.push("manager"); globalPackages = packages; },
        setProjectPackages: (packages: PackageSource[]) => { events.push("manager"); projectPackages = packages; },
        flush: vi.fn(() => { events.push("flush"); return Promise.resolve(); }),
        drainErrors: vi.fn(() => { events.push("drain"); return []; }),
        reload: vi.fn().mockResolvedValue(undefined),
      };
      const createRuntime = vi.fn(() => ({ packageManager, settingsManager }));
      const service = new DefaultPiPackagePluginsConfigService("/agent", createRuntime, context);
      await service.mutate({ action, cwd: "/workspace/../workspace", source, scope });
      expect(executeMutation).toHaveBeenCalledOnce();
      expect(executeMutation.mock.calls[0]?.[0].identity).toEqual({
        profileIdentity: context.profileIdentity, cwd: "/workspace", operation: `pi-package-${action}`,
        packageIdentity: { kind: "pi-package", id: source, scope }, configurationScope: scope,
      });
      expect(createRuntime).toHaveBeenCalledWith("/workspace", "/agent");
      expect(events).toEqual(["persist", "manager", "flush", "drain", "ack", "shape"]);
    }
  });

  it.each([true, false])("preserves plugin manager failure when acknowledged=%s", async (acknowledged) => {
    const path = join(await temporaryDirectory(), "outbox.json");
    const outbox = new SkillCatalogInvalidationOutbox({
      filePath: path,
      checkedSettingsAdapter: {
        flushChecked: () => Promise.resolve(),
        observeChecked: (configurationScope, cwd) => Promise.resolve({ configurationScope, cwd, configurationDigest: "a".repeat(64), observedAt: new Date().toISOString() }),
      },
      acknowledge: ({ mutationId }) => Promise.resolve(acknowledged
        ? { acknowledged: true, mutationId, catalogGeneration: 1 }
        : { acknowledged: false, mutationId, pending: true, retryable: true, code: "SKILLS_CATALOG_MUTATION_PENDING" }),
    });
    outboxes.push(outbox);
    const coordinator: PiPackageMutationCoordinator = { executeMutation: async ({ identity, prepare, mutate }) => {
      const prepared = await prepare();
      return await outbox.executeMutation({ identity: { ...identity, mutationId: "plugin-failure" }, mutate: () => mutate(prepared) });
    } };
    const original = new Error("original manager error");
    const installAndPersist = vi.fn().mockRejectedValue(original);
    const resolve = vi.fn();
    const runtime = {
      packageManager: { installAndPersist, resolve, listConfiguredPackages: vi.fn(() => []), removeAndPersist: vi.fn(), update: vi.fn() },
      settingsManager: {
        getGlobalSettings: () => ({}), getProjectSettings: () => ({}), setPackages: vi.fn(), setProjectPackages: vi.fn(),
        flush: () => Promise.resolve(), reload: () => Promise.resolve(), drainErrors: () => [],
      },
    };
    const service = new DefaultPiPackagePluginsConfigService("/agent", () => runtime, { profileIdentity: availableProfile("a", "/agent").profile, coordinator });
    const result = service.mutate({ cwd: "/workspace", action: "install", source });
    if (acknowledged) await expect(result).rejects.toBe(original);
    else {
      await expect(result).rejects.toMatchObject({ code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "plugin-failure", retryable: true });
      const persisted: unknown = JSON.parse(await readFile(path, "utf8"));
      expect(persisted).toMatchObject({ records: [{ state: "UNKNOWN_COMMITTED" }] });
    }
    expect(installAndPersist).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("rejects buffered plugin settings errors before acknowledgement and response shaping", async () => {
    const events: string[] = [];
    const { context } = coordination(events);
    const resolve = vi.fn();
    const runtime = {
      packageManager: { resolve, listConfiguredPackages: vi.fn(() => []), installAndPersist: vi.fn().mockResolvedValue(undefined), removeAndPersist: vi.fn(), update: vi.fn() },
      settingsManager: {
        getGlobalSettings: () => ({}), getProjectSettings: () => ({}), setPackages: vi.fn(), setProjectPackages: vi.fn(),
        flush: () => Promise.resolve(), reload: () => Promise.resolve(),
        drainErrors: () => [{ scope: "global", error: new Error("disk failed") }],
      },
    };
    await expect(new DefaultPiPackagePluginsConfigService("/agent", () => runtime, context).mutate({ cwd: "/workspace", action: "install", source })).rejects.toThrow("disk failed");
    expect(events).toEqual(["persist"]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("captures update-all identity and shapes only after acknowledgement", async () => {
    const { context, executeMutation } = coordination();
    const runtime = {
      packageManager: { resolve: vi.fn().mockResolvedValue({ extensions: [], skills: [], prompts: [], themes: [] }), listConfiguredPackages: vi.fn(() => []), installAndPersist: vi.fn(), removeAndPersist: vi.fn(), update: vi.fn().mockResolvedValue(undefined) },
      settingsManager: {
        getGlobalSettings: () => ({}), getProjectSettings: () => ({}),
        setPackages: vi.fn(), setProjectPackages: vi.fn(),
        flush: vi.fn().mockResolvedValue(undefined), reload: () => Promise.resolve(), drainErrors: () => [],
      },
    };
    await new DefaultPiPackagePluginsConfigService("/agent", () => runtime, context).mutate({ cwd: "/workspace", action: "update" });
    expect(executeMutation.mock.calls[0]?.[0].identity.packageIdentity).toEqual({ kind: "pi-package", id: "*", scope: "global" });
  });

  it("fails closed with no coordinator before calling a package manager", async () => {
    const serviceForAgentDir = vi.fn();
    const service = new ActiveProfilePiPackagePluginsConfigService({ getActiveAgentProfile: () => Promise.resolve(availableProfile("a", "/agent")) }, serviceForAgentDir);
    for (const action of ["install", "remove", "update", "enable", "disable"] as const) {
      await expect(service.mutate({ cwd: "/workspace", action, source })).rejects.toMatchObject({ code: "SKILLS_PACKAGE_MUTATION_UNCOORDINATED", retryable: false, statusCode: 503 });
    }
    expect(serviceForAgentDir).not.toHaveBeenCalled();
    await expect(createActiveProfilePiPackagePluginsConfigService({ getActiveAgentProfile: () => Promise.resolve(availableProfile("a", "/agent")) }).mutate({ cwd: "/workspace", action: "install", source })).rejects.toMatchObject({ code: "SKILLS_PACKAGE_MUTATION_UNCOORDINATED" });
  });

  it("does not repeat package persistence after an acknowledged response-shaping error", async () => {
    const events: string[] = [];
    const { context } = coordination(events);
    const installAndPersist = vi.fn().mockResolvedValue(undefined);
    const runtime = {
      packageManager: { resolve: vi.fn(), listConfiguredPackages: vi.fn(), installAndPersist, removeAndPersist: vi.fn(), update: vi.fn() },
      settingsManager: {
        getGlobalSettings: () => { throw new Error("shape failed"); }, getProjectSettings: () => ({}),
        setPackages: vi.fn(), setProjectPackages: vi.fn(),
        flush: vi.fn().mockResolvedValue(undefined), reload: () => Promise.resolve(), drainErrors: () => [],
      },
    };
    await expect(new DefaultPiPackagePluginsConfigService("/agent", () => runtime, context).mutate({ cwd: "/workspace", action: "install", source })).rejects.toThrow("shape failed");
    expect(events).toEqual(["persist", "ack"]);
    expect(installAndPersist).toHaveBeenCalledOnce();
  });
  it("reports configured package resources, diagnostics, and disabled state for a workspace", async () => {
    let globalPackages: PackageSource[] = [source];
    let projectPackages: PackageSource[] = [];
    const flush = vi.fn().mockResolvedValue(undefined);
    const packageManager = {
      resolve: vi.fn().mockResolvedValue(resolvedResources()),
      listConfiguredPackages: vi.fn(() => [{ source, scope: "user" as const, filtered: false, installedPath: "/packages/tools" }]),
      installAndPersist: vi.fn().mockResolvedValue(undefined),
      removeAndPersist: vi.fn().mockResolvedValue(true),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const settingsManager = {
      getGlobalSettings: () => ({ packages: globalPackages }),
      getProjectSettings: () => ({ packages: projectPackages }),
      setPackages: (packages: PackageSource[]) => { globalPackages = packages; },
      setProjectPackages: (packages: PackageSource[]) => { projectPackages = packages; },
      flush,
      reload: () => Promise.resolve(),
      drainErrors: () => [],
    };
    const service = new DefaultPiPackagePluginsConfigService("/agent", () => ({ packageManager, settingsManager }), coordination().context);

    await expect(service.list("/repo")).resolves.toMatchObject({
      packages: [{
        source,
        scope: "global",
        status: "loaded",
        counts: { extensions: 1, skills: 1, prompts: 0, themes: 0 },
        resources: [
          { kind: "extension", name: "extensions", relativePath: "extensions/index.ts" },
          { kind: "skill", name: "review", relativePath: "skills/review/SKILL.md" },
        ],
      }],
      totals: { extensions: 1, skills: 1, prompts: 0, themes: 0 },
      diagnostics: [],
    });

    const disabled = await service.mutate({ action: "disable", source, scope: "global", cwd: "/repo" });

    expect(globalPackages).toEqual([{ source, extensions: [], skills: [], prompts: [], themes: [] }]);
    expect(flush).toHaveBeenCalledOnce();
    expect(disabled.packages[0]).toMatchObject({ disabled: true, status: "disabled" });

    await service.mutate({ action: "enable", source, scope: "global", cwd: "/repo" });
    expect(globalPackages).toEqual([source]);

    await service.mutate({ action: "install", source: "npm:@acme/new-tools", scope: "project", cwd: "/repo" });
    await service.mutate({ action: "remove", source: "npm:@acme/new-tools", scope: "project", cwd: "/repo" });
    await service.mutate({ action: "update", source, cwd: "/repo" });
    expect(packageManager.installAndPersist).toHaveBeenCalledWith("npm:@acme/new-tools", { local: true });
    expect(packageManager.removeAndPersist).toHaveBeenCalledWith("npm:@acme/new-tools", { local: true });
    expect(packageManager.update).toHaveBeenCalledWith(source, "global");
  });

  it("uses Pi's actual package manager to resolve conventional package resources", async () => {
    const root = await temporaryDirectory();
    const cwd = join(root, "workspace");
    const agentDir = join(root, "agent");
    const packagePath = join(root, "package");
    await mkdir(join(packagePath, "extensions"), { recursive: true });
    await mkdir(join(packagePath, "skills", "review"), { recursive: true });
    await writeFile(join(packagePath, "package.json"), JSON.stringify({ name: "@acme/local-tools", version: "1.2.3" }), "utf8");
    await writeFile(join(packagePath, "extensions", "index.ts"), "export default function () {}\n", "utf8");
    await writeFile(join(packagePath, "skills", "review", "SKILL.md"), "---\nname: review\n---\nReview changes.\n", "utf8");

    const service = new DefaultPiPackagePluginsConfigService(agentDir, undefined, coordination().context);
    const response = await service.mutate({ action: "install", source: packagePath, scope: "global", cwd });

    expect(response.packages).toMatchObject([{
      source: relative(agentDir, packagePath),
      scope: "global",
      packageName: "@acme/local-tools",
      version: "1.2.3",
      status: "loaded",
      counts: { extensions: 1, skills: 1 },
    }]);
    expect(response.packages[0]?.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "extension", name: "extensions" }),
      expect.objectContaining({ kind: "skill", name: "review" }),
    ]));
  });

  it("records missing configured packages without attempting an implicit install", async () => {
    const packageManager = {
      resolve: vi.fn(async (onMissing: ((missing: string) => Promise<"skip">) | undefined) => {
        await onMissing?.("npm:@acme/missing");
        return { extensions: [], skills: [], prompts: [], themes: [] };
      }),
      listConfiguredPackages: vi.fn(() => [{ source: "npm:@acme/missing", scope: "user" as const, filtered: false }]),
      installAndPersist: vi.fn(),
      removeAndPersist: vi.fn(),
      update: vi.fn(),
    };
    const globalPackages: PackageSource[] = ["npm:@acme/missing"];
    const projectPackages: PackageSource[] = [];
    const settingsManager = {
      getGlobalSettings: () => ({ packages: globalPackages }),
      getProjectSettings: () => ({ packages: projectPackages }),
      setPackages: () => undefined,
      setProjectPackages: () => undefined,
      flush: () => Promise.resolve(),
      reload: () => Promise.resolve(),
      drainErrors: () => [],
    };
    const service = new DefaultPiPackagePluginsConfigService("/agent", () => ({ packageManager, settingsManager }));

    const response = await service.list("/repo");

    expect(response.packages).toMatchObject([{ source: "npm:@acme/missing", status: "missing" }]);
    expect(response.diagnostics).toContainEqual({
      type: "warning",
      source: "npm:@acme/missing",
      message: "Package is configured but not installed yet.",
    });
    expect(packageManager.installAndPersist).not.toHaveBeenCalled();
  });

  it("uses the profile active when each package Plugins operation starts", async () => {
    const first = fakePluginsConfigService();
    const second = fakePluginsConfigService();
    const activeAgentProfile: ActiveAgentProfileProvider = {
      getActiveAgentProfile: vi.fn()
        .mockResolvedValueOnce(availableProfile("a", "/state/first"))
        .mockResolvedValueOnce(availableProfile("b", "/state/second")),
    };
    const serviceForAgentDir = vi.fn((agentDir: string): PiPackagePluginsConfigService => agentDir === "/state/first" ? first.service : second.service);
    const service = new ActiveProfilePiPackagePluginsConfigService(activeAgentProfile, serviceForAgentDir, coordination().context.coordinator);

    await service.list("/repo");
    await service.mutate({ action: "disable", source, scope: "global", cwd: "/repo" });

    expect(serviceForAgentDir).toHaveBeenNthCalledWith(1, "/state/first", expect.objectContaining({ profileIdentity: availableProfile("a", "/state/first").profile }));
    expect(serviceForAgentDir).toHaveBeenNthCalledWith(2, "/state/second", expect.objectContaining({ profileIdentity: availableProfile("b", "/state/second").profile }));
    expect(first.list).toHaveBeenCalledWith("/repo");
    expect(second.mutate).toHaveBeenCalledWith({ action: "disable", source, scope: "global", cwd: "/repo" });
  });
});

function fakePluginsConfigService() {
  const response = { packages: [], totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 }, diagnostics: [] };
  const list = vi.fn<PiPackagePluginsConfigService["list"]>(() => Promise.resolve(response));
  const mutate = vi.fn<PiPackagePluginsConfigService["mutate"]>(() => Promise.resolve(response));
  return { service: { list, mutate } satisfies PiPackagePluginsConfigService, list, mutate };
}

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-webui-package-plugins-"));
  temporaryDirectories.push(directory);
  return directory;
}

function availableProfile(revisionCharacter: string, dir: string) {
  return {
    status: "available" as const,
    profile: {
      schemaVersion: 1 as const,
      revision: `sha256:${revisionCharacter.repeat(64)}`,
      command: `${revisionCharacter}-agent`,
      dir,
      sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
    },
  };
}
