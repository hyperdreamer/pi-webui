import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyServerOptions } from "fastify";
import fastifyCompress from "@fastify/compress";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { ProjectStore } from "./storage/projectStore.js";
import { ProjectNotFoundError, ProjectService } from "./projects/projectService.js";
import { WorkspaceService } from "./workspaces/workspaceService.js";
import { isAbsoluteishFileSuggestionQuery, listFileSuggestions, listPathSuggestions } from "./workspaces/fileSuggestions.js";
import { pathAccessForCwd } from "./workspaces/effectivePathAccess.js";
import { loadEffectiveProjectUploadsConfig } from "./workspaces/projectPiWebUiConfig.js";
import { normalizeRequestCwd } from "./workingDirectory.js";
import { listDirectorySuggestions } from "./projects/directorySuggestions.js";
import {
  SessionDaemonCatalogInvalidationError,
  SessionDaemonClient,
} from "../sessiond/sessionDaemonClient.js";
import { registerBrowserOriginGuard } from "./http/browserOriginGuard.js";
import { registerSessionProxyRoutes, type SessionProxyCatalogReadGate, type SessionProxyDaemon } from "./sessiond/sessionProxyRoutes.js";
import { registerSessionArtifactRoutes } from "./sessionArtifactRoutes.js";
import { sessionRouteFastifyOptions } from "./sessions/sessionRouteFastifyOptions.js";
import { registerWorkspaceExplorerRoutes } from "./workspaceExplorerRoutes.js";
import { registerGitRoutes } from "./gitRoutes.js";
import { registerTerminalProxyRoutes } from "./terminalProxyRoutes.js";
import { registerWorkspaceDeletionRoutes } from "./workspaces/workspaceDeletionRoutes.js";
import { registerSystemInfoRoutes } from "./systemInfoRoutes.js";
import { createFilePiWebUiConfigService, registerConfigRoutes, registerLocalMachineConfigRoutes, type PiWebUiConfigService } from "./configRoutes.js";
import { createPiWebUiConfigMutationCoordinator, type PiWebUiConfigMutationCoordinator } from "../configMutationCoordinator.js";
import { createSpeechInputSettingsService, type SpeechInputSettingsService } from "./speechInput/speechInputSettingsService.js";
import { registerSpeechInputSettingsRoutes } from "./speechInput/speechInputSettingsRoutes.js";
import { createSpeechTranscriptionService, type SpeechInputTranscriptionService } from "./speechInput/speechTranscriptionService.js";
import { registerSpeechInputTranscriptionRoutes } from "./speechInput/speechInputTranscriptionRoutes.js";
import { registerSpeechInputPolishingGatewayRoute } from "./speechInput/speechInputPolishingRoutes.js";
import { PiWebUiPluginService } from "./piWebUiPluginService.js";
import { createActiveProfilePiPackageService, type PiPackageMutationCoordinator, type PiPackageService } from "./piPackageService.js";
import { createActiveProfilePiPackagePluginsConfigService, type PiPackagePluginsConfigService } from "./piPackagePluginsConfigService.js";
import { registerPiPackagePluginsConfigRoutes } from "./piPackagePluginsConfigRoutes.js";
import { registerPiPackageRoutes } from "./piPackageRoutes.js";
import { createPiWebUiStatusCache, type PiWebUiStatusCache } from "./piWebUiStatusCache.js";
import { getPiWebUiRuntime, getPiWebUiStatus, getPiWebUiVersionStatus } from "./piWebUiStatus.js";
import {
  ActiveAgentProfileAccessError,
  requireActiveAgentProfile,
  SessionDaemonActiveAgentProfileProvider,
  type ActiveAgentProfileProvider,
} from "./activeAgentProfileProvider.js";
import { MachineService } from "./machines/machineService.js";
import { registerMemoryRoutes } from "./memory/memoryRoutes.js";
import { registerLearnedSkillsRoutes } from "./learnedSkills/learnedSkillsRoutes.js";
import { registerMachineRoutes } from "./machines/machineRoutes.js";
import { registerMachineProxyRoutes } from "./machines/machineProxyRoutes.js";
import { proxyMachinePluginAsset, registerMachinePluginProxyRoutes } from "./machines/machinePluginProxyRoutes.js";
import { registerTtsRoutes } from "./tts/ttsRoutes.js";
import { HostSpeechService } from "./tts/hostSpeechService.js";
import { SpeechDispatcherAdapter } from "./tts/speechDispatcherAdapter.js";
import { createWorkspaceTasksComposition, type WorkspaceTasksComposition } from "./workspaceTasks/workspaceTasksComposition.js";
import { WorkspaceTasksGlobalMutationGate } from "./workspaceTasks/workspaceTasksGlobalMutationGate.js";
import { WorkspaceTasksWorkspacePathGate } from "./workspaceTasks/workspaceTasksWorkspacePathGate.js";
import { registerWorkspaceTasksRoutes } from "./workspaceTasks/workspaceTasksRoutes.js";
import { registerWorkspaceTasksProxyRoutes } from "./workspaceTasks/workspaceTasksProxyRoutes.js";
import type { HostSpeech } from "./tts/hostSpeech.js";
import type { Project, Workspace } from "./types.js";
import { piWebUiDataDir } from "../config.js";
import type { ActiveAgentProfileDescriptor, SkillCatalogInvalidationRequest, SkillCatalogInvalidationResponse } from "../shared/apiTypes.js";
import { CheckedSettingsAdapter, type CheckedSettingsAdapterContract } from "./skills/checkedSettingsAdapter.js";
import { FileCatalogGenerationStore, type CatalogGenerationStore } from "./skills/skillCatalogGenerationStore.js";
import {
  SkillCatalogInvalidationOutbox,
  type SkillCatalogInvalidationOutboxContract,
  type SkillCatalogInvalidationRecordInspection,
  SkillCatalogReadBlockedError,
} from "./skills/skillCatalogInvalidationOutbox.js";

