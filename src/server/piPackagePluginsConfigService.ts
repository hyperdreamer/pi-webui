import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import type { PackageSource } from "@earendil-works/pi-coding-agent";
import type {
  PiPackagePluginDiagnostic,
  PiPackagePluginInfo,
  PiPackagePluginMutationRequest,
  PiPackagePluginResourceCounts,
  PiPackagePluginResourceInfo,
  PiPackagePluginResourceKind,
  PiPackagePluginScope,
  PiPackagePluginsResponse,
} from "../shared/apiTypes.js";
import { requireActiveAgentProfile, type ActiveAgentProfileProvider } from "./activeAgentProfileProvider.js";
import { createPiPackageRuntime, requirePackageMutationContext, type PiPackageMutationContext, type PiPackageMutationCoordinator } from "./piPackageService.js";
import { CheckedSettingsAdapter } from "./skills/checkedSettingsAdapter.js";
import { normalizeRequestCwd } from "./workingDirectory.js";

interface ResolvedPackageResource {
  path: string;
  enabled: boolean;
  metadata: {
    source: string;
    scope: string;
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

interface ResolvedPackagePaths {
  extensions: ResolvedPackageResource[];
  skills: ResolvedPackageResource[];
  prompts: ResolvedPackageResource[];
  themes: ResolvedPackageResource[];
}

interface ConfiguredPackage {
  source: string;
  scope: "user" | "project";
  filtered: boolean;
  installedPath?: string;
}

export interface PiPackagePluginsPackageManager {
  resolve(onMissing?: (source: string) => Promise<"install" | "skip" | "error">): Promise<ResolvedPackagePaths>;
  listConfiguredPackages(): ConfiguredPackage[];
  installAndPersist(source: string, options?: { local?: boolean }): Promise<void>;
  removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean>;
  update(source?: string, scope?: PiPackagePluginScope): Promise<void>;
}

export interface PiPackagePluginsSettingsManager {
  getGlobalSettings(): { packages?: PackageSource[] };
  getProjectSettings(): { packages?: PackageSource[] };
  setPackages(packages: PackageSource[]): void;
  setProjectPackages(packages: PackageSource[]): void;
  flush(): Promise<void>;
  reload(): Promise<void>;
  drainErrors(): { scope: string; error: Error }[];
}

export interface PiPackagePluginsRuntime {
  packageManager: PiPackagePluginsPackageManager;
  settingsManager: PiPackagePluginsSettingsManager;
  prepareUpdate?(source: string | undefined, scope: PiPackagePluginScope): Promise<() => Promise<void>>;
}

export type PiPackagePluginsRuntimeFactory = (cwd: string, agentDir: string) => PiPackagePluginsRuntime;

export interface PiPackagePluginsConfigService {
  list(cwd: string): Promise<PiPackagePluginsResponse>;
  mutate(request: PiPackagePluginMutationRequest): Promise<PiPackagePluginsResponse>;
}

/**
 * Resolves and manages Pi packages for one active agent profile. Browser state
 * remains in the client; this service owns filesystem and package-manager work.
 */
export class DefaultPiPackagePluginsConfigService implements PiPackagePluginsConfigService {
  constructor(
    private readonly agentDir: string,
    private readonly createRuntime: PiPackagePluginsRuntimeFactory = createPiPackagePluginsRuntime,
    private readonly context?: PiPackageMutationContext,
  ) {}

  async list(cwd: string): Promise<PiPackagePluginsResponse> {
    return await readPlugins(this.createRuntime(normalizeRequestCwd(cwd), this.agentDir));
  }

  async mutate(request: PiPackagePluginMutationRequest): Promise<PiPackagePluginsResponse> {
    const cwd = normalizeRequestCwd(request.cwd);
    const scope = request.scope ?? "global";
    const action = request.action;
    const source = action === "update" ? optionalSource(request.source) : requiredSource(request.source);
    const { coordinator, profileIdentity } = requirePackageMutationContext(this.context);
    const runtime = await coordinator.executeMutation({
      identity: {
        profileIdentity: structuredClone(profileIdentity), cwd,
        operation: `pi-package-${action}`,
        packageIdentity: { kind: "pi-package", id: source ?? "*", scope },
        configurationScope: scope,
      },
      prepare: async () => {
        const runtime = this.createRuntime(cwd, this.agentDir);
        const update = action === "update" ? await runtime.prepareUpdate?.(source, scope) : undefined;
        const toggle = action === "enable" || action === "disable"
          ? preparePackageDisabled(runtime.settingsManager, requiredSource(source), scope, action === "disable")
          : undefined;
        return { runtime, update, toggle };
      },
      mutate: async ({ runtime, update, toggle }) => {
        switch (action) {
          case "install":
            await runtime.packageManager.installAndPersist(requiredSource(source), scope === "project" ? { local: true } : undefined);
            break;
          case "remove":
            await runtime.packageManager.removeAndPersist(requiredSource(source), scope === "project" ? { local: true } : undefined);
            break;
          case "update":
            if (update === undefined) await runtime.packageManager.update(source, scope);
            else await update();
            break;
          case "disable":
          case "enable":
            toggle?.();
            break;
        }
        await new CheckedSettingsAdapter({ settingsManager: runtime.settingsManager }).flushChecked();
        return runtime;
      },
    });
    return await readPlugins(runtime);
  }
}

/** Resolves and captures the daemon-selected profile at admission. */
export class ActiveProfilePiPackagePluginsConfigService implements PiPackagePluginsConfigService {
  constructor(
    private readonly activeAgentProfile: ActiveAgentProfileProvider,
    private readonly serviceForAgentDir: (agentDir: string, context: PiPackageMutationContext) => PiPackagePluginsConfigService,
    private readonly coordinator?: PiPackageMutationCoordinator,
  ) {}

  async list(cwd: string): Promise<PiPackagePluginsResponse> {
    const workspace = normalizeRequestCwd(cwd);
    const profileIdentity = structuredClone(await requireActiveAgentProfile(this.activeAgentProfile));
    return await this.serviceForAgentDir(profileIdentity.dir, { profileIdentity, coordinator: this.coordinator }).list(workspace);
  }

  async mutate(request: PiPackagePluginMutationRequest): Promise<PiPackagePluginsResponse> {
    const captured = { ...request, cwd: normalizeRequestCwd(request.cwd) };
    const profileIdentity = structuredClone(await requireActiveAgentProfile(this.activeAgentProfile));
    const context = { profileIdentity, coordinator: this.coordinator };
    requirePackageMutationContext(context);
    return await this.serviceForAgentDir(profileIdentity.dir, context).mutate(captured);
  }
}

export function createActiveProfilePiPackagePluginsConfigService(activeAgentProfile: ActiveAgentProfileProvider, coordinator?: PiPackageMutationCoordinator): PiPackagePluginsConfigService {
  return new ActiveProfilePiPackagePluginsConfigService(
    activeAgentProfile,
    (agentDir, context) => new DefaultPiPackagePluginsConfigService(agentDir, createPiPackagePluginsRuntime, context),
    coordinator,
  );
}

function createPiPackagePluginsRuntime(cwd: string, agentDir: string): PiPackagePluginsRuntime {
  const runtime = createPiPackageRuntime(cwd, agentDir);
  return {
    settingsManager: runtime.settingsManager,
    prepareUpdate: (source, scope) => runtime.prepareUpdate(source, scope),
    packageManager: {
      resolve: (onMissing) => runtime.packageManager.resolve(onMissing),
      listConfiguredPackages: () => runtime.packageManager.listConfiguredPackages(),
      installAndPersist: (source, options) => runtime.packageManager.installAndPersist(source, options),
      removeAndPersist: (source, options) => runtime.packageManager.removeAndPersist(source, options),
      update: async (source, scope) => {
        const update = await runtime.prepareUpdate(source, scope);
        await update();
      },
    },
  };
}

function requiredSource(source: string | undefined): string {
  const normalized = optionalSource(source);
  if (normalized === undefined) throw new Error("source is required");
  return normalized;
}

function optionalSource(source: string | undefined): string | undefined {
  if (source === undefined) return undefined;
  const normalized = source.trim();
  return normalized === "" ? undefined : normalized;
}

function emptyCounts(): PiPackagePluginResourceCounts {
  return { extensions: 0, skills: 0, prompts: 0, themes: 0 };
}

function toPluginScope(scope: string): PiPackagePluginScope {
  return scope === "project" ? "project" : "global";
}

function packageKey(source: string, scope: PiPackagePluginScope): string {
  return `${scope}\0${source}`;
}

function packageSource(entry: PackageSource): string {
  return typeof entry === "string" ? entry : entry.source;
}

function packageIsDisabled(entry: PackageSource): boolean {
  if (typeof entry === "string") return false;
  return (
    Array.isArray(entry.extensions) && entry.extensions.length === 0
    && Array.isArray(entry.skills) && entry.skills.length === 0
    && Array.isArray(entry.prompts) && entry.prompts.length === 0
    && Array.isArray(entry.themes) && entry.themes.length === 0
  );
}

function disabledPackages(settingsManager: PiPackagePluginsSettingsManager): Map<string, boolean> {
  const disabled = new Map<string, boolean>();
  for (const entry of settingsManager.getGlobalSettings().packages ?? []) {
    disabled.set(packageKey(packageSource(entry), "global"), packageIsDisabled(entry));
  }
  for (const entry of settingsManager.getProjectSettings().packages ?? []) {
    disabled.set(packageKey(packageSource(entry), "project"), packageIsDisabled(entry));
  }
  return disabled;
}

function preparePackageDisabled(
  settingsManager: PiPackagePluginsSettingsManager,
  source: string,
  scope: PiPackagePluginScope,
  disabled: boolean,
): () => boolean {
  const current = scope === "project"
    ? settingsManager.getProjectSettings().packages ?? []
    : settingsManager.getGlobalSettings().packages ?? [];
  const hasMatchingSource = current.some((entry) => packageSource(entry) === source);
  if (!hasMatchingSource) return () => false;
  const next = current.map((entry): PackageSource => {
    if (packageSource(entry) !== source) return entry;
    if (disabled) {
      return {
        ...(typeof entry === "string" ? { source: entry } : entry),
        extensions: [],
        skills: [],
        prompts: [],
        themes: [],
      };
    }
    return packageSource(entry);
  });
  return () => {
    if (scope === "project") settingsManager.setProjectPackages(next);
    else settingsManager.setPackages(next);
    return true;
  };
}

function addCount(counts: PiPackagePluginResourceCounts, kind: keyof PiPackagePluginResourceCounts): void {
  counts[kind] += 1;
}

function resourceName(path: string, kind: PiPackagePluginResourceKind): string {
  const file = basename(path);
  const extension = extname(file);
  if (kind === "skill" && file.toLowerCase() === "skill.md") return basename(dirname(path));
  if ((kind === "extension" || kind === "theme" || kind === "prompt") && extension !== "") {
    if (kind === "extension" && /^index\.(ts|js)$/u.test(file)) return basename(dirname(path));
    return file.slice(0, -extension.length);
  }
  return file;
}

function resourceRelativePath(resource: ResolvedPackageResource): string {
  const baseDir = resource.metadata.baseDir;
  if (baseDir === undefined || baseDir === "") return resource.path;
  const relativePath = relative(baseDir, resource.path);
  return relativePath !== "" && !relativePath.startsWith("..") ? relativePath : resource.path;
}

function configuredVersion(source: string): string | undefined {
  const npmSpec = source.startsWith("npm:") ? source.slice(4) : undefined;
  if (npmSpec !== undefined) {
    const lastAt = npmSpec.lastIndexOf("@");
    const packageNameEnd = npmSpec.startsWith("@") ? npmSpec.indexOf("/", 1) : 0;
    if (lastAt > packageNameEnd) return npmSpec.slice(lastAt + 1) || undefined;
    return undefined;
  }

  if (source.startsWith("git:") || /^[a-z]+:\/\//u.test(source)) {
    const lastAt = source.lastIndexOf("@");
    const lastSlash = source.lastIndexOf("/");
    const lastColon = source.lastIndexOf(":");
    if (lastAt > Math.max(lastSlash, lastColon)) return source.slice(lastAt + 1) || undefined;
  }
  return undefined;
}

function packageMetadata(installedPath: string | undefined): { packageName?: string; version?: string } {
  if (installedPath === undefined) return {};
  try {
    const stats = statSync(installedPath);
    const packageJsonPath = stats.isDirectory()
      ? join(installedPath, "package.json")
      : join(dirname(installedPath), "package.json");
    if (!existsSync(packageJsonPath)) return {};
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, "utf8"));
    if (!isRecord(parsed)) return {};
    const packageName = typeof parsed["name"] === "string" ? parsed["name"] : undefined;
    const version = typeof parsed["version"] === "string" ? parsed["version"] : undefined;
    return {
      ...(packageName === undefined ? {} : { packageName }),
      ...(version === undefined ? {} : { version }),
    };
  } catch {
    return {};
  }
}

