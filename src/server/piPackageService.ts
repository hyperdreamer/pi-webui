import { DefaultPackageManager, SettingsManager, type PackageSource } from "@earendil-works/pi-coding-agent";
import type {
  ActiveAgentProfileDescriptor, PiPackageInfo, PiPackageMutationAction, PiPackageMutationResponse,
  PiPackageScope, PiPackagesResponse, SkillCatalogMutationIdentity,
} from "../shared/apiTypes.js";
import { requireActiveAgentProfile, type ActiveAgentProfileProvider } from "./activeAgentProfileProvider.js";
import { CheckedSettingsAdapter, CheckedSettingsError, type CheckedSettingsManager } from "./skills/checkedSettingsAdapter.js";
import { normalizeRequestCwd } from "./workingDirectory.js";

/** The gateway coordinator allocates mutationId and delegates to the durable outbox. */
export interface PiPackageMutationCoordinator {
  executeMutation<T>(input: {
    identity: Omit<SkillCatalogMutationIdentity, "mutationId">;
    mutate: () => Promise<T>;
  }): Promise<T>;
}

export interface PiPackageMutationContext {
  profileIdentity: ActiveAgentProfileDescriptor;
  coordinator?: PiPackageMutationCoordinator | undefined;
}

export class PiPackageMutationUncoordinatedError extends Error {
  readonly code = "SKILLS_PACKAGE_MUTATION_UNCOORDINATED";
  readonly retryable = false;
  readonly statusCode = 503;

  constructor() {
    super("Pi package mutation coordination is unavailable");
    this.name = "PiPackageMutationUncoordinatedError";
  }
}

export function requirePackageMutationContext(context?: PiPackageMutationContext): PiPackageMutationContext & { coordinator: PiPackageMutationCoordinator } {
  if (context?.coordinator === undefined) throw new PiPackageMutationUncoordinatedError();
  return { profileIdentity: context.profileIdentity, coordinator: context.coordinator };
}

export interface PiPackageManagerPort {
  listConfiguredPackages(): PiPackageInfo[];
  installAndPersist(source: string, options?: { local?: boolean }): Promise<void>;
  removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean>;
  update(source?: string): Promise<void>;
  flushChecked(): Promise<void>;
}

export interface PiPackageService {
  list(cwd: string): Promise<PiPackagesResponse>;
  install(cwd: string, source: string): Promise<PiPackageMutationResponse>;
  remove(cwd: string, source: string, scope?: PiPackageScope): Promise<PiPackageMutationResponse>;
  update(cwd: string, source?: string): Promise<PiPackageMutationResponse>;
}

export type PiPackageServiceForAgentDir = (agentDir: string, cwd: string, context: PiPackageMutationContext) => PiPackageService;

export class ActiveProfilePiPackageService implements PiPackageService {
  constructor(
    private readonly activeAgentProfile: ActiveAgentProfileProvider,
    private readonly serviceForAgentDir: PiPackageServiceForAgentDir,
    private readonly coordinator?: PiPackageMutationCoordinator,
  ) {}

  async list(cwd: string): Promise<PiPackagesResponse> {
    const workspace = normalizeRequestCwd(cwd);
    const service = await this.activeService(workspace, false);
    return await service.list(workspace);
  }

  async install(cwd: string, source: string): Promise<PiPackageMutationResponse> {
    const workspace = normalizeRequestCwd(cwd);
    const service = await this.activeService(workspace, true);
    return await service.install(workspace, source);
  }

  async remove(cwd: string, source: string, scope?: PiPackageScope): Promise<PiPackageMutationResponse> {
    const workspace = normalizeRequestCwd(cwd);
    const service = await this.activeService(workspace, true);
    return await service.remove(workspace, source, scope);
  }

  async update(cwd: string, source?: string): Promise<PiPackageMutationResponse> {
    const workspace = normalizeRequestCwd(cwd);
    const service = await this.activeService(workspace, true);
    return await service.update(workspace, source);
  }

