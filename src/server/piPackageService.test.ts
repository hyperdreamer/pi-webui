import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveAgentProfileDescriptor } from "../shared/apiTypes.js";
import {
  ActiveProfilePiPackageService, DefaultPiPackageService, createActiveProfilePiPackageService,
  createDefaultPiPackageService, type PiPackageManagerPort, type PiPackageMutationCoordinator,
  type PiPackageMutationContext,
} from "./piPackageService.js";
import { CheckedSettingsAdapter } from "./skills/checkedSettingsAdapter.js";
import { SkillCatalogInvalidationOutbox } from "./skills/skillCatalogInvalidationOutbox.js";

const profile: ActiveAgentProfileDescriptor = {
  schemaVersion: 1, revision: `sha256:${"a".repeat(64)}`, command: "pi", dir: "/agent",
  sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
};
const directories: string[] = [];
const outboxes: SkillCatalogInvalidationOutbox[] = [];
afterEach(async () => {
  for (const outbox of outboxes.splice(0)) outbox.dispose();
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function manager() {
  return {
    listConfiguredPackages: vi.fn<PiPackageManagerPort["listConfiguredPackages"]>(() => []),
    installAndPersist: vi.fn<PiPackageManagerPort["installAndPersist"]>().mockResolvedValue(undefined),
    removeAndPersist: vi.fn<PiPackageManagerPort["removeAndPersist"]>().mockResolvedValue(true),
    update: vi.fn<PiPackageManagerPort["update"]>().mockResolvedValue(undefined),
    flushChecked: vi.fn().mockResolvedValue(undefined),
  };
}
function coordination(events: string[] = []) {
  const coordinator: PiPackageMutationCoordinator = {
    async executeMutation({ prepare, mutate }) {
      const prepared = await prepare();
      events.push("persist");
      const value = await mutate(prepared);
      events.push("ack");
      return value;
    },
  };
  const executeMutation = vi.spyOn(coordinator, "executeMutation");
  const context: PiPackageMutationContext = { profileIdentity: profile, coordinator };
  return { context, executeMutation };
}
async function durableCoordination(events: string[]) {
  const path = join(await directory(), "outbox.json");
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
  let nextId = 0;
  const coordinator: PiPackageMutationCoordinator = {
    executeMutation: async ({ identity, prepare, mutate }) => {
      const prepared = await prepare();
      nextId += 1;
      const mutationId = `mapping-${String(nextId)}`;
      return outbox.executeMutation({
        identity: { ...identity, mutationId },
        mutate: async () => {
          const persisted: unknown = JSON.parse(await readFile(path, "utf8"));
          expect(persisted).toMatchObject({ records: [{ identity: { ...identity, mutationId }, state: { kind: "PREPARED", invocationState: "INVOKING" } }] });
          events.push("persist");
          return await mutate(prepared);
        },
      });
    },
  };
  return { context: { profileIdentity: profile, coordinator }, executeMutation: vi.spyOn(coordinator, "executeMutation") };
}

async function directory() {
  const root = await mkdtemp(join(tmpdir(), "pi-package-service-"));
  directories.push(root);
  return root;
}

describe("Pi package mutation coordination", () => {
  it("preserves configured package metadata when listing", async () => {
    const fake = manager();
    fake.listConfiguredPackages.mockReturnValue([
      { source: "npm:tools", scope: "user", filtered: false, installedPath: "/agent/npm/node_modules/tools" },
      { source: "./local-tools", scope: "project", filtered: true },
    ]);
    await expect(new DefaultPiPackageService(fake).list("/workspace")).resolves.toEqual({ packages: [
      { source: "npm:tools", scope: "user", filtered: false, installedPath: "/agent/npm/node_modules/tools" },
      { source: "./local-tools", scope: "project", filtered: true },
    ] });
  });

  it.each(["unavailable", "invalid"] as const)("fails closed on an %s active profile", async (status) => {
    const createRuntime = vi.fn();
    const service = new ActiveProfilePiPackageService({ getActiveAgentProfile: () => Promise.resolve({ status, error: "profile failed" }) }, createRuntime, coordination().context.coordinator);
    await expect(service.list("/workspace")).rejects.toMatchObject({ profileStatus: status });
    await expect(service.install("/workspace", "npm:tools")).rejects.toMatchObject({ profileStatus: status });
    expect(createRuntime).not.toHaveBeenCalled();
  });

  it.each([
    { action: "install", source: "npm:tools", scope: "user", operation: "pi-package-install", configurationScope: "global" },
    { action: "remove", source: "npm:tools", scope: "user", operation: "pi-package-remove", configurationScope: "global" },
    { action: "remove", source: "npm:tools", scope: "project", operation: "pi-package-remove", configurationScope: "project" },
    { action: "update", source: "npm:tools", scope: "user", operation: "pi-package-update", configurationScope: "global" },
    { action: "update", source: undefined, scope: "user", operation: "pi-package-update", configurationScope: "global" },
  ] as const)("coordinates $action $scope $source once before shaping", async (row) => {
    const events: string[] = [];
    const fake = manager();
    const { context, executeMutation } = await durableCoordination(events);
    fake.installAndPersist.mockImplementation(() => { events.push("manager"); return Promise.resolve(); });
    fake.removeAndPersist.mockImplementation(() => { events.push("manager"); return Promise.resolve(true); });
    fake.update.mockImplementation(() => { events.push("manager"); return Promise.resolve(); });
    fake.flushChecked.mockImplementation(() => { events.push("flush"); return Promise.resolve(); });
    fake.listConfiguredPackages.mockImplementation(() => { events.push("shape"); return []; });
    const service = new DefaultPiPackageService(fake, context);
    if (row.action === "install") await service.install("/workspace/../workspace", row.source);
    else if (row.action === "remove") await service.remove("/workspace", row.source, row.scope);
    else await service.update("/workspace", row.source);
    expect(executeMutation).toHaveBeenCalledOnce();
    expect(executeMutation.mock.calls[0]?.[0].identity).toEqual({
      profileIdentity: profile, cwd: "/workspace", operation: row.operation,
      packageIdentity: { kind: "pi-package", id: row.source ?? "*", scope: row.scope },
      configurationScope: row.configurationScope,
    });
    expect(events).toEqual(["persist", "manager", "flush", "ack", "shape"]);
    const callCount = fake.installAndPersist.mock.calls.length + fake.removeAndPersist.mock.calls.length + fake.update.mock.calls.length;
    expect(callCount).toBe(1);
    if (row.action === "install") expect(fake.installAndPersist).toHaveBeenCalledWith(row.source);
    if (row.action === "update") expect(fake.update).toHaveBeenCalledWith(row.source);
    if (row.action === "remove") {
      if (row.scope === "project") expect(fake.removeAndPersist).toHaveBeenCalledWith(row.source, { local: true });
      else expect(fake.removeAndPersist).toHaveBeenCalledWith(row.source);
    }
  });

  it("fails closed without coordination before constructing a mutation runtime", async () => {
    const create = vi.spyOn(SettingsManager, "create");
    const service = createActiveProfilePiPackageService({ getActiveAgentProfile: () => Promise.resolve({ status: "available", profile }) });
    for (const operation of [() => service.install("/workspace", "npm:tools"), () => service.remove("/workspace", "npm:tools"), () => service.update("/workspace")]) {
      await expect(operation()).rejects.toMatchObject({ code: "SKILLS_PACKAGE_MUTATION_UNCOORDINATED", retryable: false, statusCode: 503 });
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("captures each workspace and complete profile before a queued mutation runs", async () => {
    const gate = deferred();
    const firstManager = manager();
    firstManager.installAndPersist.mockImplementation(async () => { await gate.promise; });
    firstManager.listConfiguredPackages.mockReturnValue([{ source: "first", scope: "user", filtered: false }]);
    const secondManager = manager();
    secondManager.listConfiguredPackages.mockReturnValue([{ source: "second", scope: "user", filtered: false }]);
    const secondProfile = { ...profile, dir: "/other-agent", revision: `sha256:${"b".repeat(64)}` };
    const provider = { getActiveAgentProfile: vi.fn().mockResolvedValueOnce({ status: "available", profile }).mockResolvedValueOnce({ status: "available", profile: secondProfile }) };
    const { context, executeMutation } = await durableCoordination([]);
    const factory = vi.fn((agentDir: string, cwd: string, captured: PiPackageMutationContext) => new DefaultPiPackageService(cwd === "/first" ? firstManager : secondManager, captured));
    const service = new ActiveProfilePiPackageService(provider, factory, context.coordinator);
    const first = service.install("/first", "npm:first");
    const second = service.install("/second", "npm:second");
    await vi.waitFor(() => { expect(firstManager.installAndPersist).toHaveBeenCalledOnce(); });
    expect(executeMutation).toHaveBeenCalledTimes(2);
    expect(secondManager.installAndPersist).not.toHaveBeenCalled();
    gate.resolve();
    expect((await first).packages[0]?.source).toBe("first");
    expect((await second).packages[0]?.source).toBe("second");
    expect(factory).toHaveBeenCalledWith("/agent", "/first", expect.objectContaining({ profileIdentity: profile }));
    expect(factory).toHaveBeenCalledWith("/other-agent", "/second", expect.objectContaining({ profileIdentity: secondProfile }));
  });

  it("keeps list workspace-aware and available without a mutation coordinator", async () => {
    const root = await directory();
    const create = vi.spyOn(SettingsManager, "create");
    const runtimeProfile = { ...profile, dir: join(root, "agent") };
    const service = createActiveProfilePiPackageService({ getActiveAgentProfile: () => Promise.resolve({ status: "available", profile: runtimeProfile }) });
    await expect(service.list(join(root, "workspace", "..", "workspace"))).resolves.toEqual({ packages: [] });
    expect(create).toHaveBeenCalledWith(join(root, "workspace"), runtimeProfile.dir);
    await expect(service.list("relative")).rejects.toThrow("cwd must be an absolute path");
  });

  it("does not repeat a mutation when response shaping throws after acknowledgement", async () => {
    const fake = manager();
    const { context } = coordination();
    fake.listConfiguredPackages.mockImplementation(() => { throw new Error("shape failed"); });
    await expect(new DefaultPiPackageService(fake, context).install("/workspace", "npm:tools")).rejects.toThrow("shape failed");
    expect(fake.installAndPersist).toHaveBeenCalledOnce();
  });

  it.each([true, false])("persists a manager rejection and preserves original error when acknowledged=%s", async (acknowledged) => {
    const root = await directory();
    const runtimeProfile = { ...profile, dir: join(root, "agent") };
    const outboxPath = join(root, "outbox.json");
    const outbox = new SkillCatalogInvalidationOutbox({
      filePath: outboxPath,
      checkedSettingsAdapter: {
        flushChecked: () => Promise.resolve(),
        observeChecked: (configurationScope, cwd) => Promise.resolve({ configurationScope, cwd, configurationDigest: "a".repeat(64), observedAt: new Date().toISOString() }),
      },
      acknowledge: (request) => Promise.resolve(acknowledged
        ? { acknowledged: true, mutationId: request.mutationId, catalogGeneration: 1 }
        : { acknowledged: false, mutationId: request.mutationId, pending: true, retryable: true, code: "SKILLS_CATALOG_MUTATION_PENDING" }),
    });
    const fake = manager();
    const original = new Error("original manager error");
    fake.update.mockImplementation(async () => {
      const stored: unknown = JSON.parse(await readFile(outboxPath, "utf8"));
      expect(stored).toMatchObject({ records: [{ state: { kind: "PREPARED", invocationState: "INVOKING" }, identity: { cwd: "/workspace" } }] });
      throw original;
    });
    const coordinator: PiPackageMutationCoordinator = { executeMutation: async ({ identity, prepare, mutate }) => {
      const prepared = await prepare();
      return await outbox.executeMutation({ identity: { ...identity, mutationId: "mutation-1" }, mutate: () => mutate(prepared) });
    } };
    try {
      const result = new DefaultPiPackageService(fake, { profileIdentity: runtimeProfile, coordinator }).update("/workspace", "owner/pkg");
      if (acknowledged) await expect(result).rejects.toBe(original);
      else {
        await expect(result).rejects.toMatchObject({ code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "mutation-1", retryable: true });
        const stored: unknown = JSON.parse(await readFile(outboxPath, "utf8"));
        expect(stored).toMatchObject({ records: [{ state: "UNKNOWN_COMMITTED" }] });
      }
      expect(fake.update).toHaveBeenCalledOnce();
    } finally { outbox[Symbol.dispose](); }
  });
});

describe("checked package runtime and quiescent updates", () => {
  it.each(["construction", "initialization", "reload", "global-layer", "project-layer", "view-construction"] as const)("keeps transient %s failures outside durable mutation evidence", async (phase) => {
    const root = await directory();
    const agentDir = join(root, "agent");
    const runtimeProfile = { ...profile, dir: agentDir };
    const original = new Error(`${phase} failed`);
    const path = join(root, "outbox.json");
    const observeChecked = vi.fn((configurationScope: "global" | "project", cwd: string) => Promise.resolve({ configurationScope, cwd, configurationDigest: "a".repeat(64), observedAt: new Date().toISOString() }));
    const acknowledge = vi.fn(({ mutationId }: { mutationId: string }) => Promise.resolve({ acknowledged: true as const, mutationId, catalogGeneration: 1 }));
    const outbox = new SkillCatalogInvalidationOutbox({ filePath: path, checkedSettingsAdapter: { flushChecked: () => Promise.resolve(), observeChecked }, acknowledge });
    outboxes.push(outbox);
    const coordinator: PiPackageMutationCoordinator = {
      async executeMutation(input) {
        const prepared = await input.prepare();
        return await outbox.executeMutation({ identity: { ...input.identity, mutationId: "setup-failure" }, mutate: () => input.mutate(prepared) });
      },
    };
    const install = vi.spyOn(DefaultPackageManager.prototype, "installAndPersist").mockResolvedValue(undefined);
    const update = vi.spyOn(DefaultPackageManager.prototype, "update").mockResolvedValue(undefined);
    if (phase === "construction") vi.spyOn(SettingsManager, "create").mockImplementationOnce(() => { throw original; });
    if (phase === "initialization") vi.spyOn(SettingsManager.prototype, "drainErrors").mockReturnValueOnce([{ scope: "global", error: original }]);
    if (phase === "reload") vi.spyOn(SettingsManager.prototype, "reload").mockRejectedValueOnce(original);
    if (phase === "global-layer") vi.spyOn(SettingsManager.prototype, "getGlobalSettings").mockImplementationOnce(() => { throw original; });
    if (phase === "project-layer") vi.spyOn(SettingsManager.prototype, "getProjectSettings").mockImplementationOnce(() => { throw original; });
    if (phase === "view-construction") {
      await mkdir(agentDir);
      await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:tools"] }));
      vi.spyOn(SettingsManager, "fromStorage").mockImplementationOnce(() => { throw original; });
    }
    const service = createDefaultPiPackageService(root, agentDir, { profileIdentity: runtimeProfile, coordinator });
    const pending = phase === "construction" || phase === "initialization" ? service.install(root, "npm:tools") : service.update(root);
    await expect(pending).rejects.toThrow(original.message);
    await outbox.drain(runtimeProfile);
    expect(install).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(observeChecked).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(outbox.hasPending(runtimeProfile)).toBe(false);
    const stored: unknown = await readFile(path, "utf8").then((text): unknown => JSON.parse(text)).catch((error: unknown) => {
      if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return { records: [] };
      throw error;
    });
    expect(stored).toMatchObject({ records: [] });
  });

  it("drains buffered persistence errors after a resolved flush", async () => {
    const root = await directory();
    const { context } = coordination();
    vi.spyOn(DefaultPackageManager.prototype, "installAndPersist").mockResolvedValue(undefined);
    const drain = vi.spyOn(SettingsManager.prototype, "drainErrors").mockReturnValue([]);
    const flush = vi.spyOn(SettingsManager.prototype, "flush").mockImplementation(() => {
      drain.mockReturnValue([{ scope: "global", error: new Error("disk failed") }]);
      return Promise.resolve();
    });
    const service = createDefaultPiPackageService(root, join(root, "agent"), context);
    await expect(service.install(root, "npm:tools")).rejects.toThrow("disk failed");
    expect(flush).toHaveBeenCalledOnce();
    expect(drain.mock.invocationCallOrder.at(-1)).toBeGreaterThan(flush.mock.invocationCallOrder[0] ?? 0);
  });

  it.each(["npm:first", "git:example.org/first"])("keeps one %s worker fenced until settled and skips later entries after rejection", async (firstSource) => {
    const root = await directory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await mkdir(join(root, ".pi"));
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [firstSource, "npm:later"] }));
    await writeFile(join(root, ".pi", "settings.json"), JSON.stringify({ packages: [firstSource] }));
    const worker = deferred();
    const original = new Error("original manager error");
    const views: { global: unknown; project: unknown; cwd: unknown; agentDir: unknown }[] = [];
    const npmWorker = vi.fn(() => worker.promise);
    const gitWorker = vi.fn(() => worker.promise);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Invoke the preserved SDK method with each worker's receiver below.
    const sdkUpdate = DefaultPackageManager.prototype.update;
    const update = vi.spyOn(DefaultPackageManager.prototype, "update").mockImplementation(async function (this: DefaultPackageManager, source) {
      const settings: unknown = Reflect.get(this, "settingsManager");
      if (!(settings instanceof SettingsManager)) throw new Error("Missing SDK settings manager");
      views.push({ global: settings.getGlobalSettings(), project: settings.getProjectSettings(), cwd: Reflect.get(this, "cwd"), agentDir: Reflect.get(this, "agentDir") });
      Reflect.set(this, "shouldUpdateNpmSource", () => Promise.resolve({ shouldUpdate: true, installedVersion: "1.0.0", targetVersion: "2.0.0" }));
      Reflect.set(this, "updateNpmBatch", npmWorker);
      Reflect.set(this, "getGitHead", () => Promise.resolve("abcdef"));
      Reflect.set(this, "updateGit", gitWorker);
      await sdkUpdate.call(this, source);
    });
    const runtimeProfile = { ...profile, dir: agentDir };
    const outboxPath = join(root, "outbox.json");
    const acknowledge = vi.fn((request: { mutationId: string }) => Promise.resolve({ acknowledged: true as const, mutationId: request.mutationId, catalogGeneration: 1 }));
    const outbox = new SkillCatalogInvalidationOutbox({ filePath: outboxPath, checkedSettingsAdapter: new CheckedSettingsAdapter(), acknowledge });
    const coordinator: PiPackageMutationCoordinator = { executeMutation: async ({ identity, prepare, mutate }) => {
      const prepared = await prepare();
      return await outbox.executeMutation({ identity: { ...identity, mutationId: "update-1" }, mutate: () => mutate(prepared) });
    } };
    const executeMutation = vi.spyOn(coordinator, "executeMutation");
    let completed = false;
    const pending = createDefaultPiPackageService(root, agentDir, { profileIdentity: runtimeProfile, coordinator }).update(root).finally(() => { completed = true; });
    const outcome = pending.catch((error: unknown) => error);
    try {
      const activeWorker = firstSource.startsWith("npm:") ? npmWorker : gitWorker;
      await vi.waitFor(() => { expect(activeWorker).toHaveBeenCalledOnce(); });
      expect(completed).toBe(false);
      expect(outbox.hasPending(runtimeProfile)).toBe(true);
      expect(acknowledge).not.toHaveBeenCalled();
      const stored: unknown = JSON.parse(await readFile(outboxPath, "utf8"));
      expect(stored).toMatchObject({ records: [{ state: { kind: "PREPARED", invocationState: "INVOKING" } }] });
      expect(views).toEqual([{ global: { packages: [firstSource] }, project: { packages: [] }, cwd: root, agentDir }]);
      worker.reject(original);
      expect(await outcome).toBe(original);
      expect(update).toHaveBeenCalledOnce();
      expect(executeMutation).toHaveBeenCalledOnce();
      expect(acknowledge).toHaveBeenCalledWith(expect.objectContaining({ state: "UNKNOWN_COMMITTED" }));
    } finally { worker.resolve(); outbox.dispose(); await outcome; }
  });

  it("updates local configured entries without resolving their relative paths against the request cwd", async () => {
    const root = await directory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["../local-tools"] }));
    const { context } = coordination();
    await expect(createDefaultPiPackageService(root, agentDir, context).update(root)).resolves.toMatchObject({ action: "update" });
  });

  it("processes every source and original scope sequentially before checked flush", async () => {
    const root = await directory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await mkdir(join(root, ".pi"));
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:same", { source: "git:example.org/two", skills: [] }] }));
    await writeFile(join(root, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:same"] }));
    const first = deferred();
    const scopes: string[] = [];
    const update = vi.spyOn(DefaultPackageManager.prototype, "update").mockImplementation(async function (this: DefaultPackageManager, source) {
      const settings: unknown = Reflect.get(this, "settingsManager");
      if (!(settings instanceof SettingsManager)) throw new Error("Missing SDK settings manager");
      scopes.push(`${source ?? "*"}:${(settings.getGlobalSettings().packages?.length ?? 0) > 0 ? "user" : "project"}`);
      if (scopes.length === 1) await first.promise;
    });
    const { context } = coordination();
    const pending = createDefaultPiPackageService(root, agentDir, context).update(root);
    await vi.waitFor(() => { expect(update).toHaveBeenCalledOnce(); });
    first.resolve();
    await pending;
    expect(scopes).toEqual(["npm:same:user", "git:example.org/two:user", "npm:same:project"]);
  });

  it.each([
    { configured: "npm:@acme/tools@1.2.3", requested: "npm:@acme/tools" },
    { configured: "git:https://github.com/acme/tools.git@main", requested: "git:git@github.com:acme/tools.git" },
  ])("matches $requested across checked settings layers", async ({ configured, requested }) => {
    const root = await directory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await mkdir(join(root, ".pi"));
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ npmCommand: ["pnpm"], packages: [configured, "npm:later"] }));
    await writeFile(join(root, ".pi", "settings.json"), JSON.stringify({ packages: [configured] }));
    const layers: unknown[] = [];
    const update = vi.spyOn(DefaultPackageManager.prototype, "update").mockImplementation(function (this: DefaultPackageManager) {
      const settings: unknown = Reflect.get(this, "settingsManager");
      if (!(settings instanceof SettingsManager)) throw new Error("Missing SDK settings manager");
      layers.push([settings.getGlobalSettings(), settings.getProjectSettings()]);
      return Promise.resolve();
    });
    const { context } = coordination();
    await createDefaultPiPackageService(root, agentDir, context).update(root, requested);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenNthCalledWith(1, requested);
    expect(update).toHaveBeenNthCalledWith(2, requested);
    expect(layers).toEqual([
      [{ npmCommand: ["pnpm"], packages: [configured] }, { packages: [] }],
      [{ npmCommand: ["pnpm"], packages: [] }, { packages: [configured] }],
    ]);
  });

  it("rejects writes attempted through the read-only update view", async () => {
    const root = await directory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:tools"] }));
    vi.spyOn(DefaultPackageManager.prototype, "update").mockImplementation(function (this: DefaultPackageManager) {
      const settings: unknown = Reflect.get(this, "settingsManager");
      if (!(settings instanceof SettingsManager)) throw new Error("Missing SDK settings manager");
      settings.setPackages(["npm:injected"]);
      return Promise.resolve();
    });
    const { context } = coordination();
    await expect(createDefaultPiPackageService(root, agentDir, context).update(root)).rejects.toThrow("read-only");
    expect(SettingsManager.create(root, agentDir).getGlobalSettings().packages).toEqual(["npm:tools"]);
  });

  it("preserves the SDK's missing-source diagnostic", async () => {
    const root = await directory();
    const agentDir = join(root, "agent");
    await mkdir(agentDir);
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:@acme/tools"] }));
    const sdk = new DefaultPackageManager({ cwd: root, agentDir, settingsManager: SettingsManager.create(root, agentDir) });
    const sdkError = await sdk.update("@acme/tools").catch((error: unknown) => error);
    const { context } = coordination();
    const actual = await createDefaultPiPackageService(root, agentDir, context).update(root, "@acme/tools").catch((error: unknown) => error);
    expect(actual).toEqual(sdkError);
  });

  it.each(["construction", "reload", "layer", "flush"])("does not resolve a mutation after %s settings errors", async (phase) => {
    const root = await directory();
    const { context } = coordination();
    vi.spyOn(DefaultPackageManager.prototype, "installAndPersist").mockResolvedValue(undefined);
    if (phase === "construction") vi.spyOn(SettingsManager, "create").mockImplementation(() => { throw new Error("construction failed"); });
    if (phase === "reload") vi.spyOn(SettingsManager.prototype, "reload").mockRejectedValue(new Error("reload failed"));
    if (phase === "layer") vi.spyOn(SettingsManager.prototype, "getGlobalSettings").mockImplementation(() => { throw new Error("layer failed"); });
    if (phase === "flush") vi.spyOn(CheckedSettingsAdapter.prototype, "flushChecked").mockRejectedValue(new Error("flush failed"));
    await expect(async () => {
      const service = createDefaultPiPackageService(root, join(root, "agent"), context);
      if (phase === "reload" || phase === "layer") await service.update(root);
      else await service.install(root, "npm:tools");
    }).rejects.toThrow(`${phase} failed`);
  });
});