function collectResource(
  resource: ResolvedPackageResource,
  kind: keyof PiPackagePluginResourceCounts,
  countsByPackage: Map<string, PiPackagePluginResourceCounts>,
  resourcesByPackage: Map<string, PiPackagePluginResourceInfo[]>,
  totals: PiPackagePluginResourceCounts,
): void {
  if (!resource.enabled || resource.metadata.origin !== "package") return;
  const scope = toPluginScope(resource.metadata.scope);
  const key = packageKey(resource.metadata.source, scope);
  const counts = countsByPackage.get(key) ?? emptyCounts();
  addCount(counts, kind);
  addCount(totals, kind);
  countsByPackage.set(key, counts);
  const resources = resourcesByPackage.get(key) ?? [];
  const resourceKind: PiPackagePluginResourceKind = kind === "extensions"
    ? "extension"
    : kind === "skills"
      ? "skill"
      : kind === "prompts"
        ? "prompt"
        : "theme";
  resources.push({
    kind: resourceKind,
    name: resourceName(resource.path, resourceKind),
    path: resource.path,
    relativePath: resourceRelativePath(resource),
  });
  resourcesByPackage.set(key, resources);
}

function collectResources(resolved: ResolvedPackagePaths): {
  countsByPackage: Map<string, PiPackagePluginResourceCounts>;
  resourcesByPackage: Map<string, PiPackagePluginResourceInfo[]>;
  totals: PiPackagePluginResourceCounts;
} {
  const countsByPackage = new Map<string, PiPackagePluginResourceCounts>();
  const resourcesByPackage = new Map<string, PiPackagePluginResourceInfo[]>();
  const totals = emptyCounts();
  for (const resource of resolved.extensions) collectResource(resource, "extensions", countsByPackage, resourcesByPackage, totals);
  for (const resource of resolved.skills) collectResource(resource, "skills", countsByPackage, resourcesByPackage, totals);
  for (const resource of resolved.prompts) collectResource(resource, "prompts", countsByPackage, resourcesByPackage, totals);
  for (const resource of resolved.themes) collectResource(resource, "themes", countsByPackage, resourcesByPackage, totals);
  return { countsByPackage, resourcesByPackage, totals };
}

