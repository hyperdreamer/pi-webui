#!/usr/bin/env node
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { WorkspaceActivityService } from "./activity/workspaceActivityService.js";
import { registerWorkspaceActivityRoutes } from "./activity/workspaceActivityRoutes.js";
import { SessionEventHub } from "./realtime/sessionEventHub.js";
import { AuthService } from "./sessions/authService.js";
import { registerAuthRoutes } from "./sessions/authRoutes.js";
import { ModelsConfigService } from "./models/modelsConfigService.js";
import { registerModelsConfigRoutes } from "./models/modelsConfigRoutes.js";
import { wrapModelCompletion } from "./rateLimits/modelRateLimitAdapters.js";
import { createModelRateLimitOwner } from "./rateLimits/modelRateLimitOwner.js";
import { SkillsConfigService } from "./skills/skillsConfigService.js";
import { CheckedSettingsAdapter } from "./skills/checkedSettingsAdapter.js";
import { FileCatalogGenerationStore } from "./skills/skillCatalogGenerationStore.js";
import { registerSkillsConfigRoutes } from "./skills/skillsConfigRoutes.js";
import { PiSessionService } from "./sessions/piSessionService.js";
import { createPiSessionManagerGateway } from "./sessions/piSessionManagerGateway.js";
import { SessionArchiveStore } from "./sessions/sessionArchiveStore.js";
import { registerSessionRoutes } from "./sessions/sessionRoutes.js";
import { createSessionDaemonApp } from "./sessiond/sessionDaemonApp.js";
import { SessionDefaultsService } from "./sessions/sessionDefaultsService.js";
import { registerSessionDefaultsRoutes } from "./sessions/sessionDefaultsRoutes.js";
import { StarterModelPolicyPreferenceStore } from "./sessions/starterModelPolicyPreferenceStore.js";
import { createModelTierSettingsService } from "./sessions/modelTierSettingsService.js";
import { createUtilityModelSettingsService } from "./sessions/utilityModelSettingsService.js";
import { registerModelTierSettingsRoutes } from "./sessions/modelTierSettingsRoutes.js";
import { registerUtilityModelSettingsRoutes } from "./sessions/utilityModelSettingsRoutes.js";
import { SessionNotificationStore } from "./sessions/sessionNotificationStore.js";
import { FileSessionUnreadPersistence, SessionUnreadStore } from "./sessions/sessionUnreadStore.js";
import { ProjectScopedSpawnTargetResolver } from "./sessions/spawnTargetResolver.js";
import { ProjectService } from "./projects/projectService.js";
import { ProjectStore } from "./storage/projectStore.js";
import { WorkspaceService } from "./workspaces/workspaceService.js";
import { sessiondSocketPath } from "../sessiond/config.js";
import { sessiondListenerConfig, sessiondListenOptions } from "../sessiond/listenerConfig.js";
import { TerminalService } from "./terminals/terminalService.js";
import { registerTerminalRoutes } from "./terminals/terminalRoutes.js";
import { getPiWebUiRuntimeComponent } from "./piWebUiStatus.js";
import { SESSIOND_RUNTIME_CAPABILITIES } from "../shared/capabilities.js";
import { agentSessionDirEnvKeys, effectivePiWebUiConfig, loadPiWebUiConfig, maxUploadBytes, piWebUiDataDir } from "../config.js";
import { createPiWebUiConfigMutationCoordinator } from "../configMutationCoordinator.js";
import { createConfigMutationWriters } from "./sessiond/configMutationWriters.js";
import { createActiveAgentProfileDescriptor } from "../sessiond/activeAgentProfile.js";
import { runSessionDaemonStartup } from "./sessiond/sessionDaemonStartup.js";
import { resolveSkillsGitHubToken } from "./sessiond/skillsGithubToken.js";
import { runtimeThinkingLevels } from "./sessions/modelTierRegistry.js";
import { createUtilityModelResolver } from "./sessions/utilityModelResolver.js";
import { createSpeechInputPolishingService } from "./speechInput/speechInputPolishingService.js";
import { registerSpeechInputPolishingRoutes } from "./speechInput/speechInputPolishingRoutes.js";
import { ProjectUsageService } from "./usage/projectUsageService.js";
import { ProjectUsageSessionHeaderSource } from "./usage/projectUsageSessionHeaders.js";
import { SessionUsageCacheStore } from "./usage/sessionUsageCacheStore.js";
import { registerProjectUsageRoutes } from "./usage/projectUsageRoutes.js";