  private async activeService(cwd: string, mutation: boolean): Promise<PiPackageService> {
    const profileIdentity = structuredClone(await requireActiveAgentProfile(this.activeAgentProfile));
    const context = { profileIdentity, coordinator: this.coordinator };
    if (mutation) requirePackageMutationContext(context);
    return this.serviceForAgentDir(profileIdentity.dir, cwd, context);
  }
}

export class DefaultPiPackageService implements PiPackageService {
  constructor(private readonly manager: PiPackageManagerPort, private readonly context?: PiPackageMutationContext) {}

  list(cwd: string): Promise<PiPackagesResponse> {
    normalizeRequestCwd(cwd);
    return Promise.resolve({ packages: this.listPackages() });
  }

  async install(cwd: string, source: string): Promise<PiPackageMutationResponse> {
    await this.execute(cwd, "install", source, "user", async () => { await this.manager.installAndPersist(source); });
    return this.mutationResponse("install", { source });
  }

  async remove(cwd: string, source: string, scope: PiPackageScope = "user"): Promise<PiPackageMutationResponse> {
    const removed = await this.execute(cwd, "remove", source, scope, async () => scope === "project"
      ? await this.manager.removeAndPersist(source, { local: true })
      : await this.manager.removeAndPersist(source));
    return this.mutationResponse("remove", { source, scope, removed });
  }

  async update(cwd: string, source?: string): Promise<PiPackageMutationResponse> {
    await this.execute(cwd, "update", source ?? "*", "user", async () => { await this.manager.update(source); });
    return this.mutationResponse("update", source === undefined ? {} : { source });
  }

  private async execute<T>(cwd: string, action: PiPackageMutationAction, source: string, scope: PiPackageScope, mutate: () => Promise<T>): Promise<T> {
    const workspace = normalizeRequestCwd(cwd);
    const { coordinator, profileIdentity } = requirePackageMutationContext(this.context);
    return await coordinator.executeMutation({
      identity: {
        profileIdentity: structuredClone(profileIdentity),
        operation: `pi-package-${action}`, packageIdentity: { kind: "pi-package", id: source, scope },
        cwd: workspace, configurationScope: scope === "project" ? "project" : "global",
      },
      mutate: async () => {
        const result = await mutate();
        await this.manager.flushChecked();
        return result;
      },
    });
  }

  private mutationResponse(action: PiPackageMutationAction, metadata: Omit<PiPackageMutationResponse, "action" | "packages">): PiPackageMutationResponse {
    return { action, ...metadata, packages: this.listPackages() };
  }

  private listPackages(): PiPackageInfo[] {
    return this.manager.listConfiguredPackages().map((entry) => ({
      source: entry.source, scope: entry.scope, filtered: entry.filtered,
      ...(entry.installedPath === undefined ? {} : { installedPath: entry.installedPath }),
    }));
  }
}

export function createActiveProfilePiPackageService(activeAgentProfile: ActiveAgentProfileProvider, coordinator?: PiPackageMutationCoordinator): PiPackageService {
  return new ActiveProfilePiPackageService(activeAgentProfile, (agentDir, cwd, context) => createDefaultPiPackageService(cwd, agentDir, context), coordinator);
}

export function createDefaultPiPackageService(cwd: string, agentDir: string, context?: PiPackageMutationContext): PiPackageService {
  const workspace = normalizeRequestCwd(cwd);
  let runtime: ReturnType<typeof createPiPackageRuntime> | undefined;
  // Read settings only after the coordinator admits this request. A queued
  // request must observe package configuration persisted by its predecessor.
  const getRuntime = () => runtime ??= createPiPackageRuntime(workspace, agentDir);
  return new DefaultPiPackageService({
    listConfiguredPackages: () => getRuntime().packageManager.listConfiguredPackages(),
    installAndPersist: (source, options) => getRuntime().packageManager.installAndPersist(source, options),
    removeAndPersist: (source, options) => getRuntime().packageManager.removeAndPersist(source, options),
    update: (source) => getRuntime().update(source),
    flushChecked: () => getRuntime().checkedSettings.flushChecked(),
  }, context);
}