async function readPlugins(runtime: PiPackagePluginsRuntime): Promise<PiPackagePluginsResponse> {
  const diagnostics: PiPackagePluginDiagnostic[] = [];
  let countsByPackage = new Map<string, PiPackagePluginResourceCounts>();
  let resourcesByPackage = new Map<string, PiPackagePluginResourceInfo[]>();
  let totals = emptyCounts();
  const disabledByPackage = disabledPackages(runtime.settingsManager);

  try {
    const resolved = await runtime.packageManager.resolve((source) => {
      diagnostics.push({ type: "warning", source, message: "Package is configured but not installed yet." });
      return Promise.resolve<"skip">("skip");
    });
    ({ countsByPackage, resourcesByPackage, totals } = collectResources(resolved));
  } catch (error) {
    diagnostics.push({ type: "error", message: errorMessage(error) });
  }

  const packages = runtime.packageManager.listConfiguredPackages().map((configuredPackage): PiPackagePluginInfo => {
    const scope = toPluginScope(configuredPackage.scope);
    const key = packageKey(configuredPackage.source, scope);
    const disabled = disabledByPackage.get(key) ?? false;
    const counts = countsByPackage.get(key) ?? emptyCounts();
    const resources = resourcesByPackage.get(key) ?? [];
    const resourceCount = counts.extensions + counts.skills + counts.prompts + counts.themes;
    const metadata = packageMetadata(configuredPackage.installedPath);
    const sourceVersion = configuredVersion(configuredPackage.source);
    if (configuredPackage.installedPath === undefined) {
      diagnostics.push({ type: "warning", source: configuredPackage.source, message: "Configured package path was not found." });
    }
    const status: PiPackagePluginInfo["status"] = disabled
      ? "disabled"
      : resourceCount > 0
        ? "loaded"
        : configuredPackage.installedPath === undefined
          ? "missing"
          : "installed";
    return {
      source: configuredPackage.source,
      scope,
      filtered: configuredPackage.filtered,
      disabled,
      ...(configuredPackage.installedPath === undefined ? {} : { installedPath: configuredPackage.installedPath }),
      ...metadata,
      ...(sourceVersion === undefined ? {} : { configuredVersion: sourceVersion }),
      counts,
      resources,
      status,
    };
  });

  return { packages, totals, diagnostics };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