export interface AppDependencies {
  projects?: ProjectService;
  workspaces?: WorkspaceService;
  machines?: MachineService;
  sessionDaemon?: SessionProxyDaemon;
  agentProfileProvider?: ActiveAgentProfileProvider;
  piWebUiPlugins?: Pick<PiWebUiPluginService, "manifest" | "plugins" | "readAsset">;
  piPackages?: PiPackageService;
  piPackagePlugins?: PiPackagePluginsConfigService;
  /** Gateway-owned durable package mutation outbox. */
  skillCatalogInvalidationOutbox?: SkillCatalogInvalidationOutboxContract;
  /** Shared profile-scoped generation authority backed by PI WEBUI-managed state. */
  catalogGenerationStore?: CatalogGenerationStore;
  checkedSettingsAdapter?: CheckedSettingsAdapterContract;
  piWebUiStatusCache?: PiWebUiStatusCache;
  config?: PiWebUiConfigService;
  /** Shared cross-process config mutation authority; defaults to one shared lazy instance. */
  configMutationCoordinator?: PiWebUiConfigMutationCoordinator;
  /** Gateway speech input settings authority; production pairs it with the shared coordinator. */
  speechInputSettings?: SpeechInputSettingsService;
  /** Gateway-only cloud transcription authority; production pairs it with the shared coordinator. */
  speechInputTranscription?: SpeechInputTranscriptionService;
  /** One fixed task service, registry, file resolver, and mutation coordinator per app. */
  workspaceTasks?: WorkspaceTasksComposition;
  clientDist?: string | false;
  logger?: FastifyServerOptions["logger"];
  /** Maximum accepted HTTP request body size in bytes. */
  bodyLimit?: number;
  /** Gateway host speech service for manual text-to-speech playback. */
  hostSpeech?: HostSpeech;
}

const CATALOG_RECOVERY_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

interface CatalogReadSnapshot {
  profile: ActiveAgentProfileDescriptor;
  cwd: string;
  generation: number;
}

class CatalogReadRequestError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "CatalogReadRequestError";
  }
}

interface LocalProjectRouteOptions {
  config?: Pick<PiWebUiConfigService, "read">;
}