/** Shared SDK adapter keeps each update invocation limited to one source and settings layer. */
export function createPiPackageRuntime(cwd: string, agentDir: string) {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  checkPackageSettingsErrors(settingsManager);
  const checkedSettings = new CheckedSettingsAdapter({ settingsManager });
  const packageManager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
  return {
    packageManager, settingsManager, checkedSettings,
    update: async (source?: string) => {
      await settingsManager.reload();
      checkPackageSettingsErrors(settingsManager);
      // Reject unreadable or malformed layers before using their SDK default values.
      await checkedSettings.observeChecked("global", cwd, agentDir);
      await checkedSettings.observeChecked("project", cwd, agentDir);
      const globalSettings = settingsManager.getGlobalSettings();
      checkPackageSettingsErrors(settingsManager);
      const projectSettings = settingsManager.getProjectSettings();
      checkPackageSettingsErrors(settingsManager);
      const entries = [
        ...(globalSettings.packages ?? []).map((entry) => ({ entry, scope: "user" as const })),
        ...(projectSettings.packages ?? []).map((entry) => ({ entry, scope: "project" as const })),
      ];
      let matched = false;
      for (const { entry, scope } of entries) {
        // A storage-backed view retains project scope while prohibiting writes.
        const view = SettingsManager.fromStorage({ withLock: (layer, read) => {
          const layerSettings = layer === "global" ? globalSettings : projectSettings;
          const packages = (scope === "user" ? "global" : "project") === layer ? [entry] : [];
          const serialized = JSON.stringify({ ...layerSettings, packages });
          const write = read(serialized);
          if (write !== undefined) throw new Error("Package update settings view is read-only");
        } });
        const worker = new DefaultPackageManager({ cwd, agentDir, settingsManager: view });
        const configuredSource = packageSource(entry);
        const configuredIdentity = sdkPackageIdentity(worker, configuredSource, scope);
        // Pi resolves a requested local source against cwd, while a configured
        // relative source belongs to its original settings layer.
        const updateSource = source ?? (configuredIdentity.startsWith("local:") ? configuredIdentity.slice(6) : configuredSource);
        if (source !== undefined && sdkPackageIdentity(worker, source) !== configuredIdentity) continue;
        matched = true;
        const checkedView = new CheckedSettingsAdapter({ settingsManager: view });
        try {
          await worker.update(updateSource);
        } catch (error) {
          // Settle buffered view writes while preserving the first worker error.
          await checkedView.flushChecked().catch(() => undefined);
          throw error;
        }
        await checkedView.flushChecked();
      }
      if (source !== undefined && !matched) {
        // Identity checks proved there are no workers to start. Let Pi produce
        // its original missing-source diagnostic, including source suggestions.
        await packageManager.update(source);
      }
    },
  };
}

function packageSource(entry: PackageSource): string {
  return typeof entry === "string" ? entry : entry.source;
}

function sdkPackageIdentity(manager: DefaultPackageManager, source: string, scope?: "user" | "project"): string {
  // The installed SDK keeps its identity parser private. Reuse it to preserve
  // npm version selectors, git URL equivalence and scope-relative local paths.
  const parse: unknown = Reflect.get(manager, "getPackageIdentity");
  if (typeof parse !== "function") throw new Error("Pi package identity parser is unavailable");
  const identity: unknown = Reflect.apply(parse, manager, [source, scope]);
  if (typeof identity !== "string") throw new Error("Pi package identity parser returned an invalid identity");
  return identity;
}

function checkPackageSettingsErrors(settings: Pick<CheckedSettingsManager, "drainErrors">): void {
  const failures = settings.drainErrors().map(({ error }) => error);
  if (failures.length > 0) throw new CheckedSettingsError(`Pi package settings failed: ${failures.map((error) => error.message).join(", ")}`, failures);
}