const daemonEnvironment: NodeJS.ProcessEnv = Object.freeze({ ...process.env });
const configMutationCoordinator = createPiWebUiConfigMutationCoordinator({ config: { env: daemonEnvironment } });
const configMutationWriters = createConfigMutationWriters(configMutationCoordinator);
const { config } = effectivePiWebUiConfig({ env: daemonEnvironment });
const activeAgentProfile = createActiveAgentProfileDescriptor({
  command: config.agent.command,
  dir: config.agent.dir,
  sessionDirEnvKeys: agentSessionDirEnvKeys(config.agent.command),
});
const app = await createSessionDaemonApp({ allowedOrigins: config.allowedOrigins ?? [], logger: true, bodyLimit: maxUploadBytes(daemonEnvironment, config) });

await runSessionDaemonStartup({
  logger: app.log,
  async createRuntime() {
    const sessiondListener = sessiondListenerConfig(loadPiWebUiConfig({ env: daemonEnvironment }).config.sessiond, daemonEnvironment);
    const eventHub = new SessionEventHub();
    const notificationStore = new SessionNotificationStore();
    const unreadStore = new SessionUnreadStore({
      persistence: new FileSessionUnreadPersistence(),
      onPersistenceError(operation, error) {
        app.log.error({ err: error, operation }, "session unread persistence failed");
      },
    });
    await unreadStore.load();
    const workspaceActivity = new WorkspaceActivityService(eventHub);
    const auth = await AuthService.create({ agentDir: activeAgentProfile.dir, logger: app.log });
    const rateLimits = createModelRateLimitOwner({ logger: app.log });
    const models = new ModelsConfigService({
      agentDir: activeAgentProfile.dir,
      modelRuntime: auth.runtime,
      rateLimits,
      logger: app.log,
    });
    await models.initialize();
    const githubToken = resolveSkillsGitHubToken(daemonEnvironment);
    const checkedSettingsAdapter = new CheckedSettingsAdapter();
    const catalogGenerationStore = new FileCatalogGenerationStore({
      dataDir: piWebUiDataDir(daemonEnvironment),
      checkedSettingsAdapter,
    });
    const skills = new SkillsConfigService({
      agentDir: activeAgentProfile.dir,
      profileIdentity: activeAgentProfile,
      generationStore: catalogGenerationStore,
      checkedSettingsAdapter,
      ...(githubToken === undefined ? {} : { githubToken }),
    });
    const loadUtilityModelConfig = () => {
      const loaded = loadPiWebUiConfig({ env: daemonEnvironment });
      return {
        ...(loaded.config.utilityModels === undefined ? {} : { utilityModels: loaded.config.utilityModels }),
        ...(loaded.utilityModelsError === undefined ? {} : { utilityModelsError: loaded.utilityModelsError }),
      };
    };
    const utilityModelResolver = createUtilityModelResolver({
      loadConfig: loadUtilityModelConfig,
      modelRuntime: auth.runtime,
      thinkingLevelsForModel: runtimeThinkingLevels,
      logger: app.log,
    });
    const rateLimitsCompletion = wrapModelCompletion(
      rateLimits,
      (model, context, options) => auth.runtime.completeSimple(model, context, options),
    );
    const speechInputPolishing = createSpeechInputPolishingService({
      modelRuntime: { completeSimple: rateLimitsCompletion },
      utilityModelResolver,
    });
    const spawnTargets = config.spawnSessions
      ? new ProjectScopedSpawnTargetResolver({ projects: new ProjectService(new ProjectStore()), workspaces: new WorkspaceService() })
      : undefined;
    const starterModelPolicyPreferenceStore = new StarterModelPolicyPreferenceStore();
    const sessionManagerGatewayOptions = {
      agentDir: activeAgentProfile.dir,
      env: daemonEnvironment,
      sessionDirEnvKeys: activeAgentProfile.sessionDirEnvKeys,
    };
    const sessionManagerGateway = createPiSessionManagerGateway(sessionManagerGatewayOptions);
    const projectUsageSessionHeaders = new ProjectUsageSessionHeaderSource(sessionManagerGatewayOptions);
    const sessions = new PiSessionService(eventHub, {
      modelRuntime: auth.runtime,
      agentDir: activeAgentProfile.dir,
      workspaceActivity,
      logger: app.log,
      utilityModelResolver,
      modelRateLimitOwner: rateLimits,
      ...(spawnTargets === undefined ? {} : { spawnTargets }),
      subsessionsEnabled: spawnTargets !== undefined && config.subsessions,
      notificationStore,
      unreadStore,
      starterModelPolicyPreferenceStore,
      sessionManager: sessionManagerGateway,
    });
    const usageArchiveStore = new SessionArchiveStore();
    const projectUsage = new ProjectUsageService({
      candidates: {
        listHeadersForCwd: (cwd) => projectUsageSessionHeaders.listForCwd(cwd),
        listAllHeaders: () => projectUsageSessionHeaders.listAll(),
        listArchived: async () => (await usageArchiveStore.list()).map((record) => ({
          sessionId: record.sessionId,
          cwd: record.cwd,
          ...(record.archivePath === undefined ? {} : { archivePath: record.archivePath }),
          ...(record.originalPath === undefined ? {} : { originalPath: record.originalPath }),
        })),
      },
      cache: new SessionUsageCacheStore(),
    });
    auth.subscribe((change) => { sessions.applyAuthChange(change); });
    const defaults = new SessionDefaultsService({
      agentDir: activeAgentProfile.dir,
      modelRuntime: auth.runtime,
      starterModelPolicyPreferenceStore,
    });
    const modelTiers = createModelTierSettingsService({
      loadConfig: () => {
        const loaded = loadPiWebUiConfig({ env: daemonEnvironment });
        return {
          ...(loaded.config.modelTiers === undefined ? {} : { modelTiers: loaded.config.modelTiers }),
          ...(loaded.modelTiersError === undefined ? {} : { modelTiersError: loaded.modelTiersError }),
        };
      },
      saveConfig: ({ modelTiers: ladder }) => configMutationWriters.replaceModelTiers(ladder),
      modelRuntime: auth.runtime,
      thinkingLevelsForModel: runtimeThinkingLevels,
    });
    const utilityModels = createUtilityModelSettingsService({
      loadConfig: loadUtilityModelConfig,
      saveConfig: ({ utilityModels: settings }) => configMutationWriters.replaceUtilityModels(settings),
      modelRuntime: auth.runtime,
      thinkingLevelsForModel: runtimeThinkingLevels,
    });
    const terminals = new TerminalService(eventHub, workspaceActivity);
    const runtimeComponent = Object.freeze({
      ...getPiWebUiRuntimeComponent("sessiond", SESSIOND_RUNTIME_CAPABILITIES),
      activeAgentProfile,
      sessiondListener,
    });
    return { eventHub, workspaceActivity, auth, models, rateLimits, skills, sessions, projectUsage, defaults, modelTiers, utilityModels, terminals, unreadStore, activeAgentProfile, runtimeComponent, sessiondListener, speechInputPolishing };
  },
  registerRoutes({ eventHub, workspaceActivity, auth, models, skills, sessions, projectUsage, defaults, modelTiers, utilityModels, terminals, runtimeComponent, speechInputPolishing }) {
    registerWorkspaceActivityRoutes(app, workspaceActivity);
    registerAuthRoutes(app, auth);
    registerModelsConfigRoutes(app, models);
    registerSkillsConfigRoutes(app, skills);
    registerSessionDefaultsRoutes(app, defaults);
    registerModelTierSettingsRoutes(app, modelTiers);
    registerUtilityModelSettingsRoutes(app, utilityModels);
    registerSessionRoutes(app, sessions, eventHub);
    registerProjectUsageRoutes(app, projectUsage);
    registerTerminalRoutes(app, terminals);
    registerSpeechInputPolishingRoutes(app, speechInputPolishing);

    app.get("/health", () => ({
      ok: true,
      activeSessions: sessions.activeCount(),
      checkedAt: new Date().toISOString(),
      version: {
        component: runtimeComponent.component,
        label: runtimeComponent.label,
        ...(runtimeComponent.runtimeVersion === undefined ? {} : { runtimeVersion: runtimeComponent.runtimeVersion }),
        stale: false,
        available: runtimeComponent.available,
      },
    }));

    app.get("/runtime", () => runtimeComponent);
  },
  async listen({ auth, sessions, rateLimits, terminals, unreadStore, sessiondListener }) {
    let shuttingDown = false;
    async function shutdown(signal: NodeJS.Signals): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      app.log.info({ signal }, "shutting down session daemon");
      const attempt = async (operation: string, run: () => void | Promise<void>): Promise<void> => {
        try {
          await run();
        } catch (error: unknown) {
          process.exitCode = 1;
          app.log.error({ err: error, operation }, "session daemon shutdown operation failed");
        }
      };
      await attempt("dispose terminals", () => { terminals.dispose(); });
      await attempt("dispose auth", () => { auth.dispose(); });
      await attempt("dispose sessions", () => sessions.dispose());
      await attempt("dispose model rate limits", () => { rateLimits.dispose(); });
      await attempt("flush session unread state", () => unreadStore.flush());
      await attempt("close server", () => app.close());
    }

    process.once("SIGINT", (signal) => { void shutdown(signal); });
    process.once("SIGTERM", (signal) => { void shutdown(signal); });

    if (sessiondListener.kind === "tcp") {
      await app.listen(sessiondListenOptions(sessiondListener, ""));
    } else {
      const path = sessiondSocketPath();
      await mkdir(dirname(path), { recursive: true });
      await rm(path, { force: true });
      await app.listen(sessiondListenOptions(sessiondListener, path));
      process.on("exit", () => void rm(path, { force: true }));
    }
  },
});