function registerLocalProjectRoutes(app: FastifyInstance, projects: ProjectService, workspaces: WorkspaceService, prefix: string, options: LocalProjectRouteOptions = {}): void {
  app.get(`${prefix}/projects`, async () => projects.list());

  app.post<{ Body: { name?: string; path: string; create?: boolean } }>(`${prefix}/projects`, async (request, reply) => {
    try {
      return await projects.add(request.body);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId`, async (request, reply) => {
    try {
      await projects.close(request.params.projectId);
      return { closed: true };
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.post<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/pin`, async (request, reply) => {
    try {
      return await projects.pin(request.params.projectId);
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.post<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/unpin`, async (request, reply) => {
    try {
      return await projects.unpin(request.params.projectId);
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.post<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/close-tree`, async (request, reply) => {
    try {
      return await projects.closeTree(request.params.projectId);
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.get(`${prefix}/recent-projects`, async (_request, reply) => {
    try {
      return await projects.listRecent();
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.post<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/recent`, async (request, reply) => {
    try {
      return await projects.recordRecent(request.params.projectId);
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.delete<{ Params: { entryId: string } }>(`${prefix}/recent-projects/:entryId`, async (request, reply) => {
    try {
      return await projects.removeRecent(request.params.entryId);
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });

  app.get<{ Querystring: { q?: string } }>(`${prefix}/project-directories`, async (request, reply) => {
    try {
      return await listDirectorySuggestions(request.query.q ?? "");
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/workspaces`, async (request, reply) => {
    try {
      const project = await projects.requireProject(request.params.projectId);
      return await listWorkspacesWithEffectiveConfig(project, workspaces, options.config);
    } catch (error) {
      return sendProjectRouteError(reply, error);
    }
  });
}

function sendProjectRouteError(reply: FastifyReply, error: unknown): FastifyReply {
  // Only unknown project ids answer 404. Genuine store or workspace failures
  // (git, filesystem) answer 500 so clients can distinguish them. The wider
  // resolveWorkspaceContext consumers (git, workspace explorer, terminal, and
  // workspace deletion routes) deliberately keep their own catch-all mapping
  // instead of this instanceof split, so the asymmetry is not an oversight.
  const status = error instanceof ProjectNotFoundError ? 404 : 500;
  return reply.code(status).send({ error: error instanceof Error ? error.message : String(error) });
}

async function listWorkspacesWithEffectiveConfig(project: Project, workspaces: WorkspaceService, config?: Pick<PiWebUiConfigService, "read">): Promise<Workspace[]> {
  const [workspaceList, effectiveConfig] = await Promise.all([
    workspaces.list(project),
    workspaceEffectiveConfig(project.path, config),
  ]);
  return workspaceList.map((workspace) => ({ ...workspace, effectiveConfig }));
}

async function workspaceEffectiveConfig(projectPath: string, config?: Pick<PiWebUiConfigService, "read">): Promise<NonNullable<Workspace["effectiveConfig"]>> {
  const globalConfig = config === undefined ? {} : (await config.read()).effectiveConfig;
  return { uploads: await loadEffectiveProjectUploadsConfig(projectPath, globalConfig) };
}

interface LocalFileSuggestionRouteOptions {
  config?: Pick<PiWebUiConfigService, "read">;
}

function registerLocalFileSuggestionRoutes(app: FastifyInstance, projects: ProjectService, workspaces: WorkspaceService, prefix: string, options: LocalFileSuggestionRouteOptions = {}): void {
  app.get<{ Querystring: { cwd?: string; q?: string; kind?: "tracked" | "untracked" | "other"; mode?: "file" | "path"; scope?: "tracked" | "all" } }>(`${prefix}/files`, async (request, reply) => {
    if (request.query.cwd === undefined || request.query.cwd === "") return reply.code(400).send({ error: "cwd query parameter is required" });
    try {
      const cwd = normalizeRequestCwd(request.query.cwd);
      const query = request.query.q ?? "";
      const pathAccess = isAbsoluteishFileSuggestionQuery(query) ? await pathAccessForCwd(cwd, projects, workspaces, options.config) : undefined;
      if (request.query.mode === "path") return await listPathSuggestions(cwd, query, pathAccess);
      return await listFileSuggestions(cwd, query, { kind: request.query.kind, scope: request.query.scope, pathAccess });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });
}

async function readEffectiveConfig(config: Pick<PiWebUiConfigService, "read">) {
  return (await config.read()).effectiveConfig;
}

function invalidatePiWebUiStatusOnWrite(config: PiWebUiConfigService, statusCache: Pick<PiWebUiStatusCache, "invalidate">): PiWebUiConfigService {
  return {
    read: () => config.read(),
    write: async (nextConfig) => {
      const response = await config.write(nextConfig);
      statusCache.invalidate();
      return response;
    },
    update: async (mutate) => {
      const response = await config.update(mutate);
      statusCache.invalidate();
      return response;
    },
  };
}

async function withProfileDependency<T>(reply: FastifyReply, operation: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof ActiveAgentProfileAccessError)) throw error;
    return reply.code(503).send({ error: error.message });
  }
}

function isApiPath(requestUrl: string): boolean {
  return requestUrl === "/api" || requestUrl.startsWith("/api/") || requestUrl.startsWith("/api?");
}

/**
 * One lazy shared config mutation authority per app. When `injected` is
 * supplied, that exact instance is returned unchanged, so the generic config
 * service and the speech settings service receive the identical object rather
 * than one of them wrapping it in a forwarding facade. Otherwise the real
 * coordinator is created on first use against `pinnedEnv` (frozen from
 * `process.env` when omitted, the same startup moment `src/server/index.ts`
 * freezes its snapshot), so a live process.env change cannot move the
 * coordinated paths away from the frozen startup snapshot and apps that
 * never touch coordinated paths create no filesystem state.
 */
export function sharedConfigMutationCoordinator(
  injected: PiWebUiConfigMutationCoordinator | undefined,
  pinnedEnv: NodeJS.ProcessEnv = Object.freeze({ ...process.env }),
): PiWebUiConfigMutationCoordinator {
  if (injected !== undefined) return injected;
  let created: PiWebUiConfigMutationCoordinator | undefined;
  const resolve = (): PiWebUiConfigMutationCoordinator => {
    created ??= createPiWebUiConfigMutationCoordinator({ config: { env: pinnedEnv } });
    return created;
  };
  return {
    read: () => resolve().read(),
    mutate: (mutate, mutationOptions) => resolve().mutate(mutate, mutationOptions),
  };
}

/**
 * The production gateway composition: exactly one shared lazy coordinator,
 * pinned to the frozen startup environment, handed to both the file-backed
 * generic config service and (through `AppDependencies.configMutationCoordinator`)
 * the speech settings service, so the normal startup path can never silently
 * own a second mutation authority.
 */
export function createGatewayConfigComposition(
  env: NodeJS.ProcessEnv,
  injectedCoordinator?: PiWebUiConfigMutationCoordinator,
): { coordinator: PiWebUiConfigMutationCoordinator; config: PiWebUiConfigService } {
  const coordinator = injectedCoordinator ?? sharedConfigMutationCoordinator(undefined, env);
  return { coordinator, config: createFilePiWebUiConfigService({ env }, coordinator) };
}

function createCatalogReadGate(
  profiles: ActiveAgentProfileProvider,
  outbox: SkillCatalogInvalidationOutboxContract,
  generations: CatalogGenerationStore,
): SessionProxyCatalogReadGate {
  return {
    prepare: async (requestedCwd): Promise<CatalogReadSnapshot> => {
      let cwd: string;
      try {
        cwd = normalizeRequestCwd(requestedCwd);
      } catch (error) {
        throw new CatalogReadRequestError(error instanceof Error ? error.message : String(error));
      }
      const profile = structuredClone(await requireActiveAgentProfile(profiles));
      await drainApplicableInvalidations(profile, cwd, outbox);
      const generation = await generations.current(profile);
      return { profile, cwd, generation };
    },
    verify: async (value): Promise<void> => {
      if (!isCatalogReadSnapshot(value)) throw new Error("Catalog read snapshot is invalid");
      const currentProfile = await requireActiveAgentProfile(profiles);
      if (!sameAgentProfile(currentProfile, value.profile)) {
        throw new SkillCatalogReadBlockedError(undefined, false, "The active agent profile changed while the catalog was loading.");
      }
      await assertNoApplicableInvalidations(value.profile, value.cwd, outbox);
      const generation = await generations.current(value.profile);
      if (generation !== value.generation) {
        throw new SkillCatalogReadBlockedError(undefined, false, "The skill catalog changed while the catalog was loading.");
      }
      await outbox.withCatalogReadPublication(async () => {
        await assertNoApplicableInvalidations(value.profile, value.cwd, outbox);
        const finalGeneration = await generations.current(value.profile);
        if (finalGeneration !== value.generation) {
          throw new SkillCatalogReadBlockedError(undefined, false, "The skill catalog changed while the catalog was loading.");
        }
      });
    },
  };
}

async function drainApplicableInvalidations(
  profile: ActiveAgentProfileDescriptor,
  cwd: string,
  outbox: SkillCatalogInvalidationOutboxContract,
): Promise<void> {
  const before = await outbox.listMutations(profile);
  if (!before.some((record) => isBlockingInvalidation(record) && appliesToWorkspace(record, cwd))) return;
  try {
    await outbox.drain(profile, { cwd });
  } catch {
    // Re-read durable state below: if acknowledgement is still pending, callers
    // must receive the typed retryable catalog barrier rather than a transport error.
  }
  await assertNoApplicableInvalidations(profile, cwd, outbox);
}

async function assertNoApplicableInvalidations(
  profile: ActiveAgentProfileDescriptor,
  cwd: string,
  outbox: SkillCatalogInvalidationOutboxContract,
): Promise<void> {
  const pending = (await outbox.listMutations(profile))
    .filter((record) => isBlockingInvalidation(record) && appliesToWorkspace(record, cwd));
  if (pending.length === 0) return;
  const unresolved = pending.find((record) => record.state === "UNKNOWN_COMMITTED") ?? pending[0];
  if (unresolved === undefined) return;
  throw new SkillCatalogReadBlockedError(unresolved.mutationId, unresolved.state === "UNKNOWN_COMMITTED");
}

function isBlockingInvalidation(record: SkillCatalogInvalidationRecordInspection): boolean {
  return record.state === "INVOKING" || record.state === "FLUSHED" || record.state === "UNKNOWN_COMMITTED";
}

function appliesToWorkspace(record: SkillCatalogInvalidationRecordInspection, cwd: string): boolean {
  return record.configurationScope === "global" || record.cwd === cwd;
}

function isCatalogReadSnapshot(value: unknown): value is CatalogReadSnapshot {
  return typeof value === "object" && value !== null
    && Reflect.get(value, "profile") !== undefined
    && typeof Reflect.get(value, "cwd") === "string"
    && typeof Reflect.get(value, "generation") === "number";
}

function sameAgentProfile(left: ActiveAgentProfileDescriptor, right: ActiveAgentProfileDescriptor): boolean {
  return left.revision === right.revision
    && left.command === right.command
    && left.dir === right.dir
    && left.sessionDirEnvKeys.length === right.sessionDirEnvKeys.length
    && left.sessionDirEnvKeys.every((key, index) => key === right.sessionDirEnvKeys[index]);
}

function createLeasedProfileProvider(source: ActiveAgentProfileProvider): {
  provider: ActiveAgentProfileProvider;
  withProfile<T>(profile: ActiveAgentProfileDescriptor, operation: () => Promise<T>): Promise<T>;
} {
  let leased: ActiveAgentProfileDescriptor | undefined;
  let tail: Promise<void> = Promise.resolve();
  const provider: ActiveAgentProfileProvider = {
    getActiveAgentProfile: async () => {
      if (leased !== undefined) {
        const profile = leased;
        leased = undefined;
        return { status: "available", profile };
      }
      return await source.getActiveAgentProfile();
    },
  };
  return {
    provider,
    withProfile: async (profile, operation) => {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolvePromise) => { release = resolvePromise; });
      await previous.catch(() => undefined);
      leased = structuredClone(profile);
      try {
        return await operation();
      } finally {
        leased = undefined;
        release();
      }
    },
  };
}

function gatePiPackageService(
  service: PiPackageService,
  gate: SessionProxyCatalogReadGate,
  withProfile: <T>(profile: ActiveAgentProfileDescriptor, operation: () => Promise<T>) => Promise<T>,
): PiPackageService {
  return {
    list: async (cwd) => {
      const snapshot = await gate.prepare(cwd);
      return await withProfile(getCatalogReadProfile(snapshot), async () => {
        const result = await service.list(cwd);
        await gate.verify(snapshot);
        return result;
      });
    },
    install: (cwd, source) => service.install(cwd, source),
    remove: (cwd, source, scope) => service.remove(cwd, source, scope),
    update: (cwd, source) => service.update(cwd, source),
  };
}

function gatePiPackagePluginsService(
  service: PiPackagePluginsConfigService,
  gate: SessionProxyCatalogReadGate,
  withProfile: <T>(profile: ActiveAgentProfileDescriptor, operation: () => Promise<T>) => Promise<T>,
): PiPackagePluginsConfigService {
  return {
    list: async (cwd) => {
      const snapshot = await gate.prepare(cwd);
      return await withProfile(getCatalogReadProfile(snapshot), async () => {
        const result = await service.list(cwd);
        await gate.verify(snapshot);
        return result;
      });
    },
    mutate: (request) => service.mutate(request),
  };
}

function getCatalogReadProfile(snapshot: unknown): ActiveAgentProfileDescriptor {
  if (!isCatalogReadSnapshot(snapshot)) throw new Error("Catalog read snapshot is invalid");
  return snapshot.profile;
}

async function acknowledgeCatalogMutation(
  daemon: SessionProxyDaemon,
  request: SkillCatalogInvalidationRequest,
): Promise<SkillCatalogInvalidationResponse> {
  if (daemon.acknowledgeSkillCatalogMutation !== undefined) return await daemon.acknowledgeSkillCatalogMutation(request);
  const response = await daemon.request("POST", "/skills/catalog-generation", request);
  let value: unknown;
  try {
    value = response.body === "" ? undefined : JSON.parse(response.body);
  } catch {
    throw new SessionDaemonCatalogInvalidationError("session daemon catalog invalidation response was not valid JSON", { statusCode: response.statusCode });
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    const detail = isRecord(value) ? value : {};
    throw new SessionDaemonCatalogInvalidationError(
      typeof detail["error"] === "string" ? detail["error"] : `session daemon catalog invalidation request returned HTTP ${String(response.statusCode)}`,
      {
        statusCode: response.statusCode,
        ...(typeof detail["code"] === "string" ? { code: detail["code"] } : {}),
        mutationId: typeof detail["mutationId"] === "string" ? detail["mutationId"] : request.mutationId,
        ...(typeof detail["retryable"] === "boolean" ? { retryable: detail["retryable"] } : {}),
      },
    );
  }
  if (!isRecord(value) || value["mutationId"] !== request.mutationId) throw new Error("session daemon catalog invalidation response was invalid");
  if (value["acknowledged"] === true
    && typeof value["catalogGeneration"] === "number"
        && Number.isSafeInteger(value["catalogGeneration"])) {
    return {
      acknowledged: true,
      mutationId: request.mutationId,
      catalogGeneration: value["catalogGeneration"],
    };
  }
  if (value["acknowledged"] === false
    && value["pending"] === true
    && value["retryable"] === true
    && value["code"] === "SKILLS_CATALOG_MUTATION_PENDING") {
    return {
      acknowledged: false,
      mutationId: request.mutationId,
      pending: true,
      retryable: true,
      code: "SKILLS_CATALOG_MUTATION_PENDING",
    };
  }
  throw new Error("session daemon catalog invalidation response was invalid");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function buildApp(deps: AppDependencies = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger ?? true,
    ...sessionRouteFastifyOptions,
    ...(deps.bodyLimit === undefined ? {} : { bodyLimit: deps.bodyLimit }),
  });
  // Vite proxies development API requests here, while production and machine-scoped
  // API requests already terminate here, so this is the shared HTTP edge.
  await app.register(fastifyCompress, {
    globalCompression: true,
    globalDecompression: false,
    threshold: 1024,
  });
  await app.register(fastifyWebsocket);

  const projects = deps.projects ?? new ProjectService(new ProjectStore());
  const workspaces = deps.workspaces ?? new WorkspaceService();
  // One shared config mutation authority for the app: the generic config
  // service and the speech settings service must never coordinate against
  // different coordinators. An injected coordinator is used exactly as-is;
  // otherwise construction stays lazy behind the shared instance so apps
  // that never touch coordinated paths (including injected test apps)
  // create no filesystem state in the real data directory.
  const configMutationCoordinator = sharedConfigMutationCoordinator(deps.configMutationCoordinator);
  const configService = deps.config ?? createFilePiWebUiConfigService(undefined, configMutationCoordinator);
  const allowedOrigins = [...((await configService.read()).effectiveConfig.allowedOrigins ?? [])];
  registerBrowserOriginGuard(app, allowedOrigins);
  const workspaceTasks = deps.workspaceTasks ?? createWorkspaceTasksComposition({
    configMutationCoordinator,
    projects,
    workspaces,
  });
  const workspaceTasksGlobalMutationGate = new WorkspaceTasksGlobalMutationGate(workspaceTasks.registry);
  const workspaceTasksWorkspacePathGate = new WorkspaceTasksWorkspacePathGate(workspaceTasks.registry, workspaceTasks.workspaceMutations);
  const readConfig = () => readEffectiveConfig(configService);
  const sessionDaemon = deps.sessionDaemon ?? new SessionDaemonClient();
  let sessionDaemonConnected = false;
  const agentProfileProvider = deps.agentProfileProvider ?? new SessionDaemonActiveAgentProfileProvider(sessionDaemon);
  const catalogProfileProvider = agentProfileProvider;
  const checkedSettingsAdapter = deps.checkedSettingsAdapter ?? new CheckedSettingsAdapter();
  // The package service owns and checks the SettingsManager flush inside mutate.
  // The outbox uses this adapter for fresh durable evidence observations.
  const settingsObservationAdapter = {
    flushChecked: () => Promise.resolve(),
    observeChecked: (scope: "global" | "project", cwd: string, agentDir: string) => checkedSettingsAdapter.observeChecked(scope, cwd, agentDir),
  };
  const catalogGenerationStore = deps.catalogGenerationStore ?? new FileCatalogGenerationStore({
    dataDir: piWebUiDataDir(),
    checkedSettingsAdapter,
  });
  const catalogOutbox = deps.skillCatalogInvalidationOutbox ?? new SkillCatalogInvalidationOutbox({
    dataDir: piWebUiDataDir(),
    checkedSettingsAdapter: settingsObservationAdapter,
    acknowledge: async (request) => {
      try {
        return await acknowledgeCatalogMutation(sessionDaemon, request);
      } catch (error) {
        if (!isRecord(error) || typeof error["statusCode"] !== "number") sessionDaemonConnected = false;
        throw error;
      }
    },
  });
  const catalogReadGate = createCatalogReadGate(catalogProfileProvider, catalogOutbox, catalogGenerationStore);
  let catalogRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let catalogRecoveryAttempt = 0;
  let catalogRecoveryRunning = false;
  let catalogRecoveryDisposed = false;
  const clearCatalogRecoveryTimer = (): void => {
    if (catalogRecoveryTimer === undefined) return;
    clearTimeout(catalogRecoveryTimer);
    catalogRecoveryTimer = undefined;
  };
  const scheduleCatalogRecovery = (): void => {
    if (catalogRecoveryDisposed || catalogRecoveryTimer !== undefined) return;
    const attempt = Math.min(catalogRecoveryAttempt, CATALOG_RECOVERY_RETRY_DELAYS_MS.length - 1);
    const delayMs = CATALOG_RECOVERY_RETRY_DELAYS_MS[attempt] ?? 30_000;
    catalogRecoveryAttempt = Math.min(attempt + 1, CATALOG_RECOVERY_RETRY_DELAYS_MS.length - 1);
    const timer = setTimeout(() => {
      catalogRecoveryTimer = undefined;
      void runCatalogRecovery();
    }, delayMs);
    timer.unref();
    catalogRecoveryTimer = timer;
  };
  const runCatalogRecovery = async (): Promise<void> => {
    if (catalogRecoveryDisposed || catalogRecoveryRunning) return;
    catalogRecoveryRunning = true;
    try {
      if (!await catalogOutbox.hasUnresolvedMutations()) {
        catalogRecoveryAttempt = 0;
        clearCatalogRecoveryTimer();
        return;
      }
      const recoveryProfile = await requireActiveAgentProfile(agentProfileProvider);
      await catalogOutbox.drain(recoveryProfile);
      catalogRecoveryAttempt = 0;
      clearCatalogRecoveryTimer();
    } catch (error) {
      app.log.warn({ err: error }, "failed to recover skill catalog invalidations");
      scheduleCatalogRecovery();
    } finally {
      catalogRecoveryRunning = false;
    }
  };
  let packageMutationTail: Promise<void> = Promise.resolve();
  const packageMutationCoordinator: PiPackageMutationCoordinator = {
    executeMutation: async ({ identity, prepare, mutate }) => {
      const previous = packageMutationTail;
      let release!: () => void;
      packageMutationTail = new Promise<void>((resolvePromise) => { release = resolvePromise; });
      await previous.catch(() => undefined);
      try {
        const prepared = await prepare();
        return await catalogOutbox.executeMutation({
          identity: { ...identity, mutationId: randomUUID() },
          mutate: () => mutate(prepared),
        });
      } finally {
        release();
      }
    },
  };
  void runCatalogRecovery();
  const piWebUiPlugins = deps.piWebUiPlugins ?? new PiWebUiPluginService({
    configProvider: readConfig,
    agentDirProvider: async () => (await requireActiveAgentProfile(agentProfileProvider)).dir,
  });
  const catalogProfileLease = createLeasedProfileProvider(catalogProfileProvider);
  const piPackages = deps.piPackages ?? createActiveProfilePiPackageService(catalogProfileLease.provider, packageMutationCoordinator);
  const piPackagePlugins = deps.piPackagePlugins ?? createActiveProfilePiPackagePluginsConfigService(catalogProfileLease.provider, packageMutationCoordinator);
  const gatedPiPackages = gatePiPackageService(piPackages, catalogReadGate, (profile, operation) => catalogProfileLease.withProfile(profile, operation));
  const gatedPiPackagePlugins = gatePiPackagePluginsService(piPackagePlugins, catalogReadGate, (profile, operation) => catalogProfileLease.withProfile(profile, operation));
  const piWebUiStatusCache = deps.piWebUiStatusCache ?? createPiWebUiStatusCache(
    async ({ force }) => {
      const activeAgentProfile = await agentProfileProvider.getActiveAgentProfile();
      return getPiWebUiStatus(sessionDaemon, {
        forceReleaseCheck: force,
        ...(activeAgentProfile.status === "available" ? { activeAgentProfile: activeAgentProfile.profile } : {}),
      });
    },
    { onError: (error) => { app.log.warn({ err: error }, "failed to refresh PI WEBUI status cache"); } },
  );
  const machines = deps.machines ?? new MachineService(undefined, {
    localRuntime: () => getPiWebUiRuntime(sessionDaemon),
  });
  const hostSpeech = deps.hostSpeech ?? new HostSpeechService(new SpeechDispatcherAdapter());

  app.get("/pi-webui-plugins/manifest.json", async (_request, reply) => withProfileDependency(reply, () => piWebUiPlugins.manifest()));

  app.get<{ Params: { pluginId: string; "*": string } }>("/pi-webui-plugins/:pluginId/*", async (request, reply) => {
    if (await proxyMachinePluginAsset(machines, request.params.pluginId, request.params["*"], request.url, reply)) return;

    return withProfileDependency(reply, async () => {
      const asset = await piWebUiPlugins.readAsset(request.params.pluginId, request.params["*"]);
      if (asset === undefined) return reply.code(404).send({ error: "Plugin asset not found" });
      return reply.type(asset.contentType).send(asset.content);
    });
  });

  app.get<{ Querystring: { refresh?: string } }>("/api/pi-webui/status", async (request) => request.query.refresh === "1"
    ? piWebUiStatusCache.refresh({ force: true })
    : piWebUiStatusCache.get());
  app.get("/api/pi-webui/version", async () => {
    const activeAgentProfile = await agentProfileProvider.getActiveAgentProfile();
    return getPiWebUiVersionStatus(sessionDaemon, activeAgentProfile.status === "available" ? { activeAgentProfile: activeAgentProfile.profile } : {});
  });
  app.get("/api/pi-webui/runtime", async () => getPiWebUiRuntime(sessionDaemon));
  app.get("/api/plugins", async (_request, reply) => withProfileDependency(reply, () => piWebUiPlugins.plugins()));
  app.get("/api/machines/local/plugins", async (_request, reply) => withProfileDependency(reply, () => piWebUiPlugins.plugins()));
  registerPiPackageRoutes(app, gatedPiPackages);
  registerPiPackageRoutes(app, gatedPiPackages, "/api/machines/local");
  registerPiPackagePluginsConfigRoutes(app, gatedPiPackagePlugins);
  registerPiPackagePluginsConfigRoutes(app, gatedPiPackagePlugins, "/api/machines/local");
  const invalidatingConfigService = invalidatePiWebUiStatusOnWrite(configService, piWebUiStatusCache);
  const guardedConfigService = workspaceTasksGlobalMutationGate.decorate(invalidatingConfigService);
  registerConfigRoutes(app, guardedConfigService);
  registerLocalMachineConfigRoutes(app, guardedConfigService);

  const speechInputSettingsService = deps.speechInputSettings ?? createSpeechInputSettingsService({
    coordinator: configMutationCoordinator,
    onCommitted: () => {
      piWebUiStatusCache.invalidate();
    },
  });
  registerSpeechInputSettingsRoutes(app, speechInputSettingsService);
  const speechInputTranscriptionService = deps.speechInputTranscription ?? createSpeechTranscriptionService({
    coordinator: configMutationCoordinator,
  });
  registerSpeechInputTranscriptionRoutes(app, speechInputTranscriptionService);
  registerSpeechInputPolishingGatewayRoute(app, sessionDaemon);

  registerMemoryRoutes(app, agentProfileProvider, "/api");
  registerMemoryRoutes(app, agentProfileProvider, "/api/machines/local");

  registerLearnedSkillsRoutes(app, agentProfileProvider, "/api");
  registerLearnedSkillsRoutes(app, agentProfileProvider, "/api/machines/local");

  registerMachineRoutes(app, machines);
  registerMachinePluginProxyRoutes(app, machines);

  registerLocalProjectRoutes(app, projects, workspaces, "/api", { config: configService });
  registerLocalProjectRoutes(app, projects, workspaces, "/api/machines/local", { config: configService });

  const onSessionDaemonConnected = (): void => {
    if (sessionDaemonConnected) return;
    sessionDaemonConnected = true;
    void runCatalogRecovery();
  };
  const sessionProxyOptions = {
    catalogReadGate,
    onSessionDaemonConnected,
    onSessionDaemonUnavailable: () => { sessionDaemonConnected = false; },
  };
  registerSessionProxyRoutes(app, sessionDaemon, "/api", sessionProxyOptions);
  registerSessionProxyRoutes(app, sessionDaemon, "/api/machines/local", sessionProxyOptions);
  registerSessionArtifactRoutes(app, projects, workspaces, sessionDaemon, configService, ["/api", "/api/machines/local"]);
  registerWorkspaceExplorerRoutes(app, projects, workspaces, "/api", { config: configService, taskPathGate: workspaceTasksWorkspacePathGate, taskFiles: workspaceTasks.workspaceFiles });
  registerWorkspaceExplorerRoutes(app, projects, workspaces, "/api/machines/local", { config: configService, taskPathGate: workspaceTasksWorkspacePathGate, taskFiles: workspaceTasks.workspaceFiles });
  registerWorkspaceTasksRoutes(app, workspaceTasks.service, "/api");
  registerWorkspaceTasksRoutes(app, workspaceTasks.service, "/api/machines/local");
  registerGitRoutes(app, projects, workspaces);
  registerGitRoutes(app, projects, workspaces, "/api/machines/local");
  registerTerminalProxyRoutes(app, projects, workspaces, sessionDaemon);
  registerTerminalProxyRoutes(app, projects, workspaces, sessionDaemon, "/api/machines/local");
  registerWorkspaceDeletionRoutes(app, projects, workspaces, sessionDaemon);
  registerWorkspaceDeletionRoutes(app, projects, workspaces, sessionDaemon, "/api/machines/local");

  registerSystemInfoRoutes(app, "/api/pi-webui", { piWebUiRuntime: () => getPiWebUiRuntime(sessionDaemon) });
  registerSystemInfoRoutes(app, "/api/machines/local/pi-webui", { piWebUiRuntime: () => getPiWebUiRuntime(sessionDaemon) });

  registerLocalFileSuggestionRoutes(app, projects, workspaces, "/api", { config: configService });
  registerLocalFileSuggestionRoutes(app, projects, workspaces, "/api/machines/local", { config: configService });

  registerTtsRoutes(app, hostSpeech);
  app.addHook("onClose", () => {
    catalogRecoveryDisposed = true;
    clearCatalogRecoveryTimer();
    catalogOutbox.dispose();
    return hostSpeech.close();
  });

  registerWorkspaceTasksProxyRoutes(app, machines);
  registerMachineProxyRoutes(app, machines);

  const packagedClientDist = join(dirname(fileURLToPath(import.meta.url)), "..", "client");
  const clientDist = deps.clientDist ?? (existsSync(packagedClientDist) ? packagedClientDist : join(process.cwd(), "dist", "client"));
  if (clientDist !== false && existsSync(clientDist)) {
    await app.register(fastifyStatic, { root: clientDist });
    app.setNotFoundHandler((request, reply) => {
      if (isApiPath(request.url)) return reply.code(404).send({ error: "API route not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
