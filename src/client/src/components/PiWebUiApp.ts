import { LitElement, html, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { keyed } from "lit/directives/keyed.js";
import { customElement, query, state } from "lit/decorators.js";
import { configApi, effectiveWorkspaceUploadFolder, modelTiersApi, projectsApi, sessionsApi, skillsConfigApi, speechInputApi, terminalsApi, workspacesApi, workspaceEffectiveUploadFolder, type GitStatusResponse, type Machine, type MachineHealth, type MachineRuntime, type PiWebUiConfigValues, type PiWebUiShortcutConfig, type Project, type RecentProjectEntry, type SessionCleanupExecuteResponse, type SessionCleanupPreviewResponse, type SessionCleanupRequest, type SessionInfo, type SessionReorderRequest, type SessionTreeNavigateResult, type SessionTreeSummaryChoice, type SpeechInputSettingsResponse, type TerminalCommandRun, type TerminalUiEvent, type Workspace } from "../api";
import { HttpRequestError } from "../api/http";
import type { AppAction } from "../actions";
import { closesActionPaletteAfterRun } from "../actions";
import type { SessionDefaultsResponse, SessionDefaultsUpdate, SessionDefaultsV2Response, StarterModelPolicyPreference } from "../api";
import type { ClientSessionModelPolicyStatus, ExactModelSelection, ModelTier, ModelTierSettingsResponse, ProjectUsageResponse, SessionModelPolicyResponse, SessionModelPolicyUpdate, SessionStatus } from "../../../shared/apiTypes";
import { completeUnownedStarterExactFromActiveTier, evaluateStarterModelPolicyDraft, isDraftReadyToApply, modelPolicyDraftFromPolicy, relinkStarterExactBranch, sameExactSelection, seedModelPolicyDraft, seedStarterModelPolicyDraft, selectDraftExact, selectDraftTier, sessionModelPolicyUpdateFromDraft, starterExactSelection, starterModelPolicyPreferenceFromDraft, updateDraftExactModel, updateDraftExactThinking, type SessionModelPolicyDraft, type StarterModelPolicyEvaluation } from "./sessionModelPolicyDraft";
import { shouldRetainStarterNotice, starterFailureNotice, starterNoticeVisibleText, starterPolicyBlockedNotice, starterPolicyFallbackNotice, type StarterNotice, type StarterNoticeScope } from "./starterNotice";
import { starterStartDecision, type StarterStartDecision } from "./starterPolicyStartDecision";
import { thinkingLevelOptions, type ThinkingLevelOption } from "./thinkingLevelOptions";
import { initialAppState, type AppState, type SessionListFailure } from "../appState";
import { isSessionActive } from "../../../shared/activity";
import { PI_WEBUI_CAPABILITIES, supportsPiWebUiCapability } from "../../../shared/capabilities";
import { SESSION_NOTIFICATION_LIMIT } from "../../../shared/apiTypes";
import { ActivityController } from "../controllers/activityController";
import { AuthController } from "../controllers/authController";
import { FileExplorerController } from "../controllers/fileExplorerController";
import { GitController } from "../controllers/gitController";
import { LearnedSkillsController } from "../controllers/learnedSkillsController";
import { MemoryController } from "../controllers/memoryController";
import { gitUpdateManagerChangeCount } from "../gitUpdateManagerChanges";
import { MachineController, type MachineRefreshOwnership } from "../controllers/machineController";
import { ProjectController } from "../controllers/projectController";
import { ProjectCatalogController } from "../controllers/projectCatalogController";
import { RecentProjectController } from "../controllers/recentProjectController";
import { ProjectActivityOwnershipCoordinator } from "../controllers/projectActivityOwnershipCoordinator";
import { PiWebUiStatusController } from "../controllers/piWebUiStatusController";
import { createProjectManagerSkillController, type ProjectManagerSkillController } from "../controllers/projectManagerSkillController";
import { createSessionGraphAvailabilityController, type SessionGraphAvailabilityController } from "../controllers/sessionGraphAvailabilityController";
import { SessionLinksController, probeSessionLinkUrl, readSessionLinkUrl } from "../controllers/sessionLinksController";
import { SessionController, isClientPendingStartSessionInfo, type StarterModelPolicyConfirmedEvent, type StarterModelPolicySubstitutionEvent } from "../controllers/sessionController";
import { SessionNotificationController } from "../controllers/sessionNotificationController";
import "./SessionNotificationTray";
import { HostSpeechController } from "../controllers/hostSpeechController";
import { resolveAssistantSpeechSource } from "../hostSpeechText";
import { WorkspaceController, canDeleteWorkspace } from "../controllers/workspaceController";
import { WorkspaceTasksController, type WorkspaceTasksControllerDependencies, type WorkspaceTasksSelection } from "../controllers/workspaceTasksController";
import { fileWorkspaceKey } from "../controllers/fileNavigationMemory";
import { emptyMachineNavigationSnapshot, machineNavigationSnapshotFromState, routeFromMachineNavigationSnapshot, SessionStorageMachineNavigationMemory, type MachineNavigationSnapshot, type WorkspaceRouteSurface } from "../controllers/machineNavigationMemory";
import { SessionStorageSessionSelectionMemory } from "../controllers/sessionSelection";
import { SessionStorageTerminalSelectionMemory } from "../controllers/terminalSelection";
import { SessionStorageWorkspaceSelectionMemory } from "../controllers/workspaceSelection";
import { KeyboardShortcutDispatcher } from "../keyboardShortcuts";
import { selectedFeatureTargetKey, selectedMachineId, type SelectedFeatureTarget } from "../controllers/types";
import { browserAppUrlContext } from "../appUrl";
import { resolveTranscriptFilePreviewUrl, transcriptFileLinkContext, type TranscriptFileLinkContext } from "../transcriptFileLinks";
import { StarterModelPolicyPreferenceWriter, type StarterModelPolicyPreferenceWriteScope } from "../controllers/starterModelPolicyPreferenceWriter";
import { ConfirmedStarterModelPolicyPreferenceWriter, type ConfirmedPreferenceWriteContext } from "../controllers/confirmedStarterModelPolicyPreferenceWriter";
import { machineSessionKey } from "../machineKeys";
import { sessionCleanupRequestKey, sessionCleanupUnavailableMessage } from "../sessionCleanupUi";
import { deriveNotificationPresentation, type NotificationPresentation } from "../notificationPresentation";
import { notificationFocusTargetAfterDismiss, notificationAnnouncementLabel, notificationTargetKey, type SessionNotificationAnnouncement, type SessionNotificationTarget } from "../sessionNotifications";
import { sessionLabel } from "../sessionLabels";
import { SessionUnreadController, type SessionUnreadCapabilityState } from "../sessionUnread";
import { BrowserNotificationController, type BrowserNotificationApi, type BrowserNotificationControllerOptions, type BrowserNotificationControllerPort, type BrowserNotificationDocument, type BrowserNotificationPageEvents } from "../browserNotifications/controller";
import { BrowserNotificationCandidates, type BrowserAlertSessionIdentity } from "../browserNotifications/completionCandidates";
import { createBrowserNotificationClaimStore } from "../browserNotifications/claimStore";
import { createBrowserNotificationPreferenceStore, type BrowserNotificationStorage } from "../browserNotifications/preferences";
import { createBrowserNotificationViewerChannel, type BrowserNotificationBroadcastChannel, type BrowserNotificationClock } from "../browserNotifications/viewerQueryChannel";
import { resolveAlertTarget, type BrowserAlertTargetCatalog } from "../browserNotifications/alertTarget";
import type { BrowserNotificationNames } from "../browserNotifications/payload";
import { initialSessionWarningVisibilityState, reconcileSessionWarningVisibility, toggleSessionWarnings } from "../sessionWarningVisibility";
import { SessionNotificationTray, type NotificationSurfaceControl, type NotificationSurfaceFocusIntent } from "./SessionNotificationTray";
import { hasAuthoritativeSessionPersistence as runtimeHasAuthoritativeSessionPersistence } from "../sessionPersistence";
import { RealtimeSocket, type BrowserRealtimeEvent } from "../sessionSocket";
import type { ActivityRailContext, LocalContributionId, PiWebUiPluginRegistration, PluginContributionIdentity, PluginId, PluginMachine, PluginPromptEditor, QualifiedActivityRailContribution, QualifiedContributionId, QualifiedThemeContribution, QualifiedThemePairContribution, QualifiedWorkspacePanelContribution, PluginRuntimeContext, TerminalCommandRunsInternalRuntime, WorkspaceFiles, WorkspaceHost, WorkspaceLabelContext, WorkspaceLabelItem, WorkspacePanelContext, WorkspacePanelTerminal, WorkspaceTasksPanelBridge } from "../plugins/types";
import { isActivityRailItemVisible, visibleActivityRailItems, type ActivityRailDisplayItem, type ReportActivityRailError } from "../plugins/activityRail";
import { CLASSIC_THEME_ID, DEFAULT_THEME_PREFERENCE, applyPiWebUiTheme, findThemePairForTheme, readStoredThemePreference, resolveThemePreference, writeStoredThemePreference, type ThemePreference, type ThemePreferenceResolution } from "../theme";
import { corePlugin } from "../plugins/core";
import { themePackPlugin } from "../plugins/themes";
import { loadExternalPlugins } from "../plugins/external";
import { PluginRegistry, installActivityRailScope, installPluginRuntimeScope, installWorkspacePanelScope } from "../plugins/registry";
import { queryNamespace, readNamespacedString, setNamespacedQueryKey } from "../namespacedQueryArgs";
import { AppShellController } from "../appShell/appShellController";
import { BrowserResumeController } from "../appShell/browserResumeController";
import { SpeechInputSettingsChannel, type SpeechInputSettingsChannelLike } from "../appShell/speechInputSettingsChannel";
import { NavigationSectionsController, type NavigationSection } from "../appShell/navigationState";
import { PanelCollapseController, mainViewClass } from "../appShell/panelCollapseController";
import { PanelResizeController, type PanelResizeConstraints, type ResizablePanelSide } from "../appShell/panelResizeController";
import { readRoute, writeRoute, type AppRoute } from "../route";
import { readSettingsSection, writeSettingsSection, type SettingsSection } from "../settingsRoute";
import { applyActiveShortcutPreferences } from "../shortcutPreferences";
import { createTerminalCommandRunsRuntime } from "../runtime/terminalRuntime";
import { fitTerminalModalBounds, moveTerminalModal, resizeTerminalModal, type TerminalModalBounds, type TerminalModalViewport } from "../terminalModalGeometry";
import { clampTerminalModalFontSize, clampTerminalModalOpacity, readTerminalModalPreferences, writeTerminalModalPreferences } from "../terminalModalPreferences";
import { readWorkspaceTabVisibility, writeWorkspaceTabVisibility } from "../workspaceTabVisibility";
import { isWorkspaceDeletionPending, isWorkspaceDeletionRunPending, latestWorkspaceDeletionRuns, pendingWorkspaceDeletionIds, targetWorkspaceIdForRun, workspaceDeletionRunFilter } from "../workspaceDeletion";
import { computeWindowTitle, createWindowTitleObserver } from "../windowTitle";
import "./MachineList";
import "./ProjectList";
import "./ProjectBrowserDialog";
import "./ProjectStatisticsDialog";
import "./SessionBrowserDialog";
import "./WorkspaceList";
import { unreadSessionCount } from "./SessionList";
import "./SessionCleanupDialog";
import "./SessionHistoryWindow";
import "./SessionTreeNavigator";
import "./ChatView";
import type { ChatView } from "./ChatView";
import "./PromptEditor";
import type { PromptEditor } from "./PromptEditor";
import type { ChatMessageEditDraft } from "./ChatView";
import "./CommandPicker";
import "./ActionPalette";
import "./AuthDialog";
import "./ModelsConfigDialog";
import "./SkillsConfigDialog";
import "./PluginsConfigDialog";
import "./ProjectDialog";
import "./MachineDialog";
import type { MachineDialogSubmit } from "./MachineDialog";
import "./SettingsDialog";
import "./SystemPromptDialog";
import "./WorkspacePanel";
import type { ResolvedWorkspacePanelTab, WorkspacePanelEmptyState } from "./WorkspacePanel";
import "./RecentProjectsPanel";
import "./RecentProjectDialog";
import type { RecentProjectDialog, RecentProjectDialogView } from "./RecentProjectDialog";
import "./TerminalPanel";
import { AppContextBar } from "./appShell/AppContextBar";
import "./appShell/AppMobileMainTabs";
import type { AppMobileMainTab, AppMobileMainTabIcon } from "./appShell/AppMobileMainTabs";
import { shouldShowMachinesSection, type AppNavigationPanel, type NavigationFocusTarget } from "./appShell/AppNavigationPanel";
import "./appShell/AppPanelEdgeControl";
import "./appShell/AppRefreshControl";
import "./ActivityRail";
import type { ActivityRail } from "./ActivityRail";
import "./PluginActivityDialog";
import "./GitUpdateManagerPanel";
import { DEFAULT_RAIL_ORDER, readRailOrder, writeRailOrder, type ReorderableRailItem } from "../activityRailOrder";
import { appStyles } from "./shared";
import { renderBuiltinTabIcon } from "./tabIcons";


const PI_WEBUI_STATUS_REFRESH_MS = 15 * 60 * 1000;
const PI_WEBUI_STATUS_DEFER_MS = 750;
const REMOTE_ROUTE_RESTORE_RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 15_000, 30_000] as const;
const GLOBAL_SHORTCUT_LISTENER_OPTIONS = { capture: true } as const;
const THEME_AUTO_ON_VALUE = "auto:on";
const THEME_AUTO_OFF_VALUE = "auto:off";
const THEME_OPTION_PREFIX = "theme:";
const FILES_ROUTE_NAMESPACE = queryNamespace("core:workspace.files");
const GIT_ROUTE_NAMESPACE = queryNamespace("core:workspace.git");
const TERMINAL_ROUTE_NAMESPACE = queryNamespace("core:workspace.terminal");
const MEMORY_ACTIVITY_RAIL_PLUGIN_ID: PluginId = "workspace-memory";
const MEMORY_ACTIVITY_RAIL_LOCAL_ID: LocalContributionId = "workspace.memory";
const MEMORY_ACTIVITY_RAIL_ID: QualifiedContributionId = "workspace-memory:workspace.memory";
const LEARNED_SKILLS_ACTIVITY_RAIL_PLUGIN_ID: PluginId = "workspace-learned-skills";
const LEARNED_SKILLS_ACTIVITY_RAIL_LOCAL_ID: LocalContributionId = "workspace.learned-skills";
const LEARNED_SKILLS_ACTIVITY_RAIL_ID: QualifiedContributionId = "workspace-learned-skills:workspace.learned-skills";
const WORKSPACE_TASKS_PLUGIN_ID: PluginId = "workspace-tasks";
const WORKSPACE_TASKS_LOCAL_ID: LocalContributionId = "workspace.tasks";
const SESSION_GRAPH_PLUGIN_ID: PluginId = "session-graph";
const SESSION_GRAPH_LOCAL_ID: LocalContributionId = "session.graph";
const MIN_RESIZABLE_CHAT_WIDTH_PX = 320;
const PANEL_EDGE_COLUMNS_WIDTH_PX = 2;
const DESKTOP_SIDE_BY_SIDE_MEDIA_QUERY = "(min-width: 1181px)";
const MODEL_POLICY_EXACT_APPLY_DELAY_MS = 75;
const CONFIRMED_STARTER_MODEL_POLICY_WARNING = "Could not remember this model policy for future sessions.";

interface SessionCleanupDialogState {
  preview?: SessionCleanupPreviewResponse | undefined;
  previewRequest?: SessionCleanupRequest | undefined;
  result?: SessionCleanupExecuteResponse | undefined;
  loading?: boolean | undefined;
  running?: boolean | undefined;
  runningForce?: boolean | undefined;
  forceCleanupResult?: SessionCleanupExecuteResponse | undefined;
  error?: string | undefined;
}

interface SessionHistoryWindowState {
  machineId: string;
  session: SessionInfo;
}

interface TerminalModalPointerInteraction {
  operation: "move" | "resize";
  pointerId: number;
  target: HTMLElement;
  startClientX: number;
  startClientY: number;
  bounds: TerminalModalBounds;
}

interface TerminalModalPointerEvent {
  button: number;
  pointerId: number;
  clientX: number;
  clientY: number;
  currentTarget: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}

interface InternalActivityRailContext extends ActivityRailContext {
  onRefreshMemory: () => void;
  onRefreshLearnedSkills: () => void;
}

interface WorkspaceTasksControllerLike {
  readonly state: WorkspaceTasksController["state"];
  readonly actions: WorkspaceTasksController["actions"];
  observe(enabled: boolean): void;
  dispose(): void;
}

interface InternalWorkspaceTasksPanelContext extends WorkspacePanelContext {
  readonly workspaceTasks: WorkspaceTasksPanelBridge;
}

interface ResolvedActivityRailItem {
  activity: QualifiedActivityRailContribution;
  context: ActivityRailContext;
}

interface ActiveActivityRailItem extends ResolvedActivityRailItem {
  generation: number;
}

interface CapturedActivityRailDialog {
  readonly contributionId: QualifiedContributionId;
  readonly contribution: QualifiedActivityRailContribution;
  readonly generation: number;
  readonly target: SelectedFeatureTarget;
}

interface NotificationSurfaceState {
  focusControl: NotificationSurfaceControl | undefined;
  focusInside: boolean;
}

interface NotificationEnvironmentOperation {
  target: SessionNotificationTarget;
  selectionGeneration: number;
  kind: "checking-health" | "checking-capability";
}

interface NotificationEnvironmentFailure {
  kind: NotificationEnvironmentOperation["kind"];
  message: string;
}

export interface PiWebUiAppDependencies {
  speechInputApi?: Pick<typeof speechInputApi, "settings">;
  createSpeechInputSettingsChannel?: (onRevision: (revision: string) => void) => SpeechInputSettingsChannelLike;
  createWorkspaceTasksController?: (dependencies: WorkspaceTasksControllerDependencies) => WorkspaceTasksControllerLike;
  createBrowserNotificationController?: (options: BrowserNotificationControllerOptions) => BrowserNotificationControllerPort;
}

interface ProjectWorkTarget {
  machineId: string;
  projectId: string;
}

@customElement("pi-webui-app")
export class PiWebUiApp extends LitElement {
  @state() private state: AppState & { projectManagerSkillInstalled?: boolean | undefined } = initialAppState();
  @query("chat-view") private chatView?: ChatView;
  @query("prompt-editor") private promptEditor?: PromptEditor;
  @query("app-navigation-panel") private navigationPanel?: AppNavigationPanel;
  @query("#navigation-panel") private navigationPanelFrame?: HTMLElement;
  @query("#workspace-panel") private workspacePanelFrame?: HTMLElement;
  @query("session-notification-tray") private notificationTray?: SessionNotificationTray;
  @query("activity-rail") private activityRail?: ActivityRail;

  private projectManagerSkill: ProjectManagerSkillController | undefined;
  private sessionGraphAvailability: SessionGraphAvailabilityController | undefined;
  private selectedFeaturesConnected = false;
  private selectedFeatureTargetIdentity: string | undefined;

  private readonly createBrowserNotificationController: (options: BrowserNotificationControllerOptions) => BrowserNotificationControllerPort;
  private browserNotifications: BrowserNotificationControllerPort | undefined;
  private browserNotificationSnapshotAcceptedUnsubscribe: (() => void) | undefined;

  constructor(dependencies: PiWebUiAppDependencies = {}) {
    super();
    this.speechInputSettingsApi = dependencies.speechInputApi ?? speechInputApi;
    this.createSpeechInputSettingsChannel = dependencies.createSpeechInputSettingsChannel
      ?? ((onRevision) => new SpeechInputSettingsChannel(onRevision));
    this.createBrowserNotificationController = dependencies.createBrowserNotificationController
      ?? ((options) => new BrowserNotificationController(options));
    this.workspaceTasks = (dependencies.createWorkspaceTasksController
      ?? ((controllerDependencies) => new WorkspaceTasksController(controllerDependencies)))({
      selectedScope: () => workspaceTasksSelectionFromState(this.state),
      onChange: () => { this.requestUpdate(); },
    });
  }

  private readonly sessionUnread = new SessionUnreadController({
    onChange: (machineId) => {
      if (selectedMachineId(this.state) !== machineId) return;
      this.syncUnreadSessionIds();
      this.syncSelectedSessionReadState();
    },
    onBackgroundError: (operation, machineId, error) => {
      console.warn(`Failed to ${operation} session unread state for ${machineId}`, error);
    },
  });
  @state() private unreadSessionIds: ReadonlySet<string> = this.sessionUnread.unreadSessionIds(selectedMachineId(this.state), this.state.sessions);
  private unreadConnected = false;
  private committedChatIdentity: string | undefined;
  private readyChatIdentity: string | undefined;

  private readonly notifications = new SessionNotificationController(
    () => this.state,
    (patch) => { this.setState(patch); },
    {
      onBackgroundError: (message, error) => { console.warn(message, error); },
      onProjectionChange: () => { this.requestUpdate(); },
      isCheckingEnvironment: (target, selectionGeneration) => {
        const operation = this.notificationEnvironmentOperation;
        return operation?.selectionGeneration === selectionGeneration
          && notificationTargetKey(operation.target) === notificationTargetKey(target);
      },
    },
  );
  private readonly hostSpeech = new HostSpeechController({
    onStateChange: () => {
      if (this.hostSpeechSurfaceVisible()) this.requestUpdate();
    },
  });
  private readonly sessionLinks: SessionLinksController = new SessionLinksController({
    links: (machineId, sessionId, cwd, signal) => sessionsApi.links({ id: sessionId, cwd }, machineId, signal),
    artifactProbe: async (link, maxBytes, options) => {
      const snapshot = this.sessionLinks.snapshot();
      const signal = options?.signal;
      try {
        const locator = await sessionsApi.locator({ id: link.sessionId, cwd: snapshot.sessionCwd }, snapshot.machineId, signal);
        if (locator.sessionId !== link.sessionId) return { ok: false, link, text: "", bytes: 0, truncated: false, error: { code: "session-mismatch" as const, message: "The session identity changed." } };
        return await sessionsApi.artifactProbe(link, snapshot.machineId, locator.cwd, maxBytes, options);
      } catch (error) {
        signal?.throwIfAborted();
        const code = error instanceof HttpRequestError && error.status === 409 ? "session-mismatch" : error instanceof HttpRequestError && error.status === 404 ? "not-found" : "unavailable";
        return { ok: false, link, text: "", bytes: 0, truncated: false, error: { code, message: code === "session-mismatch" ? "The session identity changed." : code === "not-found" ? "The session was not found." : "The session or file service is unavailable." } };
      }
    },
    artifactRead: async (link, bypassCache, signal) => {
      const snapshot = this.sessionLinks.snapshot();
      try {
        const locator = await sessionsApi.locator({ id: link.sessionId, cwd: snapshot.sessionCwd }, snapshot.machineId, signal);
        if (locator.sessionId !== link.sessionId) return { ok: false, link, error: { code: "session-mismatch" as const, message: "The session identity changed." } };
        return await sessionsApi.artifactRead(link, snapshot.machineId, locator.cwd, bypassCache, signal);
      } catch (error) {
        signal?.throwIfAborted();
        const code = error instanceof HttpRequestError && error.status === 409 ? "session-mismatch" : error instanceof HttpRequestError && error.status === 404 ? "not-found" : "unavailable";
        return { ok: false, link, error: { code, message: code === "session-mismatch" ? "The session identity changed." : code === "not-found" ? "The session was not found." : "The session or file service is unavailable." } };
      }
    },
    urlProbe: probeSessionLinkUrl,
    urlRead: readSessionLinkUrl,
  });
  private readonly sessions: SessionController = new SessionController(
    () => this.state,
    (patch) => { this.setState(patch); },
    () => { this.updateUrl(); },
    new SessionStorageSessionSelectionMemory(),
    {
      refreshProjectSessionCatalog: () => this.workspaces.refreshSessionLists(),
      refreshSessionLists: (cwds, machineId, intent) => this.workspaces.refreshSessionLists(cwds, machineId, intent),
      notifications: this.notifications,
      selectedSessionObserver: this.sessionLinks,
      onSelectedSessionReady: ({ machineId, session }) => {
        const target = this.selectedFeatureTarget();
        if (target?.machineId === machineId && target.sessionId === session.id
          && target.workspacePath === session.cwd && target.archived === (session.archived === true)) {
          this.synchronizeSelectedFeatureTarget();
          this.projectManagerSkill?.notifySelectedSessionRuntimeReady();
        }
        void this.commitReadyChatAfterRender(machineId, session);
      },
      replacePromptEditorDraft: async ({ machineId, sessionId, text, restored, unrestorableImageCount }) => {
        await this.updateComplete;
        if (selectedMachineId(this.state) !== machineId || this.state.selectedSession?.id !== sessionId) return;
        if (restored === undefined && unrestorableImageCount === undefined) {
          this.promptEditor?.replaceText(text);
          return;
        }
        this.promptEditor?.replaceDraft({
          text,
          ...(restored === undefined ? {} : { restored }),
          ...(unrestorableImageCount === undefined ? {} : { unrestorableImageCount }),
        });
      },
      onStarterModelPolicyConfirmed: (event) => { this.handleStarterModelPolicyConfirmed(event); },
      onStarterModelPolicySubstitution: (event) => { this.handleStarterModelPolicySubstitution(event); },
    },
  );
  private readonly workspaces: WorkspaceController = new WorkspaceController(
    () => this.state,
    (patch) => { this.setState(patch); },
    () => { this.updateUrl(); },
    this.sessions,
    new SessionStorageWorkspaceSelectionMemory(),
    {
      onForgetProject: (machineId, projectId) => { this.files.forgetScope(machineId, projectId); },
      onBackgroundError: (operation, error) => {
        console.warn(`Failed to ${operation}`, error);
      },
    },
  );
  private readonly projectCatalog: ProjectCatalogController = new ProjectCatalogController(
    () => this.state,
    {
      workspaces: workspacesApi.workspaces,
      applySnapshot: async (snapshot) => {
        await this.workspaces.reconcileProjectCatalog(snapshot);
      },
      captureTopologyRequest: (scope) => this.workspaces.captureProjectCatalogTopologyRequest(scope),
      onBackgroundError: (operation, error) => {
        console.warn(`Failed to ${operation}`, error);
      },
    },
  );
  private readonly projectActivityOwnership = new ProjectActivityOwnershipCoordinator(
    () => this.state,
    (patch) => { this.setState(patch); },
    {
      api: workspacesApi,
      captureTopologyRequest: (scope) => this.workspaces.captureProjectCatalogTopologyRequest(scope),
      onProjectTopology: async (snapshot) => {
        const project = this.state.projects.find((candidate) => (
          candidate.id === snapshot.projectId && candidate.path === snapshot.projectPath
        ));
        if (project === undefined) return;
        await this.workspaces.reconcileProjectCatalog({
          machineId: snapshot.machineId,
          project,
          workspaces: snapshot.workspaces,
          ...(snapshot.topologyRequest === undefined ? {} : { topologyRequest: snapshot.topologyRequest }),
        });
      },
      onError: ({ machineId, projectId, error }) => {
        console.warn(`Failed to discover project activity ownership for ${projectId} on ${machineId}`, error);
      },
    },
  );
  private readonly activity = new ActivityController(
    () => this.state,
    (patch) => { this.setState(patch); },
    { onActivityApplied: (machineId) => { void this.projectActivityOwnership.handleActivityApplied(machineId); } },
  );
  private readonly auth = new AuthController(
    () => this.state,
    (patch) => { this.setState(patch); },
    (status) => { this.sessions.applySessionStatus(status); },
  );
  private readonly projects = new ProjectController(
    () => this.state,
    (patch) => { this.setState(patch); },
    this.workspaces,
    { onProjectsApplied: (machineId) => {
      void this.projectActivityOwnership.handleProjectsApplied(machineId);
      void this.recentProjects.load();
    } },
  );
  private readonly machines = new MachineController(
    () => this.state,
    (patch) => { this.setState(patch); },
    () => { this.updateUrl(); },
    this.projects,
  );
  private readonly piWebUiStatusController = new PiWebUiStatusController(
    () => this.state,
    (patch) => { this.setState(patch); },
    { onRefreshError: (machineId, error) => { console.warn(`Failed to refresh PI WEBUI status for ${machineId}`, error); } },
  );
  private readonly files = new FileExplorerController(
    () => this.state,
    (patch) => { this.setState(patch); },
    () => { this.updateUrl(); },
  );
  private readonly git = new GitController(
    () => this.state,
    (patch) => { this.setState(patch); },
    () => { this.updateUrl(); },
  );
  private readonly memory = new MemoryController(
    () => this.state,
    (patch) => { this.setState(patch); },
  );
  private readonly learnedSkills = new LearnedSkillsController(
    () => this.state,
    (patch) => { this.setState(patch); },
  );
  private readonly workspaceTasks: WorkspaceTasksControllerLike;
  private readonly recentProjects = new RecentProjectController({
    machineId: () => selectedMachineId(this.state),
    onChange: () => { this.requestUpdate(); },
    onBackgroundError: (operation, error) => { console.warn(`Failed to ${operation}`, error); },
  });
  private readonly keyboard = new KeyboardShortcutDispatcher();
  private readonly realtime = new RealtimeSocket();
  private readonly machineRealtimeSockets = new Map<string, RealtimeSocket>();
  private readonly unreadRuntimeRefreshes = new Map<string, Promise<MachineRuntime | undefined>>();
  private readonly activeTerminalIds = new Set<string>();
  private readonly machineNavigation = new SessionStorageMachineNavigationMemory();
  private readonly terminalSelection = new SessionStorageTerminalSelectionMemory();
  private readonly appShell = new AppShellController(this);
  private readonly browserResume = new BrowserResumeController({
    onResumeSignal: () => { this.handleBrowserResumeSignal(); },
    refreshAfterResume: () => this.refreshAfterBrowserResume(),
    onRefreshError: (error) => { console.warn("Failed to refresh after browser resume", error); },
  });
  @state() private speechInputSettings: SpeechInputSettingsResponse | undefined;
  private readonly speechInputSettingsApi: Pick<typeof speechInputApi, "settings">;
  private readonly createSpeechInputSettingsChannel: (onRevision: (revision: string) => void) => SpeechInputSettingsChannelLike;
  private speechInputSettingsChannel: SpeechInputSettingsChannelLike | undefined;
  private speechInputSettingsConnected = false;
  private speechInputSettingsRequestSeq = 0;
  private readonly isSpeechInputSettingsRequestCurrent = (requestSeq: number): boolean => (
    this.speechInputSettingsConnected && requestSeq === this.speechInputSettingsRequestSeq
  );
  private speechInputSettingsChannelDispatchQueued = false;
  private speechInputSettingsChannelRefreshInFlight = false;
  private pendingSpeechInputSettingsChannelRevision: string | undefined;
  private readonly panelCollapse = new PanelCollapseController(this);
  private readonly panelResize = new PanelResizeController(this);
  private readonly navigationSections = new NavigationSectionsController(
    this,
    () => this.state,
    () => this.appShell.isMobileNavigationLayout,
  );
  private readonly systemLightThemeMedia = typeof window !== "undefined" && "matchMedia" in window ? window.matchMedia("(prefers-color-scheme: light)") : undefined;
  private terminalAutoStartWorkspaceId: string | undefined;
  private piWebUiStatusTimer: number | undefined;
  private piWebUiStatusDeferredTimer: number | undefined;
  private workspaceDeletionPollTimer: number | undefined;
  private refreshingWorkspaceDeletionRuns = false;
  private readonly handledWorkspaceDeletionRunIds = new Set<string>();
  private readonly terminalCommandRunRuntimes = new Map<string, TerminalCommandRunsInternalRuntime>();
  private browserNotificationRouteDeferral: { navigationSeq: number; routeRestoreSeq: number } | undefined;
  private machineNavigationRestoreSeq = 0;
  private navigationSelectionSeq = 0;
  private routeRestoreSeq = 0;
  private routeRestoreDepth = 0;
  private restoringRouteTerminalId: string | undefined;
  private pendingRemoteRouteRestore: AppRoute | undefined;
  private remoteRouteRestoreTimer: number | undefined;
  private remoteRouteRestoreAttempt = 0;
  private remoteRouteRestoreInProgress = false;
  private windowTitleCleanup: (() => void) | undefined;
  private readonly plugins = createPluginRegistry();
  private readonly reportActivityRailError: ReportActivityRailError = (phase, contributionId, error) => {
    console.warn("Plugin activity rail contribution failed", phase, contributionId, error);
  };
  private readonly loadedMachinePluginIds = new Set<string>();
  private readonly machinePluginLoadPromises = new Map<string, Promise<void>>();
  private gatewayPluginLoadPromise: Promise<void> | undefined;
  private themePreference: ThemePreference = readStoredThemePreference() ?? DEFAULT_THEME_PREFERENCE;
  @state() private activeThemeId: QualifiedContributionId = CLASSIC_THEME_ID;
  @state() private isRefreshingApp = false;
  @state() private sessionCleanupDialog: SessionCleanupDialogState | undefined;
  @state() private historyWindow: SessionHistoryWindowState | undefined;
  @state() private recentProjectDialogEntry: RecentProjectEntry | undefined;
  /**
   * The machine the open dialog edits; absent while adding a new machine. The
   * generation is bumped by every open/close so a submit that lands later
   * cannot close or rewrite a dialog the user reopened for something else.
   */
  @state() private machineDialogTarget: Machine | undefined;
  @state() private machineDialogFocusRequestTimeout = false;
  private machineDialogGeneration = 0;
  private recentProjectDialogMachineId: string | undefined;
  private recentProjectDialogInitialView: RecentProjectDialogView = "closed-actions";
  private recentProjectDialogCancelFocus: (() => void) | undefined;
  private recentProjectDialogRemovalFocus: (() => void) | undefined;
  private recentProjectDialogGeneration = 0;
  @state() private starterSessionDefaults: SessionDefaultsResponse | SessionDefaultsV2Response | undefined;
  private starterSessionDefaultsSeq = 0;
  @state() private starterModelPolicyPreferenceReadError = "";
  // A starter failure or refusal must report itself without leaving the start
  // screen, and without going silent when a session is selected in the same
  // workspace. `state.error` can do neither: `shouldShowSessionStartScreen()`
  // requires an empty `state.error`, so publishing there unmounts the very
  // controls that repair the condition. This field is held outside `AppState` so
  // it structurally cannot reach screen selection.
  @state() private starterNotice: StarterNotice | undefined;
  private readonly starterModelPolicyPreferenceWriter = new StarterModelPolicyPreferenceWriter({
    save: async (scope, preference) => {
      const response = await sessionsApi.updateSessionDefaults(
        scope.cwd,
        { starterModelPolicyPreference: preference },
        scope.machineId,
      );
      const currentScope = this.starterModelPolicyPreferenceScope();
      if (currentScope?.machineId === scope.machineId && currentScope.cwd === scope.cwd) {
        this.starterModelPolicyPreferenceReadError = "";
      }
      return response;
    },
    onStateChange: () => { this.requestUpdate(); },
  });
  private readonly confirmedStarterModelPolicyPreferenceWriter = new ConfirmedStarterModelPolicyPreferenceWriter({
    remember: (scope, session) => sessionsApi.rememberCurrentModelPolicy(session, scope.machineId),
    onRemembered: (scope, preference, context) => {
      this.handleConfirmedStarterModelPolicyRemembered(scope, preference, context);
    },
    onStateChange: (scope, snapshot) => {
      if (!this.starterModelPolicyPreferenceScopeMatchesCurrentSelection(scope)) return;
      if (this.confirmedStarterModelPolicyUiGeneration === this.starterModelPolicySelectionGeneration) {
        if (!snapshot.saving && snapshot.error === undefined) this.starterModelPolicyPreferenceReadError = "";
        this.requestUpdate();
      }
    },
  });
  private starterModelPolicySelectionGeneration = 0;
  private confirmedStarterModelPolicyUiGeneration: number | undefined;
  private confirmedStarterModelPolicyUiScope: StarterModelPolicyPreferenceWriteScope | undefined;
  // Per-machine tier catalog owned by this component, shared by the starter and
  // active policy controls. It is normally loaded when policy controls need it;
  // restored Tiered intent preloads it so Start stays blocked until validation.
  @state() private modelTierCatalog: ModelTierSettingsResponse | undefined;
  @state() private modelTierCatalogLoading = false;
  @state() private modelTierCatalogError = "";
  /**
   * The starter composer's page-lifetime policy draft. Legacy peers link Exact
   * to Pi defaults and persist mode/tier separately; V2 peers own both branches
   * here until a session confirms the complete policy.
   */
  @state() private starterModelPolicy: SessionModelPolicyDraft | undefined;
  /** Pending active-session edits; the server response remains authoritative. */
  @state() private activeModelPolicyDraft: SessionModelPolicyDraft | undefined;
  private activeModelPolicyDraftScope: string | undefined;
  private activeModelPolicyApplyTimer: number | undefined;
  private activeModelPolicyApplyGeneration = 0;
  /** Machine the loaded catalog belongs to; guards cross-machine application. */
  private modelTierCatalogMachineId: string | undefined;
  /** Newest issued catalog request; a late response with a lower seq is dropped. */
  private modelTierCatalogSeq = 0;
  /** Latest catalog request available for same-scope ensure callers to share. */
  private modelTierCatalogLoad: {
    machineId: string;
    workspaceId: string | undefined;
    promise: Promise<boolean>;
  } | undefined;
  @state() private modelsConfigDialogOpen = false;
  @state() private projectBrowserOpen = false;
  @state() private statisticsProject: Project | undefined;
  @state() private statisticsReport: ProjectUsageResponse | undefined;
  @state() private statisticsSessionCount: number | undefined;
  @state() private statisticsLoading = false;
  @state() private statisticsError: string | undefined;
  private statisticsRequestGeneration = 0;
  private projectBrowserRestoreFocus: (() => void) | undefined;
  @state() private sessionBrowserOpen = false;
  private sessionBrowserRestoreFocus: (() => void) | undefined;
  @state() private skillsConfigDialogOpen = false;
  @state() private pluginsConfigDialogOpen = false;
  @state() private systemPromptDialogOpen = false;
  @state() private gitUpdateManagerPanelOpen = false;
  @state() private terminalModalOpen = false;
  @state() private terminalModalBounds: TerminalModalBounds | undefined;
  @state() private terminalModalMaximized = false;
  private terminalModalPointerInteraction: TerminalModalPointerInteraction | undefined;
  private readonly initialTerminalModalPreferences = readTerminalModalPreferences();
  @state() private terminalModalFontSize = this.initialTerminalModalPreferences.fontSize;
  @state() private terminalModalOpacity = this.initialTerminalModalPreferences.opacity;
  private readonly initialWorkspaceTabVisibility = readWorkspaceTabVisibility();
  @state() private terminalTabHidden = this.initialWorkspaceTabVisibility.terminalHidden;
  @state() private infoTabHidden = this.initialWorkspaceTabVisibility.infoHidden;
  @state() private railOrder: ReorderableRailItem[] = readRailOrder() ?? [...DEFAULT_RAIL_ORDER];
  @state() private notificationSurfaceOpen = false;
  @state() private notificationFocusIntent: NotificationSurfaceFocusIntent | undefined;
  @state() private notificationEnvironmentOperation: NotificationEnvironmentOperation | undefined;
  @state() private notificationEnvironmentError: NotificationEnvironmentFailure | undefined;
  private notificationEnvironmentRetry: Promise<void> | undefined;
  private notificationAnnouncementScope: string | undefined;
  private notificationEnvironmentSelectionGeneration = 0;
  private notificationSurfaceGeneration = 0;
  private notificationFocusToken = 0;
  private notificationRestoreFocusTarget: HTMLElement | undefined;
  private notificationRestoreFocusAllowed = true;
  private notificationLastDesktopLayout: boolean | undefined;
  @state() private notificationAnnouncements: SessionNotificationAnnouncement[] = [];
  private readonly seenNotificationAnnouncementIds = new Set<string>();
  private readonly isolatedNotificationBackground = new Map<HTMLElement, { inert: boolean; ariaHidden: string | null }>();
  @state() private compactRailOpen = false;
  @state() private compactRailDialog: HTMLElement | undefined;
  private compactActivityRailLauncher: HTMLElement | undefined;
  @state() private activeActivityRailId: QualifiedContributionId | undefined;
  private activeActivityRailGeneration = 0;
  private capturedActivityRailDialog: CapturedActivityRailDialog | undefined;
  private activityRailRestoreFocus: (() => void) | undefined;
  @state() private settingsSection: SettingsSection | undefined = readSettingsSection();
  @state() private shortcutConfig: PiWebUiShortcutConfig = {};
  @state() private workspaceUploadDefaultFolder = effectiveWorkspaceUploadFolder(undefined);
  private sessionWarningVisibility = initialSessionWarningVisibilityState();
  private readonly onPopState = () => void this.withChatScrollTransition(async () => {
    this.restoreSettingsRoute();
    await this.restoreRoute(false);
  });
  private readonly onPageShow = () => {
    void this.renegotiateUnreadMachines();
    this.appShell.repairViewportPosition();
    this.retryPendingRemoteRouteRestoreSoon();
  };
  private readonly onSelectedFeaturesVisibilityChange = (): void => {
    if (!this.selectedFeaturesConnected) return;
    this.synchronizeSelectedFeatureTarget();
    this.synchronizeSessionGraphOwnership();
    if (document.visibilityState === "visible") void this.projectManagerSkill?.refresh();
  };
  private readonly onSystemLightThemeChange = () => {
    if (this.themePreference.auto) this.applyPreferredTheme(false);
  };
  private readonly onTerminalModalViewportResize = () => {
    if (this.terminalModalBounds === undefined) return;
    this.terminalModalBounds = fitTerminalModalBounds(this.terminalModalBounds, this.terminalModalViewport());
  };
  private get routeRestoreInProgress(): boolean {
    return this.routeRestoreDepth > 0;
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (this.notificationSurfaceOpen) {
      this.notificationFocusToken += 1;
      const insideNotificationSurface = this.notificationEventInside(event);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.closeNotificationSurface(true);
        return;
      }
      if (!this.appShell.isDesktopActivityRailLayout) {
        if (!insideNotificationSurface) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (insideNotificationSurface) return;
    }
    if (event.key === "Escape" && this.promptEditor?.cancelSpeechInput() === true) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (this.compactRailOpen || this.activeActivityRailId !== undefined || this.settingsSection !== undefined || this.state.treeDialog !== undefined || this.state.actionPaletteOpen) return;
    if (this.keyboard.handle(event, this.getDefaultActions(), { shortcuts: this.shortcutConfig })) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  protected override willUpdate(): void {
    this.synchronizeSelectedFeatureTarget();
    this.synchronizeSessionGraphOwnership();
    this.toggleAttribute("pwa-display-mode", this.appShell.isPwaDisplayMode);
    this.syncSessionWarningVisibility();
    this.syncStarterNotice();
    this.syncNotificationAnnouncements();
  }

  protected override updated(): void {
    // Lit has now committed the selected chat and app-shell visibility state.
    // Recheck after every rendered transition; the unread controller
    // deduplicates acknowledgements for the observed completion order.
    this.committedChatIdentity = selectedChatIdentity(this.state);
    this.syncSelectedSessionReadState();
    this.syncNotificationSurface();
    if (this.compactRailOpen && this.appShell.isDesktopActivityRailLayout) this.closeCompactActivityRail();
    const activeActivityRailId = this.activeActivityRailId;
    if (activeActivityRailId !== undefined && this.activeActivityRailItem() === undefined) {
      this.closeActivityRailItem(activeActivityRailId, this.activeActivityRailGeneration);
    }
  }

  private syncSessionWarningVisibility(): void {
    const session = this.state.selectedSession;
    this.sessionWarningVisibility = reconcileSessionWarningVisibility(
      this.sessionWarningVisibility,
      session === undefined ? undefined : machineSessionKey(selectedMachineId(this.state), session.id),
      this.state.status === undefined ? undefined : this.state.status.warnings ?? [],
    );
  }

  private syncSelectedSessionReadState(): void {
    const session = this.state.selectedSession;
    if (session === undefined) return;
    const machineId = selectedMachineId(this.state);
    if (!this.isSessionSeen(machineId, session)) return;
    void this.sessionUnread.acknowledge(machineId, session);
  }

  private async commitReadyChatAfterRender(machineId: string, session: SessionInfo): Promise<void> {
    const identity = unreadChatIdentity(machineId, session);
    await this.updateComplete;
    if (!this.unreadConnected || selectedChatIdentity(this.state) !== identity) return;
    this.readyChatIdentity = identity;
    this.syncSelectedSessionReadState();
  }

  private syncUnreadSessionIds(): void {
    const next = this.sessionUnread.unreadSessionIds(selectedMachineId(this.state), this.state.sessions);
    if (!sameStringSet(next, this.unreadSessionIds)) this.unreadSessionIds = next;
  }

  private syncWindowTitle(): void {
    this.disconnectWindowTitle();
    const title = computeWindowTitle(this.state.selectedProject?.name);
    this.windowTitleCleanup = createWindowTitleObserver(title);
  }

  private disconnectWindowTitle(): void {
    this.windowTitleCleanup?.();
    this.windowTitleCleanup = undefined;
  }

  private isSessionSeen(machineId: string, session: Pick<SessionInfo, "id" | "cwd">): boolean {
    if (!this.unreadConnected) return false;
    const identity = unreadChatIdentity(machineId, session);
    if (selectedChatIdentity(this.state) !== identity
      || this.committedChatIdentity !== identity
      || this.readyChatIdentity !== identity) return false;
    if (typeof document !== "undefined") {
      if (document.visibilityState !== "visible") return false;
      if (typeof document.hasFocus === "function" && !document.hasFocus()) return false;
    }
    if (this.isChatObscured()) return false;
    if (this.state.mainView === "chat") return true;
    if (this.state.mainView === "navigation") return !this.appShell.isMobileNavigationLayout;
    return this.isDesktopSideBySideLayout();
  }

  private isChatObscured(): boolean {
    return this.compactRailOpen
      || this.activeActivityRailId !== undefined
      || this.settingsSection !== undefined
      || this.sessionCleanupDialog !== undefined
      || this.historyWindow !== undefined
      || this.modelsConfigDialogOpen
      || (this.skillsConfigDialogOpen && this.state.selectedWorkspace !== undefined)
      || (this.pluginsConfigDialogOpen && this.state.selectedWorkspace !== undefined)
      || (this.systemPromptDialogOpen && this.state.selectedSession !== undefined)
      || this.state.actionPaletteOpen
      || this.projectBrowserOpen
      || this.statisticsProject !== undefined
      || this.sessionBrowserOpen
      || this.state.projectDialogOpen
      || this.state.machineDialogOpen
      || this.state.commandDialog !== undefined
      || this.state.treeDialog !== undefined
      || this.state.modelDialog !== undefined
      || this.state.thinkingDialog !== undefined
      || this.state.themeDialog !== undefined
      || this.state.authDialog !== undefined
      || this.gitUpdateManagerPanelOpen
      || this.terminalModalOpen
      || this.recentProjectDialogEntry !== undefined;
  }

  private hostSpeechSurfaceVisible(): boolean {
    if (selectedMachineId(this.state) !== "local") return false;
    if (this.settingsSection === "general") return true;
    return this.state.selectedSession !== undefined && !this.isChatObscured();
  }

  private abandonHostSpeechIfSourceInvalid(next: AppState): void {
    const active = this.hostSpeech.snapshot.active;
    if (active === undefined) return;
    const session = next.selectedSession;
    if (session?.id !== active.sessionId) return;
    if (session.archived === true) {
      void this.hostSpeech.stop();
      return;
    }
    const text = resolveAssistantSpeechSource({
      messages: next.messages,
      messagePageStart: next.messagePageStart,
    }, active.messageKey);
    if (text === "" || !this.hostSpeech.matchesActiveSource({
      sessionId: active.sessionId,
      messageKey: active.messageKey,
      text,
    })) {
      void this.hostSpeech.stop();
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.connectSelectedFeatures();
    this.connectSpeechInputSettings();
    this.hostSpeech.select(hostSpeechSelection(this.state));
    void this.hostSpeech.refreshStatus();
    this.synchronizeProjectCatalogPolling();
    this.unreadConnected = true;
    this.connectBrowserNotifications();
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener("pageshow", this.onPageShow);
    window.addEventListener("resize", this.onTerminalModalViewportResize);
    this.browserResume.connect();
    window.addEventListener("keydown", this.onKeyDown, GLOBAL_SHORTCUT_LISTENER_OPTIONS);
    window.addEventListener("pointerdown", this.onNotificationPointerDown, true);
    window.addEventListener("focusin", this.onNotificationFocusIn, true);
    this.systemLightThemeMedia?.addEventListener("change", this.onSystemLightThemeChange);
    this.applyPreferredTheme(false);
    this.connectRealtime();
    void this.renegotiateUnreadMachines();
    this.piWebUiStatusTimer = window.setInterval(() => { this.schedulePiWebUiStatusRefresh(); }, PI_WEBUI_STATUS_REFRESH_MS);
    void this.refreshWorkspaceActivity();
    void this.recentProjects.load();
    void this.loadClientConfig();
    void this.ensureGatewayPluginsLoaded();
    this.synchronizeWorkspaceTasksObservationForSelectedWorkspace();
    void this.loadProjectsAndRestoreRoute().finally(() => { this.schedulePiWebUiStatusRefresh(); });
    this.syncWindowTitle();
  }

  override disconnectedCallback(): void {
    this.disconnectSelectedFeatures();
    this.disconnectSpeechInputSettings();
    this.finishTerminalModalPointerInteraction();
    this.hostSpeech.dispose();
    this.unreadConnected = false;
    this.committedChatIdentity = undefined;
    this.readyChatIdentity = undefined;
    this.unreadRuntimeRefreshes.clear();
    this.disconnectBrowserNotifications();
    this.sessionUnread.retainMachines(new Set<string>());
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("pageshow", this.onPageShow);
    window.removeEventListener("resize", this.onTerminalModalViewportResize);
    this.browserResume.disconnect();
    window.removeEventListener("keydown", this.onKeyDown, GLOBAL_SHORTCUT_LISTENER_OPTIONS);
    window.removeEventListener("pointerdown", this.onNotificationPointerDown, true);
    window.removeEventListener("focusin", this.onNotificationFocusIn, true);
    this.notificationEnvironmentOperation = undefined;
    this.notificationEnvironmentError = undefined;
    this.notificationEnvironmentRetry = undefined;
    this.restoreNotificationBackgroundIsolation();
    this.notificationSurfaceOpen = false;
    this.notificationFocusIntent = undefined;
    this.systemLightThemeMedia?.removeEventListener("change", this.onSystemLightThemeChange);
    this.keyboard.reset();
    this.auth.dispose();
    this.resetActiveModelPolicyDraft();
    this.sessions.dispose();
    this.workspaces.dispose();
    this.projectCatalog.dispose();
    this.notifications.dispose();
    this.realtime.close();
    this.closeMachineActivitySockets();
    this.git.dispose();
    this.memory.dispose();
    this.learnedSkills.dispose();
    if (this.piWebUiStatusTimer !== undefined) window.clearInterval(this.piWebUiStatusTimer);
    this.piWebUiStatusTimer = undefined;
    this.clearScheduledPiWebUiStatusRefresh();
    if (this.workspaceDeletionPollTimer !== undefined) window.clearInterval(this.workspaceDeletionPollTimer);
    this.workspaceDeletionPollTimer = undefined;
    this.clearPendingRemoteRouteRestore();
    this.disconnectWindowTitle();
    this.workspaceTasks.observe(false);
    this.workspaceTasks.dispose();
    super.disconnectedCallback();
  }

  private connectSelectedFeatures(): void {
    if (this.selectedFeaturesConnected || typeof document === "undefined") return;
    this.selectedFeaturesConnected = true;
    this.projectManagerSkill = createProjectManagerSkillController({
      catalog: skillsConfigApi,
      sessionResources: (sessionId, cwd, machineId, signal) => sessionsApi.skillResources(sessionId, cwd, machineId, signal),
      onChange: (projectManagerSkillInstalled) => {
        if (!this.selectedFeaturesConnected) return;
        this.state = { ...this.state, projectManagerSkillInstalled };
        this.synchronizeSessionGraphOwnership();
      },
      onBackgroundError: (error) => { console.warn("Failed to refresh Project Manager skill availability", error); },
    });
    document.addEventListener("visibilitychange", this.onSelectedFeaturesVisibilityChange);
    this.synchronizeSelectedFeatureTarget();
    this.synchronizeSessionGraphOwnership();
  }

  private disconnectSelectedFeatures(): void {
    if (!this.selectedFeaturesConnected) return;
    this.selectedFeaturesConnected = false;
    document.removeEventListener("visibilitychange", this.onSelectedFeaturesVisibilityChange);
    this.projectManagerSkill?.dispose();
    this.projectManagerSkill = undefined;
    this.sessionGraphAvailability?.dispose();
    this.sessionGraphAvailability = undefined;
    this.selectedFeatureTargetIdentity = undefined;
    this.state = { ...this.state, projectManagerSkillInstalled: undefined, sessionGraphResolution: { status: "idle" } };
  }

  private activityRailTarget(): SelectedFeatureTarget {
    return {
      machineId: selectedMachineId(this.state),
      projectId: this.state.selectedProject?.id ?? "",
      workspaceId: this.state.selectedWorkspace?.id ?? "",
      workspacePath: this.state.selectedWorkspace?.path ?? "",
      sessionId: this.state.selectedSession?.id ?? "",
      archived: this.state.selectedSession?.archived === true,
    };
  }

  private selectedFeatureTarget(): SelectedFeatureTarget | undefined {
    if (this.state.selectedProject === undefined || this.state.selectedWorkspace === undefined || this.state.selectedSession === undefined) return undefined;
    return this.activityRailTarget();
  }

  private synchronizeSelectedFeatureTarget(): void {
    if (!this.selectedFeaturesConnected) return;
    const target = this.selectedFeatureTarget();
    const key = target === undefined ? undefined : selectedFeatureTargetKey(target);
    if (this.selectedFeatureTargetIdentity === key) return;
    this.selectedFeatureTargetIdentity = key;
    this.state = { ...this.state, projectManagerSkillInstalled: undefined };
    this.projectManagerSkill?.setTarget(target);
    this.sessionGraphAvailability?.setTarget(target, target === undefined ? undefined : this.sessionLinks);
  }

  private isSessionGraphContribution(activity: QualifiedActivityRailContribution): boolean {
    return (activity.sourcePluginId ?? activity.pluginId) === SESSION_GRAPH_PLUGIN_ID
      && activity.localId === SESSION_GRAPH_LOCAL_ID;
  }

  private synchronizeSessionGraphOwnership(): void {
    if (!this.selectedFeaturesConnected) return;
    const target = this.selectedFeatureTarget();
    const contribution = this.plugins.getActivityRailItems().find((activity) => this.isSessionGraphContribution(activity)
      && isActivityRailItemVisible(activity, this.createActivityRailContext(activity.id), this.reportActivityRailError));
    const active = this.activeActivityRailItem();
    const railVisible = target !== undefined && contribution !== undefined;
    const dialogVisible = target !== undefined && active !== undefined && this.isSessionGraphContribution(active.activity);
    if (!railVisible && !dialogVisible) {
      const controller = this.sessionGraphAvailability;
      this.sessionGraphAvailability = undefined;
      controller?.dispose();
      return;
    }
    this.sessionGraphAvailability ??= createSessionGraphAvailabilityController({
      onChange: (sessionGraphResolution) => {
        if (!this.selectedFeaturesConnected) return;
        this.state = { ...this.state, sessionGraphResolution };
      },
    });
    this.sessionGraphAvailability.setTarget(target, this.sessionLinks);
    this.sessionGraphAvailability.setOwners({ railVisible, dialogVisible, documentVisible: document.visibilityState === "visible" });
  }

  private connectBrowserNotifications(): void {
    if (this.browserNotifications !== undefined) return;
    let controller: BrowserNotificationControllerPort;
    try {
      controller = this.createBrowserNotificationController(this.browserNotificationControllerOptions());
    } catch (error) {
      console.warn("Failed to create browser notification controller", error);
      return;
    }
    this.browserNotifications = controller;
    this.browserNotificationSnapshotAcceptedUnsubscribe = this.sessionUnread.onSnapshotAccepted((snapshot) => {
      if (!this.unreadConnected || this.browserNotifications !== controller) return;
      try {
        controller.acceptSnapshot(snapshot);
      } catch (error) {
        console.warn("Failed to accept browser notification unread snapshot", error);
      }
    });
    try {
      controller.connect();
    } catch (error) {
      console.warn("Failed to connect browser notification controller", error);
      const unsubscribe = this.browserNotificationSnapshotAcceptedUnsubscribe;
      this.browserNotificationSnapshotAcceptedUnsubscribe = undefined;
      unsubscribe();
      this.browserNotifications = undefined;
      try { controller.dispose(); } catch { /* A failed browser boundary is already disconnected. */ }
      return;
    }
    this.syncSessionUnreadMachines();
  }

  private disconnectBrowserNotifications(): void {
    const controller = this.browserNotifications;
    this.browserNotifications = undefined;
    this.browserNotificationSnapshotAcceptedUnsubscribe?.();
    this.browserNotificationSnapshotAcceptedUnsubscribe = undefined;
    this.browserNotificationRouteDeferral = undefined;
    if (controller === undefined) return;
    try { controller.retainMachines(new Set<string>()); } catch (error) {
      console.warn("Failed to clear browser notification machines", error);
    }
    try { controller.dispose(); } catch (error) {
      console.warn("Failed to dispose browser notification controller", error);
    }
  }

  private browserNotificationControllerOptions(): BrowserNotificationControllerOptions {
    const documentRef = browserNotificationDocument();
    const pageEvents = browserNotificationPageEvents();
    const clock = browserNotificationClock();
    return {
      preferences: createBrowserNotificationPreferenceStore(browserNotificationStorage()),
      candidates: new BrowserNotificationCandidates(),
      claims: createBrowserNotificationClaimStore({
        indexedDB: browserNotificationIndexedDb(),
        now: () => clock.now(),
      }),
      createViewerChannel: (isViewing, onPreferenceChanged) => createBrowserNotificationViewerChannel({
        origin: browserNotificationOrigin(),
        createBroadcastChannel: browserNotificationBroadcastChannel,
        clock,
        createQueryId: browserNotificationQueryId,
        isViewing,
        onPreferenceChanged,
      }),
      notification: browserNotificationApi(),
      isSecureContext: () => browserNotificationSecureContext(),
      document: documentRef,
      pageEvents,
      clock,
      isActiveChat: (identity) => this.isSessionSeen(identity.machineId, {
        id: identity.sessionId,
        cwd: identity.workspacePath,
      }),
      resolveNames: (identity) => this.browserNotificationNames(identity),
      focusWindow: () => {
        try { window.focus(); } catch { /* Focusing is best effort at the browser boundary. */ }
      },
      navigate: (identity) => this.activateBrowserNotificationTarget(identity),
      onChange: () => { this.requestUpdate(); },
    };
  }

  private browserNotificationNames(identity: BrowserAlertSessionIdentity): BrowserNotificationNames {
    if (selectedMachineId(this.state) !== identity.machineId) {
      return { sessionName: undefined, projectName: undefined };
    }
    const session = [...this.state.sessions, ...this.state.projectSessions].find((candidate) => (
      candidate.id === identity.sessionId && candidate.cwd === identity.workspacePath
    ));
    const workspace = [
      ...this.state.workspaces,
      ...Object.values(this.state.workspacesByProjectId).flat(),
    ].find((candidate) => candidate.path === identity.workspacePath);
    const project = workspace === undefined
      ? undefined
      : this.state.projects.find((candidate) => candidate.id === workspace.projectId);
    return {
      sessionName: session?.name,
      projectName: project?.name,
    };
  }

  private forwardBrowserNotificationSocketEvent(machineId: string, event: BrowserRealtimeEvent): void {
    if (event.type !== "sessions.unread") return;
    const controller = this.browserNotifications;
    if (controller === undefined) return;
    try {
      controller.receiveSocketEvent(machineId, event);
    } catch (error) {
      console.warn("Failed to forward browser notification socket event", error);
    }
  }

  private setState(patch: Partial<AppState>): void {
    if (!patchChangesState(this.state, patch)) return;
    const previous = this.state;
    const next = { ...previous, ...patch };
    const previousHostSpeechSelection = hostSpeechSelection(previous);
    const nextHostSpeechSelection = hostSpeechSelection(next);
    if (!hostSpeechSelectionsEqual(previousHostSpeechSelection, nextHostSpeechSelection)) {
      this.hostSpeech.select(nextHostSpeechSelection);
    } else if (previous.status?.isCompacting !== true && next.status?.isCompacting === true) {
      void this.hostSpeech.stop();
    } else {
      this.abandonHostSpeechIfSourceInvalid(next);
    }
    const previousActiveSessionScope = activeSessionModelPolicyScope(previous);
    const previousPolicyComposerScope = activePolicyComposerScope(previous);
    const previousStarterSelectionScope = starterModelPolicySelectionScope(previous);
    this.state = next;
    this.synchronizeSelectedFeatureTarget();
    this.synchronizeSessionGraphOwnership();
    if (this.notificationEnvironmentError !== undefined && selectedChatIdentity(previous) === selectedChatIdentity(next)) {
      const machineId = selectedMachineId(next);
      const health = next.machineStatuses[machineId];
      const runtime = next.machineRuntimes[machineId];
      const inbox = next.selectedNotificationInbox;
      const session = next.selectedSession;
      const healthRecovered = this.notificationEnvironmentError.kind === "checking-health"
        && health !== previous.machineStatuses[machineId]
        && health?.ok === true && health.status !== "offline" && health.status !== "error";
      const capabilityRecovered = this.notificationEnvironmentError.kind === "checking-capability"
        && runtime !== previous.machineRuntimes[machineId] && runtime?.ok === true;
      const inboxRecovered = inbox !== previous.selectedNotificationInbox && inbox?.status === "fresh"
        && inbox.machineId === machineId && inbox.sessionId === session?.id && inbox.cwd === session.cwd;
      if (healthRecovered || capabilityRecovered || inboxRecovered) this.notificationEnvironmentError = undefined;
    }
    this.synchronizeFileNavigation(previous, next);
    if (previousStarterSelectionScope !== starterModelPolicySelectionScope(this.state)) {
      this.starterModelPolicySelectionGeneration += 1;
    }
    if (previousActiveSessionScope !== activeSessionModelPolicyScope(this.state)) this.resetActiveModelPolicyDraft();
    if (selectedChatIdentity(previous) !== selectedChatIdentity(this.state)) {
      this.committedChatIdentity = undefined;
      this.readyChatIdentity = undefined;
    }
    if (machineUnreadInputsChanged(previous, this.state)) this.syncSessionUnreadMachines();
    this.syncUnreadSessionIds();
    this.handleActivityTransition(previous, this.state);
    this.handleWorkspaceChange(previous, this.state);
    if (!this.shouldShowSessionStartScreen(previous) && this.shouldShowSessionStartScreen(this.state) && this.state.selectedWorkspace !== undefined) {
      void this.loadStarterSessionDefaults(this.state.selectedWorkspace);
    }
    this.handleMachineChange(previous, this.state);
    this.handleStarterModelPolicyCapabilityChange(previous, this.state);
    if (machineActivitySubscriptionInputsChanged(previous, this.state)) this.syncMachineActivitySubscriptions();
    this.notifications.syncEnvironment(previous, this.state);
    if (selectedChatIdentity(previous) !== selectedChatIdentity(this.state)) this.resetNotificationAnnouncementScope();
    if (previous.selectedNotificationInbox?.daemonInstanceId !== this.state.selectedNotificationInbox?.daemonInstanceId) {
      this.resetNotificationAnnouncementScope();
    }
    if (previous.selectedProject?.name !== this.state.selectedProject?.name) this.syncWindowTitle();
    this.synchronizeProjectCatalogPolling();
    const policyComposerScope = activePolicyComposerScope(this.state);
    if (policyComposerScope !== undefined && policyComposerScope !== previousPolicyComposerScope) this.preloadActiveModelPolicyInputs();
  }

  private synchronizeFileNavigation(previous: AppState, next: AppState): void {
    if (fileWorkspaceKey(previous) === fileWorkspaceKey(next)) return;
    this.files.workspaceChanged();
    if (!this.routeRestoreInProgress && next.selectedWorkspace !== undefined) void this.files.restoreRememberedFile();
  }

  private synchronizeProjectCatalogPolling(): void {
    // The node lifecycle shim may expose isConnected as undefined; do not let
    // ProjectCatalogController's default observation parameter treat that as true.
    this.projectCatalog.updatePolling(this.isConnected ? true : false);
  }

  private async loadProjectsAndRestoreRoute() {
    this.restoreSettingsRoute();
    const route = readRoute();
    await this.machines.loadMachines(route.machineId);
    const effectiveRoute = this.routeForSelectedMachine(route);
    const initialRouteMachineHealth = this.state.machineStatuses[effectiveRoute.machineId ?? "local"];
    if (effectiveRoute !== route) this.replaceRouteAndClearWorkspaceQuery(effectiveRoute);
    await this.projects.loadProjects();
    await this.withChatScrollTransition(() => this.restoreRouteFor(effectiveRoute, false));
    if (this.shouldDeferRemoteRouteRestore(effectiveRoute, initialRouteMachineHealth)) this.deferRemoteRouteRestore(effectiveRoute);
    else {
      this.clearPendingRemoteRouteRestore();
      this.rememberCurrentMachineNavigation();
    }
    await this.refreshWorkspaceDeletionRuns();
  }

  private connectSpeechInputSettings(): void {
    if (this.speechInputSettingsConnected) return;
    this.speechInputSettingsConnected = true;
    try {
      this.speechInputSettingsChannel = this.createSpeechInputSettingsChannel((revision) => {
        this.handleSpeechInputSettingsChannelRevision(revision);
      });
    } catch {
      this.speechInputSettingsChannel = undefined;
    }
    void this.refreshSpeechInputSettings();
  }

  private disconnectSpeechInputSettings(): void {
    if (!this.speechInputSettingsConnected && this.speechInputSettingsChannel === undefined) return;
    this.speechInputSettingsConnected = false;
    this.speechInputSettingsRequestSeq += 1;
    this.speechInputSettingsChannelDispatchQueued = false;
    this.speechInputSettingsChannelRefreshInFlight = false;
    this.pendingSpeechInputSettingsChannelRevision = undefined;
    this.speechInputSettingsChannel?.close();
    this.speechInputSettingsChannel = undefined;
  }

  private async refreshSpeechInputSettings(): Promise<void> {
    if (!this.speechInputSettingsConnected) return;
    const requestSeq = ++this.speechInputSettingsRequestSeq;
    try {
      const response = await this.speechInputSettingsApi.settings();
      if (requestSeq !== this.speechInputSettingsRequestSeq) return;
      this.speechInputSettings = response;
    } catch {
      // The last successful redacted response remains usable while a refresh fails.
    }
  }

  private handleSpeechInputSettingsLoaded(response: SpeechInputSettingsResponse): void {
    this.adoptSpeechInputSettings(response, false);
  }

  private handleSpeechInputSettingsSaved(response: SpeechInputSettingsResponse): void {
    this.adoptSpeechInputSettings(response, true);
  }

  private adoptSpeechInputSettings(response: SpeechInputSettingsResponse, publish: boolean): void {
    if (!this.speechInputSettingsConnected) return;
    this.speechInputSettingsRequestSeq += 1;
    this.speechInputSettings = response;
    if (this.pendingSpeechInputSettingsChannelRevision === response.revision) {
      this.pendingSpeechInputSettingsChannelRevision = undefined;
    }
    if (publish) this.speechInputSettingsChannel?.publish(response.revision);
  }

  private handleSpeechInputSettingsChannelRevision(revision: string): void {
    if (!this.speechInputSettingsConnected || revision === this.speechInputSettings?.revision) return;
    this.pendingSpeechInputSettingsChannelRevision = revision;
    if (this.speechInputSettingsChannelRefreshInFlight || this.speechInputSettingsChannelDispatchQueued) return;
    this.speechInputSettingsChannelDispatchQueued = true;
    queueMicrotask(() => {
      this.speechInputSettingsChannelDispatchQueued = false;
      if (!this.speechInputSettingsConnected || this.speechInputSettingsChannelRefreshInFlight) return;
      void this.refreshSpeechInputSettingsFromChannel();
    });
  }

  private async refreshSpeechInputSettingsFromChannel(): Promise<void> {
    if (!this.speechInputSettingsConnected || this.speechInputSettingsChannelRefreshInFlight) return;
    if (this.pendingSpeechInputSettingsChannelRevision === undefined) return;
    this.pendingSpeechInputSettingsChannelRevision = undefined;
    this.speechInputSettingsChannelRefreshInFlight = true;
    try {
      await this.refreshSpeechInputSettings();
    } finally {
      this.speechInputSettingsChannelRefreshInFlight = false;
      if (this.shouldRunSpeechInputSettingsChannelTrailingRefresh()) {
        void this.refreshSpeechInputSettingsFromChannel();
      }
    }
  }

  private shouldRunSpeechInputSettingsChannelTrailingRefresh(): boolean {
    return this.speechInputSettingsConnected && this.pendingSpeechInputSettingsChannelRevision !== undefined;
  }

  private handleBrowserResumeSignal(): void {
    this.appShell.repairViewportPosition();
    this.schedulePiWebUiStatusRefresh();
    this.retryPendingRemoteRouteRestoreSoon();
  }

  private async refreshAfterBrowserResume(): Promise<void> {
    void this.projectCatalog.refresh();
    await this.renegotiateUnreadMachines();
    await Promise.all([
      this.sessions.refreshSelectedSession(),
      this.refreshMachineActivities(),
      this.refreshWorkspaceDeletionRuns(),
      this.refreshSpeechInputSettings(),
    ]);
  }

  private schedulePiWebUiStatusRefresh(delayMs = PI_WEBUI_STATUS_DEFER_MS): void {
    this.clearScheduledPiWebUiStatusRefresh();
    this.piWebUiStatusDeferredTimer = window.setTimeout(() => {
      this.piWebUiStatusDeferredTimer = undefined;
      void this.piWebUiStatusController.refresh();
    }, delayMs);
  }

  private clearScheduledPiWebUiStatusRefresh(): void {
    if (this.piWebUiStatusDeferredTimer === undefined) return;
    window.clearTimeout(this.piWebUiStatusDeferredTimer);
    this.piWebUiStatusDeferredTimer = undefined;
  }

  private async refreshWorkspaceActivity(machineId = selectedMachineId(this.state)): Promise<void> {
    try {
      await this.activity.refresh(machineId);
    } catch (error) {
      console.warn(`Failed to refresh workspace activity for ${machineId}`, error);
    }
  }

  private async refreshMachineActivities(): Promise<void> {
    const machineIds = this.state.machines.length === 0
      ? [selectedMachineId(this.state)]
      : this.state.machines
        .filter((machine) => shouldRefreshMachineActivity(machine, this.state.machineStatuses[machine.id]))
        .map((machine) => machine.id);
    await Promise.all(machineIds.map((machineId) => this.refreshWorkspaceActivity(machineId)));
  }

  private async loadClientConfig(): Promise<void> {
    try {
      this.applyClientConfig((await configApi.config()).effectiveConfig);
    } catch (error) {
      console.warn("Failed to load PI WEBUI config", error);
    }
  }

  private applyClientConfig(config: PiWebUiConfigValues): void {
    this.shortcutConfig = config.shortcuts ?? {};
    this.workspaceUploadDefaultFolder = effectiveWorkspaceUploadFolder(config);
    this.hostSpeech.configure(config.tts);
  }

  private async refreshAppData(): Promise<void> {
    if (this.isRefreshingApp) return;
    this.isRefreshingApp = true;
    try {
      await Promise.all([
        this.sessions.refreshSelectedSession(),
        this.refreshMachineActivities(),
        this.loadClientConfig(),
        this.refreshWorkspaceDeletionRuns(),
        this.refreshCurrentWorkspaceSurface(),
      ]);
      this.schedulePiWebUiStatusRefresh();
    } finally {
      this.isRefreshingApp = false;
    }
  }

  private async refreshCurrentWorkspaceSurface(): Promise<void> {
    const workspace = this.state.selectedWorkspace;
    const tool = this.state.mainView !== "chat" && this.state.mainView !== "navigation" ? this.state.mainView : this.state.workspaceTool;
    if (tool === "core:workspace.files") await this.files.refreshFiles();
    else if (tool === "core:workspace.git") await this.git.refreshGit();
    else if (tool === "core:workspace.terminal" && workspace !== undefined) await this.refreshActiveTerminals(workspace);
  }

  private hardReloadApp(): void {
    window.location.reload();
  }

  private async restoreRoute(updateUrl: boolean) {
    await this.restoreRouteFor(readRoute(), updateUrl);
    this.rememberCurrentMachineNavigation();
  }

  private async restoreRouteFor(route: AppRoute, updateUrl: boolean, surface = this.readWorkspaceRouteSurface(route), restoredMainView?: AppState["mainView"]) {
    const machineBeforeRestore = selectedMachineId(this.state);
    const routeSurface = route.projectId === undefined || route.projectId === "" ? emptyWorkspaceRouteSurface() : surface;
    const restoreSeq = ++this.routeRestoreSeq;
    this.routeRestoreDepth += 1;
    this.restoringRouteTerminalId = routeSurface.selectedTerminalId;
    try {
      await this.restoreRouteMachine(route, false);
      const selectedMachinePluginLoad = this.loadPluginsForSelectedMachine();
      if (route.tool?.startsWith("machine.") === true) await selectedMachinePluginLoad;
      if (!this.isCurrentRouteRestore(restoreSeq)) return;
      this.setState({
        workspaceTool: route.tool ?? this.state.workspaceTool,
        mainView: restoredMainView ?? route.view ?? this.defaultRouteView(),
        selectedFilePath: routeSurface.selectedFilePath,
        selectedDiffPath: routeSurface.selectedDiffPath,
        selectedTerminalId: routeSurface.selectedTerminalId,
      });
      if (route.projectId === undefined || route.projectId === "") {
        if (updateUrl) this.updateUrl();
        return;
      }
      if (this.routeMatchesCurrentSelection(route)) {
        if (routeSurface.selectedTerminalId !== undefined) this.rememberSelectedTerminal(routeSurface.selectedTerminalId);
        await this.refreshRestoredWorkspaceTool(route.tool, routeSurface.selectedFilePath);
        this.git.updatePolling();
        if (updateUrl) this.updateUrl();
        return;
      }
      const project = this.state.projects.find((p) => p.id === route.projectId);
      if (!project) {
        this.setState({ selectedFilePath: undefined, selectedDiffPath: undefined, selectedTerminalId: undefined });
        if (updateUrl) this.updateUrl();
        return;
      }
      await this.workspaces.selectProject(project, { workspaceId: route.workspaceId, sessionId: route.sessionId, updateUrl: false });
      if (!this.isCurrentRouteRestore(restoreSeq)) return;
      this.setState({ selectedFilePath: routeSurface.selectedFilePath, selectedDiffPath: routeSurface.selectedDiffPath, selectedTerminalId: routeSurface.selectedTerminalId });
      if (routeSurface.selectedTerminalId !== undefined) this.rememberSelectedTerminal(routeSurface.selectedTerminalId);
      await this.refreshRestoredWorkspaceTool(route.tool, routeSurface.selectedFilePath);
      this.git.updatePolling();
      if (updateUrl) this.updateUrl();
    } finally {
      this.routeRestoreDepth = Math.max(0, this.routeRestoreDepth - 1);
      if (this.routeRestoreDepth === 0) this.restoringRouteTerminalId = undefined;
      if (selectedMachineId(this.state) !== machineBeforeRestore) this.schedulePiWebUiStatusRefresh();
    }
  }

  private isCurrentRouteRestore(restoreSeq: number): boolean {
    return restoreSeq === this.routeRestoreSeq;
  }

  private readWorkspaceRouteSurface(route: AppRoute): WorkspaceRouteSurface {
    if (route.projectId === undefined || route.projectId === "") return emptyWorkspaceRouteSurface();
    return {
      selectedFilePath: readNamespacedString(FILES_ROUTE_NAMESPACE, "file"),
      selectedDiffPath: readNamespacedString(GIT_ROUTE_NAMESPACE, "diff"),
      selectedTerminalId: readNamespacedString(TERMINAL_ROUTE_NAMESPACE, "terminal"),
    };
  }

  private routeForSelectedMachine(route: AppRoute): AppRoute {
    const currentMachineId = this.state.selectedMachine?.id ?? "local";
    if ((route.machineId ?? "local") === currentMachineId) return route;
    return { machineId: currentMachineId, projectId: undefined, workspaceId: undefined, sessionId: undefined, tool: undefined, view: undefined };
  }

  private replaceRouteAndClearWorkspaceQuery(route: AppRoute): void {
    writeRoute(route, { replace: true });
    setNamespacedQueryKey(FILES_ROUTE_NAMESPACE, "file", undefined, { replace: true });
    setNamespacedQueryKey(GIT_ROUTE_NAMESPACE, "diff", undefined, { replace: true });
    setNamespacedQueryKey(TERMINAL_ROUTE_NAMESPACE, "terminal", undefined, { replace: true });
  }

  private shouldDeferRemoteRouteRestore(route: AppRoute, routeMachineHealth = this.state.machineStatuses[route.machineId ?? "local"]): boolean {
    const machineId = route.machineId ?? "local";
    const machine = this.state.selectedMachine;
    if (machineId === "local" || machine?.id !== machineId || machine.kind !== "remote") return false;
    if (routeMachineHealth?.ok !== false) return false;
    if (route.projectId === undefined || route.projectId === "") return this.state.projects.length === 0;
    return this.state.selectedProject?.id !== route.projectId;
  }

  private deferRemoteRouteRestore(route: AppRoute): void {
    this.pendingRemoteRouteRestore = route;
    this.remoteRouteRestoreAttempt = 0;
    this.setRemoteRouteRestoreMessage(route);
    this.schedulePendingRemoteRouteRestore();
  }

  private retryPendingRemoteRouteRestoreSoon(): void {
    if (this.pendingRemoteRouteRestore === undefined) return;
    this.schedulePendingRemoteRouteRestore(0);
  }

  private schedulePendingRemoteRouteRestore(delayMs = remoteRouteRestoreRetryDelay(this.remoteRouteRestoreAttempt)): void {
    if (this.pendingRemoteRouteRestore === undefined) return;
    this.clearPendingRemoteRouteRestoreTimer();
    this.remoteRouteRestoreTimer = window.setTimeout(() => {
      this.remoteRouteRestoreTimer = undefined;
      void this.retryPendingRemoteRouteRestore();
    }, delayMs);
  }

  private async retryPendingRemoteRouteRestore(): Promise<void> {
    if (this.remoteRouteRestoreInProgress) return;
    const route = this.pendingRemoteRouteRestore;
    if (route === undefined) return;
    if (!this.pendingRemoteRouteRestoreStillCurrent(route)) {
      this.clearPendingRemoteRouteRestore();
      return;
    }

    this.remoteRouteRestoreInProgress = true;
    try {
      const machineId = route.machineId ?? "local";
      const health = await this.machines.refreshMachineHealth(machineId);
      if (!this.pendingRemoteRouteRestoreStillCurrent(route)) return;
      if (health?.ok !== true) {
        this.scheduleNextRemoteRouteRestoreAttempt(route);
        return;
      }

      await this.machines.refreshMachineRuntime(machineId);
      if (!this.pendingRemoteRouteRestoreStillCurrent(route)) return;
      await this.projects.loadProjects();
      if (!this.pendingRemoteRouteRestoreStillCurrent(route)) return;
      if (this.state.error !== "") {
        this.scheduleNextRemoteRouteRestoreAttempt(route);
        return;
      }

      await this.withChatScrollTransition(() => this.restoreRouteFor(route, false));
      if (!this.pendingRemoteRouteRestoreStillCurrent(route)) return;
      this.clearPendingRemoteRouteRestore();
      this.rememberCurrentMachineNavigation();
      await this.refreshWorkspaceDeletionRuns();
    } finally {
      this.remoteRouteRestoreInProgress = false;
    }
  }

  private scheduleNextRemoteRouteRestoreAttempt(route: AppRoute): void {
    this.remoteRouteRestoreAttempt += 1;
    if (this.remoteRouteRestoreAttempt >= REMOTE_ROUTE_RESTORE_RETRY_DELAYS_MS.length) {
      this.setRemoteRouteRestoreMessage(route, { exhausted: true });
      this.clearPendingRemoteRouteRestore();
      return;
    }
    this.setRemoteRouteRestoreMessage(route);
    this.schedulePendingRemoteRouteRestore();
  }

  private setRemoteRouteRestoreMessage(route: AppRoute, options: { exhausted?: boolean } = {}): void {
    const machineId = route.machineId ?? "local";
    const machineName = this.state.machines.find((machine) => machine.id === machineId)?.name ?? this.state.selectedMachine?.name ?? "Remote machine";
    const health = this.state.machineStatuses[machineId];
    const detail = health?.error ?? (this.state.error === "" ? undefined : this.state.error);
    const prefix = options.exhausted === true
      ? `${machineName} is still unavailable.`
      : `${machineName} is unavailable; reconnecting…`;
    this.setState({ error: `${prefix}${detail === undefined ? "" : ` ${detail}`}` });
  }

  private pendingRemoteRouteRestoreStillCurrent(route: AppRoute): boolean {
    const machineId = route.machineId ?? "local";
    return machineId !== "local"
      && this.pendingRemoteRouteRestore === route
      && this.state.selectedMachine?.id === machineId
      && this.state.machines.some((machine) => machine.id === machineId);
  }

  private clearPendingRemoteRouteRestore(): void {
    this.clearPendingRemoteRouteRestoreTimer();
    this.pendingRemoteRouteRestore = undefined;
    this.remoteRouteRestoreAttempt = 0;
  }

  private clearPendingRemoteRouteRestoreTimer(): void {
    if (this.remoteRouteRestoreTimer === undefined) return;
    window.clearTimeout(this.remoteRouteRestoreTimer);
    this.remoteRouteRestoreTimer = undefined;
  }

  private async restoreRouteMachine(route: AppRoute, updateUrl: boolean): Promise<void> {
    const routeMachineId = route.machineId ?? "local";
    if (this.state.selectedMachine?.id === routeMachineId) return;
    const machine = this.state.machines.find((candidate) => candidate.id === routeMachineId);
    if (machine === undefined) return;
    await this.machines.selectMachine(machine, { updateUrl });
  }

  private routeMatchesCurrentSelection(route: AppRoute): boolean {
    return (route.machineId ?? "local") === (this.state.selectedMachine?.id ?? "local")
      && route.workspaceId !== undefined
      && route.workspaceId !== ""
      && this.state.selectedProject?.id === route.projectId
      && this.state.selectedWorkspace?.id === route.workspaceId
      && this.state.selectedSession?.id === route.sessionId;
  }

  private async refreshRestoredWorkspaceTool(tool: QualifiedContributionId | undefined, selectedFilePath: string | undefined): Promise<void> {
    await this.files.restoreRememberedFile(selectedFilePath);
    if ((tool ?? this.state.workspaceTool) === "core:workspace.git") await this.git.refreshGit();
  }

  private async withChatScrollTransition(action: () => Promise<void>, shouldComplete: () => boolean = () => true) {
    this.chatView?.saveScrollPosition();
    await action();
    if (!shouldComplete()) return;
    await this.updateComplete;
    if (!shouldComplete()) return;
    await this.chatView?.updateComplete;
    if (!shouldComplete()) return;
    await nextFrame();
    if (!shouldComplete()) return;
    this.chatView?.restoreScrollPosition();
    if (this.shouldAutoFocusPrompt()) this.promptEditor?.focusInput();
  }

  private shouldAutoFocusPrompt(): boolean {
    return this.appShell.shouldAutoFocusPrompt();
  }

  private async withChatPrependTransition(action: () => Promise<void>) {
    await action();
    await this.updateComplete;
    await this.chatView?.updateComplete;
  }

  private defaultRouteView(): AppState["mainView"] {
    return this.appShell.defaultRouteView();
  }

  private updateUrl(options?: { replace?: boolean }): void {
    const deferral = this.browserNotificationRouteDeferral;
    if (deferral !== undefined) {
      if (deferral.navigationSeq === this.navigationSelectionSeq && deferral.routeRestoreSeq === this.routeRestoreSeq) return;
      this.browserNotificationRouteDeferral = undefined;
    }
    this.rememberCurrentMachineNavigation();
    writeRoute({
      machineId: this.state.selectedMachine?.id,
      projectId: this.state.selectedProject?.id,
      workspaceId: this.state.selectedWorkspace?.id,
      sessionId: this.state.selectedSession?.id,
      tool: this.state.workspaceTool,
      view: this.state.mainView === "navigation" ? undefined : this.state.mainView,
    }, options);
    this.syncWorkspaceRouteSurfaceToUrl();
  }

  private async activateBrowserNotificationTarget(identity: BrowserAlertSessionIdentity): Promise<void> {
    this.cancelPendingNavigationSelection();
    const navigationSeq = this.navigationSelectionSeq;
    const routeRestoreSeq = this.routeRestoreSeq;
    const owner = { navigationSeq, routeRestoreSeq };
    this.browserNotificationRouteDeferral = owner;
    this.routeRestoreDepth += 1;
    const isCurrent = (): boolean => this.browserNotificationRouteDeferral === owner
      && this.navigationSelectionSeq === navigationSeq
      && this.routeRestoreSeq === routeRestoreSeq;
    const refreshRuntime = async (machineId: string): Promise<MachineRuntime | undefined> => {
      let runtime = await this.renegotiateUnreadMachine(machineId);
      // Machine selection can supersede a runtime read started by socket negotiation.
      if (runtime === undefined && isCurrent()) runtime = await this.renegotiateUnreadMachine(machineId);
      return runtime;
    };
    const catalog: BrowserAlertTargetCatalog = {
      prepareMachine: async (machineId) => {
        if (!isCurrent()) return false;
        const machine = this.state.machines.find((candidate) => candidate.id === machineId);
        if (machine === undefined) return false;
        await this.machines.selectMachine(machine, { updateUrl: false });
        if (!isCurrent()) return false;
        const runtime = await refreshRuntime(machineId);
        if (!isCurrent() || runtime?.machineId !== machineId || !runtime.ok) return false;
        if (!isCurrent() || selectedMachineId(this.state) !== machineId || !this.state.machines.some((candidate) => candidate.id === machineId)) return false;
        const loaded = await this.projects.loadProjects();
        if (!isCurrent() || !loaded) return false;
        return isCurrent()
          && selectedMachineId(this.state) === machineId
          && this.state.machines.some((candidate) => candidate.id === machineId);
      },
      projects: (machineId) => {
        if (!isCurrent() || selectedMachineId(this.state) !== machineId) return [];
        return [...this.state.projects];
      },
      workspaces: (machineId, projectId) => {
        if (!isCurrent() || selectedMachineId(this.state) !== machineId) return undefined;
        if (Object.hasOwn(this.state.workspacesByProjectId, projectId)) return this.state.workspacesByProjectId[projectId] ?? [];
        if (this.state.selectedProject?.id === projectId) return this.state.workspaces;
        return undefined;
      },
      loadWorkspaces: async (machineId, projectId) => {
        const workspaces = await workspacesApi.workspaces(projectId, machineId);
        if (!isCurrent() || selectedMachineId(this.state) !== machineId) return [];
        return workspaces;
      },
      loadSessions: async (machineId, workspacePath) => {
        const sessions = await sessionsApi.sessions(workspacePath, machineId);
        if (!isCurrent() || selectedMachineId(this.state) !== machineId) return [];
        return sessions;
      },
    };

    try {
      const target = await resolveAlertTarget(identity, catalog);
      if (!isCurrent()) return;
      if (!target.ok) {
        this.reportBrowserNotificationTargetFailure(target.reason);
        return;
      }

      this.dismissBrowserNotificationOverlays();
      if (!isCurrent()) return;
      this.setState({ mainView: "chat" });
      this.git.updatePolling();

      const machine = this.state.machines.find((candidate) => candidate.id === target.machineId);
      if (machine === undefined) {
        this.reportBrowserNotificationTargetFailure("machine-unavailable");
        return;
      }
      if (selectedMachineId(this.state) !== target.machineId) {
        await this.machines.selectMachine(machine, { updateUrl: false });
        if (!isCurrent()) return;
        const runtime = await refreshRuntime(target.machineId);
        if (!isCurrent() || runtime?.machineId !== target.machineId || !runtime.ok) {
          this.reportBrowserNotificationTargetFailure("machine-unavailable");
          return;
        }
      }
      if (!isCurrent() || selectedMachineId(this.state) !== target.machineId || !this.state.machines.some((candidate) => candidate.id === target.machineId)) {
        this.reportBrowserNotificationTargetFailure("machine-unavailable");
        return;
      }

      const project = this.state.projects.find((candidate) => candidate.id === target.projectId);
      if (project === undefined) {
        this.reportBrowserNotificationTargetFailure("workspace-missing");
        return;
      }
      await this.workspaces.selectProject(project, {
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
        updateUrl: false,
      });
      if (!isCurrent()) return;

      const selectedWorkspace = this.state.selectedWorkspace;
      const selectedSession = this.state.selectedSession;
      if (selectedWorkspace?.id !== target.workspaceId || selectedSession?.id !== target.sessionId) {
        const workspace = this.state.workspaces.find((candidate) => (
          candidate.id === target.workspaceId
            && candidate.projectId === target.projectId
            && candidate.path === identity.workspacePath
        ));
        if (workspace === undefined) {
          this.reportBrowserNotificationTargetFailure("workspace-missing");
          return;
        }
        await this.workspaces.selectWorkspace(workspace, {
          sessionId: target.sessionId,
          updateUrl: false,
        });
        if (!isCurrent()) return;
      }

      this.setState({ mainView: "chat" });
      this.git.updatePolling();
      if (!isCurrent()) return;
      const finalWorkspace = this.state.selectedWorkspace;
      const finalSession = this.state.selectedSession;
      if (selectedMachineId(this.state) !== target.machineId
        || this.state.selectedProject?.id !== target.projectId
        || finalWorkspace?.id !== target.workspaceId
        || finalWorkspace.path !== identity.workspacePath
        || finalSession?.id !== target.sessionId
        || finalSession.cwd !== identity.workspacePath
        || this.state.mainView !== "chat") {
        this.reportBrowserNotificationTargetFailure(
          finalSession?.id === target.sessionId ? "workspace-missing" : "session-missing",
        );
        return;
      }
      if (!isCurrent()) return;
      this.rememberCurrentMachineNavigation();
      this.replaceRouteAndClearWorkspaceQuery({
        machineId: target.machineId,
        projectId: target.projectId,
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
        tool: undefined,
        view: "chat",
      });
    } catch (error) {
      if (!isCurrent()) return;
      console.warn("Failed to activate browser notification target", error);
      this.setState({ error: "Could not open the session for this browser notification." });
      throw error;
    } finally {
      this.routeRestoreDepth = Math.max(0, this.routeRestoreDepth - 1);
      if (this.browserNotificationRouteDeferral === owner) this.browserNotificationRouteDeferral = undefined;
    }
  }

  private reportBrowserNotificationTargetFailure(reason: "machine-unavailable" | "workspace-missing" | "session-missing"): void {
    const message = reason === "machine-unavailable"
      ? "The machine for this browser notification is unavailable."
      : reason === "workspace-missing"
        ? "The workspace for this browser notification is no longer available."
        : "The session for this browser notification is no longer available.";
    this.setState({ error: message });
  }

  private dismissBrowserNotificationOverlays(): void {
    this.settingsSection = undefined;
    writeSettingsSection(undefined, { replace: true });
    this.closeCompactActivityRail();
    const activeActivityRailId = this.activeActivityRailId;
    if (activeActivityRailId !== undefined) this.closeActivityRailItem(activeActivityRailId, this.activeActivityRailGeneration);
    this.closeSessionCleanupDialog();
    this.historyWindow = undefined;
    this.modelsConfigDialogOpen = false;
    this.skillsConfigDialogOpen = false;
    this.pluginsConfigDialogOpen = false;
    this.systemPromptDialogOpen = false;
    this.setState({
      actionPaletteOpen: false,
      projectDialogOpen: false,
      modelDialog: undefined,
      thinkingDialog: undefined,
      themeDialog: undefined,
    });
    this.closeProjectBrowser();
    this.closeProjectStatistics();
    this.closeSessionBrowser();
    this.closeMachineDialog();
    this.sessions.cancelCommand();
    this.sessions.closeTreeDialog();
    this.auth.closeDialog();
    this.handleCloseGitUpdateManagerPanel();
    this.handleCloseTerminalModal();
    const entry = this.recentProjectDialogEntry;
    const machineId = this.recentProjectDialogMachineId;
    if (entry !== undefined && machineId !== undefined) {
      this.closeRecentProjectDialog(machineId, entry, this.recentProjectDialogGeneration);
    }
  }

  private rememberCurrentMachineNavigation(): void {
    this.machineNavigation.remember(machineNavigationSnapshotFromState(this.state));
  }

  private syncWorkspaceRouteSurfaceToUrl(): void {
    this.writeWorkspaceRouteSurfaceToUrl(machineNavigationSnapshotFromState(this.state).surface);
  }

  private writeMachineNavigationSnapshotToUrl(snapshot: MachineNavigationSnapshot, options?: { replace?: boolean | undefined }): void {
    writeRoute(routeFromMachineNavigationSnapshot(snapshot), options);
    this.writeWorkspaceRouteSurfaceToUrl(snapshot.surface);
  }

  private writeWorkspaceRouteSurfaceToUrl(surface: WorkspaceRouteSurface): void {
    setNamespacedQueryKey(FILES_ROUTE_NAMESPACE, "file", surface.selectedFilePath, { replace: true });
    setNamespacedQueryKey(GIT_ROUTE_NAMESPACE, "diff", surface.selectedDiffPath, { replace: true });
    setNamespacedQueryKey(TERMINAL_ROUTE_NAMESPACE, "terminal", surface.selectedTerminalId, { replace: true });
  }

  private async selectMachineWithMemory(machine: Machine, options: { rememberCurrent?: boolean } = {}): Promise<void> {
    if (this.state.selectedMachine?.id === machine.id) return;
    if (options.rememberCurrent !== false && !this.routeRestoreInProgress) this.rememberCurrentMachineNavigation();
    const seq = ++this.machineNavigationRestoreSeq;
    const snapshot = this.machineNavigation.latest(machine.id) ?? emptyMachineNavigationSnapshot(machine.id);
    await this.restoreRouteFor(routeFromMachineNavigationSnapshot(snapshot), false, snapshot.surface, snapshot.view);
    if (seq !== this.machineNavigationRestoreSeq || this.state.selectedMachine?.id !== machine.id) return;
    if (this.shouldPreserveUnrestoredMachineNavigation(snapshot)) {
      this.machineNavigation.remember(snapshot);
      this.writeMachineNavigationSnapshotToUrl(snapshot);
      return;
    }
    this.updateUrl();
  }

  private shouldPreserveUnrestoredMachineNavigation(snapshot: MachineNavigationSnapshot): boolean {
    return snapshot.projectId !== undefined && this.state.selectedProject?.id !== snapshot.projectId && this.state.error !== "";
  }

  private openWorkspaceTool(tool: QualifiedContributionId) {
    this.cancelPendingNavigationSelection();
    if (tool === "core:workspace.terminal") this.terminalAutoStartWorkspaceId = this.state.selectedWorkspace?.id;
    this.setState({ workspaceTool: tool, mainView: tool });
    this.updateUrl();
    this.refreshSelectedWorkspaceTool(tool);
    this.git.updatePolling();
  }

  private openTerminal(options?: { terminalId?: string | undefined }): void {
    if (options?.terminalId !== undefined) this.selectTerminal(options.terminalId, { replace: true });
    this.openWorkspaceTool("core:workspace.terminal");
  }

  private terminalCommandRunsForOrigin(origin: string, machineId = selectedMachineId(this.state)): TerminalCommandRunsInternalRuntime {
    const key = machineScopedKey(machineId, origin);
    const existing = this.terminalCommandRunRuntimes.get(key);
    if (existing !== undefined) return existing;
    const baseRuntime = createTerminalCommandRunsRuntime(origin, {
      api: {
        runTerminalCommand: (runtimeOrigin, input) => terminalsApi.runTerminalCommand(runtimeOrigin, input, machineId),
        listCommandRuns: (filter) => terminalsApi.listCommandRuns(filter, machineId),
        getCommandRun: (runId) => terminalsApi.getCommandRun(runId, machineId),
      },
      openTerminal: (workspace, options) => { void this.openRuntimeTerminal(machineId, workspace, options); },
    });
    const runtime: TerminalCommandRunsInternalRuntime = {
      ...baseRuntime,
      runCommand: async (input) => {
        const handle = await baseRuntime.runCommand(input);
        this.recordProjectWork({ machineId, projectId: input.workspace.projectId });
        return handle;
      },
    };
    this.terminalCommandRunRuntimes.set(key, runtime);
    return runtime;
  }

  private async openRuntimeTerminal(machineId: string, workspace: Workspace | undefined, options?: { terminalId?: string | undefined }): Promise<boolean> {
    if (selectedMachineId(this.state) !== machineId || (workspace !== undefined && (this.state.selectedWorkspace?.id !== workspace.id || this.state.selectedProject?.id !== workspace.projectId))) {
      if (!this.routeRestoreInProgress) this.rememberCurrentMachineNavigation();
      await this.restoreRouteFor({
        machineId,
        projectId: workspace?.projectId,
        workspaceId: workspace?.id,
        sessionId: undefined,
        tool: "core:workspace.terminal",
        view: "core:workspace.terminal",
      }, false, { selectedTerminalId: options?.terminalId }, "core:workspace.terminal");
      if (selectedMachineId(this.state) !== machineId) {
        this.setState({ error: "Machine not found for terminal command run" });
        return false;
      }
    }
    this.openTerminal(options);
    return true;
  }

  private selectTerminal(terminalId: string | undefined, options?: { replace?: boolean | undefined }): void {
    this.rememberSelectedTerminal(terminalId);
    this.setState({ selectedTerminalId: terminalId });
    this.rememberCurrentMachineNavigation();
    this.writeSelectedTerminalToUrl(terminalId, options);
  }

  private rememberSelectedTerminal(terminalId: string | undefined): void {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return;
    if (terminalId === undefined) this.terminalSelection.forgetWorkspace(this.terminalWorkspaceKey(workspace));
    else this.terminalSelection.rememberTerminal(this.terminalWorkspaceKey(workspace), terminalId);
  }

  private writeSelectedTerminalToUrl(terminalId: string | undefined, options?: { replace?: boolean | undefined }): void {
    setNamespacedQueryKey(TERMINAL_ROUTE_NAMESPACE, "terminal", terminalId, options);
  }

  private terminalWorkspaceKey(workspace: Workspace): string {
    return `${selectedMachineId(this.state)}:${workspace.path}`;
  }

  private selectMainView(view: AppState["mainView"], options?: { preserveNavigationSelection?: boolean }): void {
    if (view !== "navigation" && view !== "chat") {
      this.openWorkspaceTool(view);
      return;
    }
    if (options?.preserveNavigationSelection !== true) this.cancelPendingNavigationSelection();
    this.setState({ mainView: view });
    this.updateUrl();
    this.git.updatePolling();
  }

  private openSettings(section: SettingsSection = "general"): void {
    this.settingsSection = section;
    writeSettingsSection(section);
  }

  private closeSettings(): void {
    this.settingsSection = undefined;
    writeSettingsSection(undefined);
  }

  private navigateSettings(section: SettingsSection): void {
    this.settingsSection = section;
    writeSettingsSection(section);
  }

  private restoreSettingsRoute(): void {
    this.settingsSection = readSettingsSection();
  }

  private handleWorkspaceChange(previous: AppState, next: AppState) {
    const scopeChanged = workspaceScopeChanged(previous, next);
    if (previous.selectedWorkspace?.id === next.selectedWorkspace?.id) {
      if (scopeChanged) {
        this.synchronizeMemoryPollingForSelectedWorkspace();
        this.synchronizeLearnedSkillsPollingForSelectedWorkspace();
        this.synchronizeWorkspaceTasksObservationForSelectedWorkspace();
      }
      return;
    }
    this.starterSessionDefaults = undefined;
    this.resetStarterModelPolicyForScopeChange();
    this.terminalAutoStartWorkspaceId = undefined;
    this.activeTerminalIds.clear();
    const selectedTerminalId = this.routeRestoreInProgress ? this.restoringRouteTerminalId : next.selectedWorkspace === undefined ? undefined : this.terminalSelection.latestTerminalId(this.terminalWorkspaceKey(next.selectedWorkspace));
    this.setState({ activeTerminalCount: 0, selectedTerminalId });
    if (!this.routeRestoreInProgress) {
      this.rememberCurrentMachineNavigation();
      this.writeSelectedTerminalToUrl(selectedTerminalId, { replace: true });
    }
    if (next.selectedWorkspace === undefined) {
      this.synchronizeMemoryPollingForSelectedWorkspace();
      this.synchronizeLearnedSkillsPollingForSelectedWorkspace();
      this.synchronizeWorkspaceTasksObservationForSelectedWorkspace();
      return;
    }
    void this.refreshActiveTerminals(next.selectedWorkspace);
    void this.refreshWorkspaceDeletionRuns();
    this.refreshSelectedWorkspaceTool(next.workspaceTool);
    this.git.updatePolling();
    this.synchronizeMemoryPollingForSelectedWorkspace();
    this.synchronizeLearnedSkillsPollingForSelectedWorkspace();
    this.synchronizeWorkspaceTasksObservationForSelectedWorkspace();
  }

  private async loadStarterSessionDefaults(
    workspace: Workspace,
    options: {
      awaitModelTierCatalog?: boolean;
      expectedSelectionGeneration?: number;
    } = {},
  ): Promise<void> {
    const machineId = selectedMachineId(this.state);
    const seq = ++this.starterSessionDefaultsSeq;
    const useV2 = this.starterModelPolicySelectionSupported(machineId);
    const isCurrent = () => (
      seq === this.starterSessionDefaultsSeq
      && selectedMachineId(this.state) === machineId
      && this.state.selectedWorkspace?.id === workspace.id
      && this.state.selectedWorkspace.path === workspace.path
      && (
        options.expectedSelectionGeneration === undefined
        || this.starterModelPolicySelectionGeneration === options.expectedSelectionGeneration
      )
    );
    try {
      const defaults = useV2
        ? await sessionsApi.sessionDefaultsV2(workspace.path, machineId)
        : await sessionsApi.sessionDefaults(workspace.path, machineId);
      if (!isCurrent()) return;
      const previousDefaults = this.starterSessionDefaults;
      this.starterSessionDefaults = defaults;
      this.starterNotice = undefined;
      this.starterModelPolicyPreferenceReadError = defaults.starterModelPolicyPreferenceError ?? "";
      const current = this.starterModelPolicy;
      if (current === undefined || (useV2 && !isSessionDefaultsV2Response(previousDefaults))) {
        this.starterModelPolicy = seedStarterModelPolicyDraft(defaults);
      } else if (!useV2) {
        this.starterModelPolicy = relinkStarterExactBranch(current, defaults);
      } else {
        this.starterModelPolicy = current;
      }
      this.completeStarterModelPolicyFromActiveTier();
      const draft = this.starterModelPolicy;
      const catalogMissing = this.selectedMachineModelTierCatalog() === undefined;
      if (
        catalogMissing
        && (useV2 || (draft.mode === "tiered" && !this.modelTierCatalogLoading))
      ) {
        const catalogLoad = this.ensureModelTierCatalog(machineId);
        if (options.awaitModelTierCatalog === true) await catalogLoad;
        else void catalogLoad;
      }
    } catch (error) {
      if (isCurrent()) {
        console.warn("Failed to load Pi session defaults", error);
        this.publishStarterNotice(starterFailureNotice(
          "defaults-failed",
          `Could not load this workspace's model defaults. ${errorMessage(error)}`,
          { machineId, workspaceId: workspace.id },
        ));
      }
    }
  }

  private syncSessionUnreadMachines(): void {
    if (!this.unreadConnected) {
      const empty = new Set<string>();
      this.sessionUnread.retainMachines(empty);
      try { this.browserNotifications?.retainMachines(empty); } catch (error) {
        console.warn("Failed to retain browser notification machines", error);
      }
      return;
    }
    const machineIds = new Set(this.state.machines.map((machine) => machine.id));
    this.sessionUnread.retainMachines(machineIds);
    try { this.browserNotifications?.retainMachines(machineIds); } catch (error) {
      console.warn("Failed to retain browser notification machines", error);
    }
    for (const machineId of machineIds) {
      const runtime = this.state.machineRuntimes[machineId];
      if (runtime === undefined) continue;
      const capability: SessionUnreadCapabilityState = this.unreadRuntimeRefreshes.has(machineId) || !runtime.ok
        ? "unknown"
        : supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsUnread)
          ? "supported"
          : "unsupported";
      const changed = this.sessionUnread.setCapability(machineId, capability);
      try { this.browserNotifications?.setCapability(machineId, capability); } catch (error) {
        console.warn("Failed to mirror browser notification capability", error);
      }
      if (changed) void this.sessionUnread.refresh(machineId);
    }
  }

  private async renegotiateUnreadMachines(): Promise<void> {
    if (!this.unreadConnected) return;
    const machineIds = new Set(this.state.machines.map((machine) => machine.id));
    machineIds.add(selectedMachineId(this.state));
    await Promise.all([...machineIds].map(async (machineId) => { await this.renegotiateUnreadMachine(machineId); }));
  }

  private renegotiateUnreadMachine(machineId: string): Promise<MachineRuntime | undefined> {
    const existing = this.unreadRuntimeRefreshes.get(machineId);
    if (existing !== undefined) return existing;
    this.sessionUnread.setCapability(machineId, "unknown");
    try { this.browserNotifications?.setCapability(machineId, "unknown"); } catch (error) {
      console.warn("Failed to mirror browser notification capability", error);
    }
    const refresh = Promise.resolve().then(() => this.machines.refreshMachineRuntime(machineId));
    this.unreadRuntimeRefreshes.set(machineId, refresh);
    const finishRefresh = (runtime: MachineRuntime | undefined) => {
      if (this.unreadRuntimeRefreshes.get(machineId) !== refresh) return;
      this.unreadRuntimeRefreshes.delete(machineId);
      if (!this.unreadConnected) return;
      if (runtime !== undefined) this.syncSessionUnreadMachines();
      else {
        this.sessionUnread.setCapability(machineId, "unknown");
        try { this.browserNotifications?.setCapability(machineId, "unknown"); } catch (error) {
          console.warn("Failed to mirror browser notification capability", error);
        }
      }
    };
    void refresh.then(finishRefresh, () => { finishRefresh(undefined); });
    return refresh;
  }

  private connectRealtime(): void {
    const machineId = selectedMachineId(this.state);
    this.realtime.connect(
      (event) => { this.handleRealtimeEvent(machineId, event); },
      () => {
        if (selectedMachineId(this.state) !== machineId) return;
        void this.workspaces.refreshSessionLists(undefined, machineId, "background");
        void this.renegotiateUnreadMachine(machineId);
        const workspace = this.state.selectedWorkspace;
        if (workspace !== undefined) void this.refreshActiveTerminals(workspace);
        void this.refreshWorkspaceActivity(machineId);
        void this.projectCatalog.refresh();
      },
      machineId,
    );
  }

  private syncMachineActivitySubscriptions(): void {
    const desiredMachineIds = this.machineActivitySubscriptionIds();
    for (const [machineId, socket] of this.machineRealtimeSockets.entries()) {
      if (desiredMachineIds.has(machineId)) continue;
      socket.close();
      this.machineRealtimeSockets.delete(machineId);
    }
    for (const machineId of desiredMachineIds) {
      if (this.machineRealtimeSockets.has(machineId)) continue;
      const socket = new RealtimeSocket();
      socket.connect(
        (event) => { this.handleMachineActivityEvent(machineId, event); },
        () => {
          void this.renegotiateUnreadMachine(machineId);
          void this.refreshWorkspaceActivity(machineId);
        },
        machineId,
      );
      this.machineRealtimeSockets.set(machineId, socket);
    }
  }

  private closeMachineActivitySockets(): void {
    for (const socket of this.machineRealtimeSockets.values()) socket.close();
    this.machineRealtimeSockets.clear();
  }

  private machineActivitySubscriptionIds(): Set<string> {
    const selected = selectedMachineId(this.state);
    return new Set(this.state.machines
      .filter((machine) => machine.id !== selected)
      .filter((machine) => shouldSubscribeToMachineActivity(machine, this.state.machineStatuses[machine.id]))
      .map((machine) => machine.id));
  }

  private handleMachineActivityEvent(machineId: string, event: BrowserRealtimeEvent): void {
    if (event.type === "sessions.unread") {
      this.forwardBrowserNotificationSocketEvent(machineId, event);
      this.sessionUnread.applyEvent(machineId, event);
    } else if (event.type === "workspace.activity") this.activity.applyWorkspaceActivity(event.activity, machineId);
  }

  private handleRealtimeEvent(machineId: string, event: BrowserRealtimeEvent): void {
    if (selectedMachineId(this.state) !== machineId) return;
    if (event.type === "sessions.changed") void this.workspaces.refreshSessionLists([event.cwd], machineId, "background");
    else if (event.type === "sessions.unread") {
      this.forwardBrowserNotificationSocketEvent(machineId, event);
      this.sessionUnread.applyEvent(machineId, event);
    } else if (event.type === "workspace.activity") this.activity.applyWorkspaceActivity(event.activity);
    else if (isTerminalEvent(event)) {
      this.applyTerminalEvent(event);
      if (event.type === "terminal.exited") void this.refreshWorkspaceDeletionRuns();
    } else this.sessions.applyGlobalEvent(event);
  }

  private applyTerminalEvent(event: TerminalUiEvent): void {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return;
    const cwd = event.type === "terminal.closed" ? event.cwd : event.terminal.cwd;
    if (cwd !== workspace.path) return;
    if (event.type === "terminal.created" && !event.terminal.exited) this.activeTerminalIds.add(event.terminal.id);
    else this.activeTerminalIds.delete(event.type === "terminal.closed" ? event.terminalId : event.terminal.id);
    if (event.type === "terminal.closed") {
      this.terminalSelection.forgetTerminal(event.terminalId);
      if (this.state.selectedTerminalId === event.terminalId) this.selectTerminal(undefined, { replace: true });
    }
    this.setState({ activeTerminalCount: this.activeTerminalIds.size });
  }

  private async refreshActiveTerminals(workspace: Workspace): Promise<void> {
    const machineId = selectedMachineId(this.state);
    try {
      const terminals = await terminalsApi.terminals(workspace.projectId, workspace.id, machineId);
      if (selectedMachineId(this.state) !== machineId || this.state.selectedWorkspace?.id !== workspace.id) return;
      this.activeTerminalIds.clear();
      for (const terminal of terminals) {
        if (!terminal.exited) this.activeTerminalIds.add(terminal.id);
      }
      this.setState({ activeTerminalCount: this.activeTerminalIds.size });
    } catch (error) {
      this.setState({ error: String(error) });
    }
  }

  private handleActivityTransition(previous: AppState, next: AppState) {
    const wasActive = isActive(previous);
    const nowActive = isActive(next);
    if (wasActive && !nowActive) {
      this.setState({ fileTreeStale: true, gitStale: true });
      this.refreshSelectedWorkspaceTool(this.state.workspaceTool);
    }
  }

  private handleMachineChange(previous: AppState, next: AppState): void {
    if ((previous.selectedMachine?.id ?? "local") === (next.selectedMachine?.id ?? "local")) return;
    this.closeRecentProjectDialogForMachineChange();
    this.closeProjectStatistics();
    this.projectActivityOwnership.handleSelectedMachineChanged();
    const pendingMachineId = this.pendingRemoteRouteRestore?.machineId ?? "local";
    if (pendingMachineId !== (next.selectedMachine?.id ?? "local")) this.clearPendingRemoteRouteRestore();
    this.sessions.clearActiveSession();
    this.starterSessionDefaults = undefined;
    this.resetStarterModelPolicyForScopeChange();
    this.resetModelTierCatalogForMachineChange();
    this.realtime.close();
    this.connectRealtime();
    this.activeTerminalIds.clear();
    this.sessionCleanupDialog = undefined;
    this.setState({ piWebUiStatus: undefined });
    this.git.updatePolling();
    void this.recentProjects.load();
    void this.loadPluginsForSelectedMachine();
    const workspace = next.selectedWorkspace;
    if (workspace !== undefined && this.shouldShowSessionStartScreen(next)) {
      void this.loadStarterSessionDefaults(workspace);
    }
  }

  private refreshSelectedWorkspaceTool(tool: QualifiedContributionId): void {
    if (tool === "core:workspace.files") void this.files.refreshFiles();
    if (tool === "core:workspace.git") void this.git.refreshGit();
  }

  private renderWorkspacePanel() {
    const emptyState = this.state.selectedWorkspace === undefined ? this.workspacePanelEmptyState() : undefined;
    return html`
      <workspace-panel
        id="workspace-panel"
        .emptyState=${emptyState}
        .tool=${this.state.workspaceTool}
        .tabs=${this.resolvedWorkspacePanelTabs()}
        .hiddenTools=${this.hiddenWorkspacePanelTools()}
        .onSelectTool=${(tool: QualifiedContributionId) => { this.openWorkspaceTool(tool); }}
      ></workspace-panel>
    `;
  }

  /**
   * Recent Projects is machine-level, so it is offered whenever a machine is
   * selected and must not depend on a WorkspacePanelContext. Workspace and plugin
   * tabs still require a selected workspace and keep their existing context.
   */
  private resolvedWorkspacePanelTabs(): ResolvedWorkspacePanelTab[] {
    const tabs: ResolvedWorkspacePanelTab[] = [{
      id: "core:recent-projects",
      title: "Recent Projects",
      icon: renderBuiltinTabIcon("history"),
      render: () => this.renderRecentProjectsTab(),
    }];
    const panels = this.plugins.getWorkspacePanels();
    this.synchronizeWorkspaceTasksObservationForSelectedWorkspace(panels);
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return tabs;
    const context = this.createWorkspacePanelContext(workspace);
    for (const panel of panels) {
      if (!(panel.visible?.(context) ?? true)) continue;
      const badge = panel.badge?.(context);
      tabs.push({
        id: panel.id,
        title: panel.title,
        ...(panel.icon === undefined ? {} : { icon: panel.icon }),
        ...(badge === undefined ? {} : { badge }),
        render: () => panel.id === "core:workspace.terminal" ? this.renderWorkspaceTerminalTab(context) : panel.render(context),
      });
    }
    return tabs;
  }

  /**
   * The app shell owns the terminal tab render so it can bind accepted terminal
   * work without widening the public plugin panel context.
   */
  private renderWorkspaceTerminalTab(context: WorkspacePanelContext): TemplateResult {
    const workTarget: ProjectWorkTarget = { machineId: context.machine.id, projectId: context.workspace.projectId };
    const recordWork = () => { this.recordProjectWork(workTarget); };
    return html`<terminal-panel .workspace=${context.workspace} .machineId=${context.machine.id} .selectedTerminalId=${context.selectedTerminalId} .autoStart=${context.terminalAutoStart} .onSelectTerminal=${context.onSelectTerminal} .onStarted=${recordWork} .onInput=${recordWork}></terminal-panel>`;
  }

  private renderRecentProjectsTab(): TemplateResult {
    return html`
      <recent-projects-panel
        .state=${this.recentProjects.state}
        .projects=${this.state.projects}
        .workspacesByProjectId=${this.state.workspacesByProjectId}
        .activities=${this.state.workspaceActivities}
        .selectedProjectId=${this.state.selectedProject?.id}
        .onOpenRegistered=${(project: Project) => {
          this.cancelPendingNavigationSelection();
          void this.workspaces.selectProject(project);
        }}
        .onOpenClosed=${(entry: RecentProjectEntry, restoreFocus: () => void) => {
          this.openRecentProjectDialog(entry, "closed-actions", restoreFocus, restoreFocus);
        }}
        .onRemoveRequested=${(entry: RecentProjectEntry, cancelFocus: () => void, removalFocus: () => void) => {
          this.openRecentProjectDialog(entry, "removal-confirmation", cancelFocus, removalFocus);
        }}
        .onRetry=${() => { void this.recentProjects.retry(); }}
      ></recent-projects-panel>
    `;
  }

  private renderNavigationPanelEdgeControl() {
    const constraints = this.resizablePanelConstraints("navigation");
    return html`
      <app-panel-edge-control
        side="navigation"
        controls="navigation-panel"
        resizeLabel="Resize navigation panel"
        expandLabel="Expand navigation panel"
        collapseLabel="Collapse navigation panel"
        .collapsed=${this.panelCollapse.navigationPanelCollapsed}
        .resizable=${!this.appShell.isMobileNavigationLayout}
        .panelWidth=${this.panelResize.panelWidth("navigation")}
        .minWidth=${constraints.minWidth}
        .maxWidth=${constraints.maxWidth}
        .onToggle=${() => { this.panelCollapse.toggleNavigationPanel(); }}
        .onResizeStart=${() => this.startPanelResize("navigation")}
        .onResize=${(width: number) => { this.panelResize.resizePanel("navigation", width, { persist: false }); }}
        .onResizeEnd=${() => { this.panelResize.persistPanelSizes(); }}
        .onReset=${() => { this.resetResizablePanel("navigation"); }}
      ></app-panel-edge-control>
    `;
  }

  private renderWorkspacePanelEdgeControl() {
    const constraints = this.resizablePanelConstraints("workspace");
    return html`
      <app-panel-edge-control
        side="workspace"
        controls="workspace-panel"
        resizeLabel="Resize workspace panel"
        expandLabel="Expand workspace panel"
        collapseLabel="Collapse workspace panel"
        .collapsed=${this.panelCollapse.workspacePanelCollapsed}
        .resizable=${!this.appShell.isMobileNavigationLayout}
        .panelWidth=${this.panelResize.panelWidth("workspace")}
        .minWidth=${constraints.minWidth}
        .maxWidth=${constraints.maxWidth}
        .onToggle=${() => { this.panelCollapse.toggleWorkspacePanel(); }}
        .onResizeStart=${() => this.startPanelResize("workspace")}
        .onResize=${(width: number) => { this.panelResize.resizePanel("workspace", width, { persist: false }); }}
        .onResizeEnd=${() => { this.panelResize.persistPanelSizes(); }}
        .onReset=${() => { this.resetResizablePanel("workspace"); }}
      ></app-panel-edge-control>
    `;
  }

  private startPanelResize(side: ResizablePanelSide): number {
    if (side === "navigation") this.panelCollapse.expandNavigationPanel();
    else this.panelCollapse.expandWorkspacePanel();
    return this.measuredPanelWidth(side) ?? this.panelResize.panelWidth(side);
  }

  private resizablePanelConstraints(side: ResizablePanelSide): PanelResizeConstraints {
    const constraints = this.panelResize.constraints(side);
    return {
      ...constraints,
      maxWidth: this.resizablePanelMaxWidth(side, constraints),
    };
  }

  private resizablePanelMaxWidth(side: ResizablePanelSide, constraints: PanelResizeConstraints): number {
    const shellWidth = this.getBoundingClientRect().width || (typeof window === "undefined" ? 0 : window.innerWidth);
    if (shellWidth <= 0) return constraints.maxWidth;

    const otherPanelWidth = this.oppositeResizablePanelWidth(side);
    const maxWidth = Math.floor(shellWidth - otherPanelWidth - PANEL_EDGE_COLUMNS_WIDTH_PX - MIN_RESIZABLE_CHAT_WIDTH_PX);
    return Math.max(constraints.minWidth, Math.min(constraints.maxWidth, maxWidth));
  }

  private oppositeResizablePanelWidth(side: ResizablePanelSide): number {
    const otherSide: ResizablePanelSide = side === "navigation" ? "workspace" : "navigation";
    if (this.isResizablePanelCollapsedOrStacked(otherSide)) return 0;
    return this.measuredPanelWidth(otherSide) ?? this.panelResize.panelWidth(otherSide);
  }

  private isResizablePanelCollapsedOrStacked(side: ResizablePanelSide): boolean {
    if (side === "navigation") return this.panelCollapse.navigationPanelCollapsed;
    return this.panelCollapse.workspacePanelCollapsed || !this.isDesktopSideBySideLayout();
  }

  private isDesktopSideBySideLayout(): boolean {
    if (typeof window === "undefined" || !("matchMedia" in window)) return true;
    return window.matchMedia(DESKTOP_SIDE_BY_SIDE_MEDIA_QUERY).matches;
  }

  private measuredPanelWidth(side: ResizablePanelSide): number | undefined {
    const element = side === "navigation" ? this.navigationPanelFrame : this.workspacePanelFrame;
    const width = element?.getBoundingClientRect().width;
    return width === undefined || width <= 0 ? undefined : width;
  }

  private resetResizablePanel(side: ResizablePanelSide): void {
    this.panelResize.resetPanel(side);
  }

  private resetResizablePanels(): void {
    this.panelResize.resetPanels();
  }

  private canDeleteArchivedSessions(): boolean {
    const runtime = this.selectedMachineRuntime();
    // COMPAT-CAP sessions.deleteArchived: older federated machines may support
    // the legacy DELETE route without advertising runtime capabilities. Only
    // block when capability discovery succeeds and reports no support.
    return runtime?.ok !== true || supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsDeleteArchived);
  }

  private get projectStatisticsAvailable(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.projectUsageStatistics);
  }

  private canReloadSessions(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsReload);
  }

  private canReorderSessions(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true
      && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsReorder);
  }

  private canClearServerQueue(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsClearQueue);
  }

  private canMessageActions(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsMessageActions);
  }

  private canViewSystemPrompt(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsSystemPrompt);
  }

  private canCleanupSessions(): boolean {
    const runtime = this.selectedMachineRuntime();
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsCleanup);
  }

  private hasAuthoritativeSessionPersistence(): boolean {
    return runtimeHasAuthoritativeSessionPersistence(this.selectedMachineRuntime());
  }

  private supportsWorkspaceFileSuggestions(machineId = selectedMachineId(this.state)): boolean {
    if (machineId === "local") return true;
    // COMPAT-CAP workspace.fileSuggestions: remote machines without this
    // capability stay on the legacy cwd-based /files route.
    const runtime = this.state.machineRuntimes[machineId];
    return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.workspaceFileSuggestions);
  }

  /**
   * COMPAT-CAP sessions.modelPolicy: the dedicated capability requires both web
   * and sessiond, and is never inferred from `settings.modelTiers` or
   * `settings.selectedMachine`. A remote peer whose runtime has not been
   * negotiated yet stays unsupported, so no unsupported request is issued and
   * the composer keeps its previous Exact-only model/thinking controls.
   */
  private sessionModelPolicySupported(machineId = selectedMachineId(this.state)): boolean {
    return sessionModelPolicySupportedForState(this.state, machineId);
  }

  private starterModelPolicySelectionSupported(machineId = selectedMachineId(this.state)): boolean {
    return starterModelPolicySelectionSupportedForState(this.state, machineId);
  }

  private starterModelPolicyLightweightFallbackSupported(machineId = selectedMachineId(this.state)): boolean {
    return lightweightModelPolicyFallbackSupportedForState(this.state, machineId);
  }

  private handleStarterModelPolicyCapabilityChange(previous: AppState, next: AppState): void {
    const machineId = selectedMachineId(next);
    if (
      selectedMachineId(previous) !== machineId
      || starterModelPolicySelectionSupportedForState(previous, machineId)
      || !starterModelPolicySelectionSupportedForState(next, machineId)
      || !this.shouldShowSessionStartScreen(next)
    ) return;
    const workspace = next.selectedWorkspace;
    if (workspace !== undefined) void this.loadStarterSessionDefaults(workspace);
  }

  private starterModelPolicyPreferenceScope(): StarterModelPolicyPreferenceWriteScope | undefined {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return undefined;
    return { machineId: selectedMachineId(this.state), cwd: workspace.path };
  }

  private starterModelPolicyPreferenceScopeMatchesCurrentSelection(
    scope: StarterModelPolicyPreferenceWriteScope,
  ): boolean {
    const current = this.starterModelPolicyPreferenceScope();
    return current?.machineId === scope.machineId && current.cwd === scope.cwd;
  }

  private handleStarterModelPolicyConfirmed(event: StarterModelPolicyConfirmedEvent): void {
    const scope: StarterModelPolicyPreferenceWriteScope = {
      machineId: event.machineId,
      cwd: event.session.cwd,
    };
    const scopeMatchesCurrentSelection = this.starterModelPolicyPreferenceScopeMatchesCurrentSelection(scope);
    if (
      scopeMatchesCurrentSelection
      && this.state.selectedSession?.id === event.session.id
      && this.state.selectedSession.cwd === event.session.cwd
    ) {
      if (event.reason === "policy-save") {
        this.starterModelPolicy = modelPolicyDraftFromPolicy(event.policy);
      }
      this.starterModelPolicyPreferenceReadError = "";
      this.confirmedStarterModelPolicyUiScope = scope;
      this.confirmedStarterModelPolicyUiGeneration = this.starterModelPolicySelectionGeneration;
    } else if (
      scopeMatchesCurrentSelection
      && (
        this.confirmedStarterModelPolicyUiScope !== undefined
        || this.confirmedStarterModelPolicyUiGeneration !== undefined
      )
    ) {
      // The writer is workspace-scoped, so a confirmation for another session
      // would otherwise publish its outcome through the current session's owner.
      this.confirmedStarterModelPolicyUiScope = undefined;
      this.confirmedStarterModelPolicyUiGeneration = undefined;
      this.requestUpdate();
    }
    void this.confirmedStarterModelPolicyPreferenceWriter.write(
      scope,
      event.session,
      event.reason === "creation"
        ? { reason: "creation", requestedPolicy: event.requestedPolicy }
        : { reason: "policy-save" },
    );
  }

  private handleStarterModelPolicySubstitution(event: StarterModelPolicySubstitutionEvent): void {
    const workspace = this.state.workspaces.find((candidate) => candidate.path === event.session.cwd);
    if (workspace === undefined) return;
    this.publishStarterNotice(starterPolicyFallbackNotice(
      `Session started with the Lightweight utility model (${event.confirmed.resolved.model.provider}/${event.confirmed.resolved.model.id}) because the remembered model was unavailable.`,
      { machineId: event.machineId, workspaceId: workspace.id },
    ));
  }

  private handleConfirmedStarterModelPolicyRemembered(
    scope: StarterModelPolicyPreferenceWriteScope,
    preference: StarterModelPolicyPreference,
    context: ConfirmedPreferenceWriteContext,
  ): void {
    if (context.reason === "policy-save") return;
    if (!this.starterModelPolicyPreferenceScopeMatchesCurrentSelection(scope)) return;
    const draft = this.starterModelPolicy;
    if (draft === undefined) return;
    if (!sameStarterModelPolicyDraft(draft, modelPolicyDraftFromPolicy(context.requestedPolicy))) return;
    this.starterModelPolicy = modelPolicyDraftFromPolicy(preference);
    // Ownership is claimed by the confirmation event for the current selection
    // and dropped when a sibling session in this workspace confirms. A late
    // remember result must not re-claim it: the writer is workspace-scoped, so
    // the outcome it reports may belong to the sibling's confirmation.
    this.requestUpdate();
  }

  private starterNoticeScope(): StarterNoticeScope | undefined {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return undefined;
    return { machineId: selectedMachineId(this.state), workspaceId: workspace.id };
  }

  private publishStarterNotice(notice: StarterNotice): void {
    // Async starter work may settle after selection changes; the single notice
    // slot belongs exclusively to the currently selected starter scope.
    const currentScope = this.starterNoticeScope();
    if (
      currentScope?.machineId !== notice.scope.machineId
      || currentScope.workspaceId !== notice.scope.workspaceId
    ) return;
    this.starterNotice = notice;
  }

  /**
   * Drop a notice the current render would no longer show, rather than leaving it
   * hidden behind a live gate.
   *
   * A `"policy-blocked"` notice then means strictly "the user's last Start attempt
   * was refused", so a later external repair-and-rebreak cannot make a stale
   * refusal reappear without a fresh attempt. This runs in `willUpdate()` because
   * the live `blockedReason` also changes from catalog loads and scope changes the
   * notice itself never observes.
   */
  private syncStarterNotice(): void {
    const notice = this.starterNotice;
    if (notice === undefined) return;
    if (shouldRetainStarterNotice(notice, this.starterNoticeScope(), this.starterModelPolicyInputs()?.status.blockedReason)) return;
    this.starterNotice = undefined;
  }

  private starterModelPolicyPreferenceSupported(machineId: string): boolean {
    const runtime = this.state.machineRuntimes[machineId];
    return runtime?.ok === true
      && supportsPiWebUiCapability(
        runtime,
        PI_WEBUI_CAPABILITIES.sessionsModelPolicyDefaults,
      );
  }

  private persistStarterModelPolicyPreference(draft: SessionModelPolicyDraft): void {
    const scope = this.starterModelPolicyPreferenceScope();
    const preference = starterModelPolicyPreferenceFromDraft(draft);
    if (
      scope === undefined
      || preference === undefined
      || !this.starterModelPolicyPreferenceSupported(scope.machineId)
    ) return;
    void this.starterModelPolicyPreferenceWriter.write(scope, preference);
  }

  /**
   * Fetch the selected machine's tier catalog for whichever policy control is
   * open. Two independent guards protect the single shared field: the response
   * must still belong to the machine (and, unless the caller asked for the
   * machine-only scope, the workspace) it was issued for, and it must be the
   * newest issued request, so neither a machine/workspace switch nor a slow
   * earlier response can publish a catalog the user is no longer looking at.
   * The resolved boolean is true only when this request published.
   */
  private loadModelTierCatalog(
    machineId: string,
    guard: ModelTierCatalogLoadGuard = "machine-workspace",
  ): Promise<boolean> {
    const workspaceId = this.state.selectedWorkspace?.id;
    const seq = ++this.modelTierCatalogSeq;
    const promise = this.performModelTierCatalogLoad(machineId, workspaceId, seq, guard);
    this.modelTierCatalogLoad = { machineId, workspaceId, promise };
    const clear = () => {
      if (this.modelTierCatalogLoad?.promise === promise) this.modelTierCatalogLoad = undefined;
    };
    void promise.then(clear, clear);
    return promise;
  }

  private async performModelTierCatalogLoad(
    machineId: string,
    workspaceId: string | undefined,
    seq: number,
    guard: ModelTierCatalogLoadGuard,
  ): Promise<boolean> {
    const isCurrent = () => (
      seq === this.modelTierCatalogSeq
      && selectedMachineId(this.state) === machineId
      && (guard === "machine" || this.state.selectedWorkspace?.id === workspaceId)
    );
    this.modelTierCatalogLoading = true;
    this.modelTierCatalogError = "";
    try {
      const catalog = await modelTiersApi.settings(machineId);
      if (!isCurrent()) return false;
      this.publishMachineModelTierCatalog(machineId, catalog);
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      this.modelTierCatalogError = errorMessage(error);
      return false;
    } finally {
      if (seq === this.modelTierCatalogSeq) this.modelTierCatalogLoading = false;
    }
  }

  private ensureModelTierCatalog(machineId: string): Promise<boolean> {
    if (this.selectedMachineModelTierCatalog() !== undefined) return Promise.resolve(true);
    const workspaceId = this.state.selectedWorkspace?.id;
    const current = this.modelTierCatalogLoad;
    if (current?.machineId === machineId && current.workspaceId === workspaceId) {
      return current.promise;
    }
    return this.loadModelTierCatalog(machineId);
  }

  /**
   * Drop the starter draft when the selection it was derived from changes. The
   * draft belongs to one workspace's defaults and confirmations, so it must not
   * survive into another workspace and silently start with the previous scope's
   * policy. `loadStarterSessionDefaults()` seeds the new scope after its guarded
   * defaults response arrives.
   */
  private resetStarterModelPolicyForScopeChange(): void {
    this.starterSessionDefaultsSeq += 1;
    this.starterModelPolicySelectionGeneration += 1;
    this.starterModelPolicy = undefined;
    this.starterModelPolicyPreferenceReadError = "";
    this.starterNotice = undefined;
    this.modelTierCatalogError = "";
  }

  /**
   * The catalog is a per-machine projection, so a machine change invalidates it
   * outright. In-flight loads are already dropped by their machine guard; the
   * sequence bump makes that explicit and keeps the loading flag honest.
   */
  private resetModelTierCatalogForMachineChange(): void {
    this.modelTierCatalogSeq += 1;
    this.modelTierCatalogLoad = undefined;
    this.modelTierCatalogMachineId = undefined;
    this.modelTierCatalog = undefined;
    this.modelTierCatalogLoading = false;
    this.modelTierCatalogError = "";
  }

  /**
   * Publish a successful catalog read, ladder save, or Models-dialog refresh as
   * the selected machine's catalog so the composer's controls update without a
   * reload. A publish supersedes any load still in flight: the sequence bump
   * retires it (it can no longer publish, and its `finally` skips the loading
   * flag, which is why the flag is cleared here) and the shared load handle is
   * dropped. A publish for a machine the user is not viewing is ignored because
   * the catalog is a per-machine projection.
   */
  private publishMachineModelTierCatalog(machineId: string, catalog: ModelTierSettingsResponse): void {
    if (selectedMachineId(this.state) !== machineId) return;
    this.modelTierCatalogMachineId = machineId;
    this.modelTierCatalog = catalog;
    this.modelTierCatalogError = "";
    this.modelTierCatalogSeq += 1;
    this.modelTierCatalogLoad = undefined;
    this.modelTierCatalogLoading = false;
    this.completeStarterModelPolicyFromActiveTier();
  }

  /**
   * `ladderValid` and `blockedReason` in the published session status are
   * computed server-side and stale after a tier-catalog change, so re-read the
   * active policy only when the composer is actually showing it.
   */
  private revalidateActiveModelPolicyAfterTierCatalogChange(): void {
    if (activePolicyComposerScope(this.state) !== undefined) void this.sessions.loadModelPolicy();
  }

  private handleModelTiersSaved(machineId: string, response: ModelTierSettingsResponse): void {
    if (selectedMachineId(this.state) !== machineId) return;
    this.publishMachineModelTierCatalog(machineId, response);
    this.revalidateActiveModelPolicyAfterTierCatalogChange();
  }

  private handleModelsConfigSaved(): void {
    void this.refreshModelTierCatalogAfterModelsSave();
  }

  /**
   * A Models-dialog save changed this machine's `models.json`, so re-read the
   * machine-global tier catalog even when one is already published and publish
   * it as the current projection. Only a successful publish revalidates the
   * active session policy, so a failed refresh cannot mask the catalog
   * diagnostic with a policy error.
   */
  private async refreshModelTierCatalogAfterModelsSave(): Promise<void> {
    const machineId = selectedMachineId(this.state);
    const published = await this.loadModelTierCatalog(machineId, "machine");
    if (published) this.revalidateActiveModelPolicyAfterTierCatalogChange();
  }

  private completeStarterModelPolicyFromActiveTier(): void {
    const defaults = this.starterSessionDefaults;
    const draft = this.starterModelPolicy;
    const catalog = this.selectedMachineModelTierCatalog();
    if (defaults === undefined || draft === undefined || catalog === undefined) return;
    const completed = completeUnownedStarterExactFromActiveTier(draft, defaults, catalog);
    if (!sameStarterModelPolicyDraft(draft, completed)) this.starterModelPolicy = completed;
  }

  /** The loaded catalog, only when it belongs to the currently selected machine. */
  private selectedMachineModelTierCatalog(): ModelTierSettingsResponse | undefined {
    if (this.modelTierCatalogMachineId !== selectedMachineId(this.state)) return undefined;
    return this.modelTierCatalog;
  }

  /** Begin the two reads needed by policy controls as soon as an active policy appears. */
  private preloadActiveModelPolicyInputs(): void {
    void this.sessions.loadModelPolicy();
    void this.ensureModelTierCatalog(selectedMachineId(this.state));
  }

  /**
   * Return the active composer's one draft, loading its authoritative policy and
   * model catalog first when needed. A Tiered status without a readable policy
   * seeds an empty remembered Exact branch; using the tier's runtime resolution
   * there would silently replace the user's remembered Exact selection.
   */
  private async prepareActiveModelPolicyDraft(): Promise<SessionModelPolicyDraft | undefined> {
    if (!this.sessionModelPolicySupported()) return undefined;
    const scope = activeSessionModelPolicyScope(this.state);
    if (scope === undefined || selectedModelPolicyStatus(this.state) === undefined) return undefined;
    const current = this.activeModelPolicyDraftForState(this.state);
    if (current !== undefined) return current;

    const loads: Promise<unknown>[] = [];
    if (this.state.modelPolicy === undefined) loads.push(this.sessions.loadModelPolicy());
    if (this.selectedMachineModelTierCatalog() === undefined) {
      loads.push(this.ensureModelTierCatalog(selectedMachineId(this.state)));
    }
    await Promise.all(loads);
    if (activeSessionModelPolicyScope(this.state) !== scope) return undefined;
    const prepared = this.activeModelPolicyDraftForState(this.state);
    if (prepared !== undefined) return prepared;
    const catalog = this.selectedMachineModelTierCatalog();
    const status = selectedModelPolicyStatus(this.state);
    if (catalog === undefined || status === undefined) return undefined;

    const policy = this.state.modelPolicy?.policy;
    let draft: SessionModelPolicyDraft;
    if (policy !== undefined) {
      draft = seedModelPolicyDraft({ policy, catalog });
    } else if (status.mode === "exact") {
      draft = seedModelPolicyDraft({ liveResolved: status.resolved, catalog });
    } else {
      const empty = seedModelPolicyDraft({ catalog });
      draft = status.tier === undefined
        ? { ...empty, mode: "tiered" }
        : selectDraftTier(empty, status.tier);
    }
    this.activeModelPolicyDraftScope = scope;
    this.activeModelPolicyDraft = draft;
    return draft;
  }

  private activeModelPolicyDraftForState(state: AppState): SessionModelPolicyDraft | undefined {
    return this.activeModelPolicyDraftScope === activeSessionModelPolicyScope(state)
      ? this.activeModelPolicyDraft
      : undefined;
  }

  private setActiveModelPolicyDraft(draft: SessionModelPolicyDraft): void {
    const scope = activeSessionModelPolicyScope(this.state);
    if (scope === undefined) return;
    this.activeModelPolicyDraftScope = scope;
    this.activeModelPolicyDraft = draft;
  }

  private resetActiveModelPolicyDraft(): void {
    this.cancelActiveModelPolicyApply();
    this.activeModelPolicyDraftScope = undefined;
    this.activeModelPolicyDraft = undefined;
  }

  private cancelActiveModelPolicyApply(): void {
    this.activeModelPolicyApplyGeneration += 1;
    if (this.activeModelPolicyApplyTimer !== undefined) window.clearTimeout(this.activeModelPolicyApplyTimer);
    this.activeModelPolicyApplyTimer = undefined;
  }

  /** Coalesce complete Exact tuples; incomplete or invalid tuples never get a timer. */
  private scheduleActiveExactModelPolicyApply(): void {
    this.cancelActiveModelPolicyApply();
    const draft = this.activeModelPolicyDraftForState(this.state);
    const catalog = this.selectedMachineModelTierCatalog();
    if (draft?.mode !== "exact" || !isDraftReadyToApply(draft, catalog)) return;
    const generation = this.activeModelPolicyApplyGeneration;
    this.activeModelPolicyApplyTimer = window.setTimeout(() => {
      if (generation !== this.activeModelPolicyApplyGeneration) return;
      this.activeModelPolicyApplyTimer = undefined;
      void this.applyActiveModelPolicyDraft();
    }, MODEL_POLICY_EXACT_APPLY_DELAY_MS);
  }

  /**
   * Submit only a draft the shared validator proves complete. The policy endpoint
   * owns model-then-thinking application and effective-pair verification; this
   * component adopts no local tuple after a failed write.
   */
  private async applyActiveModelPolicyDraft(): Promise<void> {
    const draft = this.activeModelPolicyDraftForState(this.state);
    const catalog = this.selectedMachineModelTierCatalog();
    if (draft === undefined || !isDraftReadyToApply(draft, catalog) || catalog === undefined) return;
    const update = sessionModelPolicyUpdateFromDraft(draft, catalog);
    if (update === undefined) return;

    const scope = this.activeModelPolicyDraftScope;
    const responseBeforeWrite = this.state.modelPolicy;
    await this.sessions.saveModelPolicy(update);
    if (scope !== activeSessionModelPolicyScope(this.state) || this.activeModelPolicyDraft !== draft) return;

    if (this.state.modelPolicyError !== undefined) {
      // The controller has surfaced the server's block. Drop the optimistic
      // projection so the runtime-confirmed status remains the only displayed pair.
      this.activeModelPolicyDraftScope = undefined;
      this.activeModelPolicyDraft = undefined;
      return;
    }
    if (this.state.modelPolicy === responseBeforeWrite) return;
    const confirmed = this.state.modelPolicy?.policy;
    if (confirmed === undefined) {
      this.activeModelPolicyDraftScope = undefined;
      this.activeModelPolicyDraft = undefined;
      return;
    }
    this.setActiveModelPolicyDraft(seedModelPolicyDraft({ policy: confirmed, catalog }));
  }

  private policyThinkingOptions(
    exact: ExactModelSelection,
    all: readonly string[],
  ): ThinkingLevelOption[] {
    const catalog = this.selectedMachineModelTierCatalog();
    const option = catalog?.models.find((candidate) => (
      candidate.model.provider === exact.model.provider && candidate.model.id === exact.model.id
    ));
    return thinkingLevelOptions({
      supported: catalog === undefined ? all : option?.thinkingLevels ?? [],
      all: exact.thinkingLevel === "" || all.includes(exact.thinkingLevel)
        ? all
        : [exact.thinkingLevel, ...all],
      selected: exact.thinkingLevel,
    });
  }

  private archivedDeleteUnavailableMessage(): string {
    const machineName = this.state.selectedMachine?.name ?? "this machine";
    return `Update and restart Pi-Web on ${machineName} to delete archived sessions.`;
  }

  private sessionCleanupUnavailableMessage(): string {
    return sessionCleanupUnavailableMessage(this.state.selectedMachine?.name);
  }

  private selectedMachineRuntime() {
    return this.state.machineRuntimes[selectedMachineId(this.state)];
  }

  private openSessionCleanupDialog(): void {
    this.sessionCleanupDialog = { error: "" };
  }

  private closeSessionCleanupDialog(): void {
    this.sessionCleanupDialog = undefined;
  }

  private async previewSessionCleanup(request: SessionCleanupRequest): Promise<void> {
    if (!this.canCleanupSessions()) {
      this.sessionCleanupDialog = { ...(this.sessionCleanupDialog ?? {}), error: this.sessionCleanupUnavailableMessage(), preview: undefined, previewRequest: undefined, result: undefined, loading: false };
      return;
    }
    const machineId = selectedMachineId(this.state);
    this.sessionCleanupDialog = { ...(this.sessionCleanupDialog ?? {}), loading: true, error: "", preview: undefined, previewRequest: undefined, result: undefined };
    try {
      const preview = await sessionsApi.cleanupPreview(request, machineId);
      if (selectedMachineId(this.state) !== machineId) return;
      this.sessionCleanupDialog = { ...this.sessionCleanupDialog, preview, previewRequest: request, result: undefined, loading: false, error: "" };
    } catch (error) {
      if (selectedMachineId(this.state) === machineId) this.sessionCleanupDialog = { ...this.sessionCleanupDialog, loading: false, error: `Failed to preview cleanup: ${errorMessage(error)}` };
    }
  }

  private async runSessionCleanup(request: SessionCleanupRequest): Promise<void> {
    const dialog = this.sessionCleanupDialog;
    if (dialog?.preview === undefined || sessionCleanupRequestKey(dialog.previewRequest) !== sessionCleanupRequestKey(request)) {
      this.sessionCleanupDialog = { ...(dialog ?? {}), error: "Preview cleanup before running it." };
      return;
    }
    if (!this.canCleanupSessions()) {
      this.sessionCleanupDialog = { ...dialog, error: this.sessionCleanupUnavailableMessage(), running: false };
      return;
    }
    const machineId = selectedMachineId(this.state);
    this.sessionCleanupDialog = { ...dialog, running: true, error: "" };
    try {
      const result = await sessionsApi.cleanup(request, machineId);
      if (selectedMachineId(this.state) !== machineId) return;
      this.sessionCleanupDialog = { ...this.sessionCleanupDialog, preview: result, previewRequest: request, result, running: false, error: "" };
      await this.sessions.applySessionCleanupResult(result, machineId);
    } catch (error) {
      if (selectedMachineId(this.state) === machineId) this.sessionCleanupDialog = { ...this.sessionCleanupDialog, running: false, error: `Failed to run cleanup: ${errorMessage(error)}` };
    }
  }

  private async runForceSessionCleanup(): Promise<void> {
    const dialog = this.sessionCleanupDialog;
    if (!this.canCleanupSessions()) {
      this.sessionCleanupDialog = { ...(dialog ?? {}), error: this.sessionCleanupUnavailableMessage(), runningForce: false };
      return;
    }
    const machineId = selectedMachineId(this.state);
    this.sessionCleanupDialog = { ...(dialog ?? {}), runningForce: true, error: "" };
    try {
      const result = await sessionsApi.forceCleanup(machineId);
      if (selectedMachineId(this.state) !== machineId) return;
      this.sessionCleanupDialog = { ...this.sessionCleanupDialog, forceCleanupResult: result, runningForce: false, error: "" };
      await this.sessions.applySessionCleanupResult(result, machineId);
    } catch (error) {
      if (selectedMachineId(this.state) === machineId) this.sessionCleanupDialog = { ...this.sessionCleanupDialog, runningForce: false, error: `Failed to force cleanup: ${errorMessage(error)}` };
    }
  }

  private renderNavigationPanel() {
    return html`
      <app-navigation-panel
        .machines=${this.state.machines}
        .selectedMachine=${this.state.selectedMachine}
        .version=${this.state.piWebUiStatus?.components.web.runtimeVersion}
        .machineStatuses=${this.state.machineStatuses}
        .machineActivities=${this.state.machineActivities}
        .machinesCollapsed=${this.navigationSections.isCollapsed("machines")}
        .onToggleMachines=${() => { this.navigationSections.toggle("machines"); }}
        .onSelectMachine=${(machine: Machine) => this.selectNavigationItem("machines", "projects", () => this.selectMachineWithMemory(machine))}
        .onEditMachine=${(machine: Machine) => { this.openMachineEditDialog(machine); }}
        .onRemoveMachine=${(machine: Machine) => { void this.removeMachine(machine); }}
        .projects=${this.state.projects}
        .selectedProject=${this.state.selectedProject}
        .projectStatisticsAvailable=${this.projectStatisticsAvailable}
        .onShowProjectStatistics=${(project: Project) => { void this.showProjectStatistics(project); }}
        .workspaceActivities=${this.state.workspaceActivities}
        .workspacesByProjectId=${this.state.workspacesByProjectId}
        .workspaces=${this.state.workspaces}
        .selectedWorkspace=${this.state.selectedWorkspace}
        .deletingWorkspaceIds=${pendingWorkspaceDeletionIds(this.state.workspaceDeletionRuns)}
        .sessions=${this.state.sessions}
        .projectSessions=${this.state.projectSessions}
        // The notice explains only the selected machine's own remote reads.
        .sessionListLoad=${this.state.sessionListLoad}
        .sessionListFailure=${this.state.sessionListFailure}
        .sessionStatuses=${this.state.sessionStatuses}
        .sessionActivities=${this.state.sessionActivities}
        .sendingPrompts=${this.state.sendingPrompts}
        .unreadSessionIds=${this.unreadSessionIds}
        .selectedSession=${this.state.selectedSession}
        .startingSessionCount=${this.state.startingSessionCount}
        .canStartSession=${!!this.state.selectedWorkspace}
        .canDeleteArchivedSessions=${this.canDeleteArchivedSessions()}
        .canReloadSessions=${this.canReloadSessions()}
        .canReorderSessions=${this.canReorderSessions()}
        .canCleanupSessions=${this.canCleanupSessions()}
        .authoritativeSessionPersistence=${this.hasAuthoritativeSessionPersistence()}
        .archivedDeleteUnavailableMessage=${this.archivedDeleteUnavailableMessage()}
        .cleanupUnavailableMessage=${this.sessionCleanupUnavailableMessage()}
        .collapsible=${true}
        .compact=${this.appShell.isMobileNavigationLayout}
        .projectsCollapsed=${this.navigationSections.isCollapsed("projects")}
        .workspacesCollapsed=${this.navigationSections.isCollapsed("workspaces")}
        .sessionsCollapsed=${this.navigationSections.isCollapsed("sessions")}
        .workspaceLabelItems=${(workspace: Workspace) => this.workspaceLabelItems(workspace)}
        .onShowActions=${() => { this.setState({ actionPaletteOpen: true }); }}
        .skillsEnabled=${this.state.selectedWorkspace !== undefined}
        .pluginsEnabled=${this.state.selectedWorkspace !== undefined}
        .onOpenModels=${() => { this.modelsConfigDialogOpen = true; }}
        .onOpenSkills=${() => {
          if (this.state.selectedWorkspace !== undefined) this.skillsConfigDialogOpen = true;
        }}
        .onOpenPlugins=${() => {
          if (this.state.selectedWorkspace !== undefined) this.pluginsConfigDialogOpen = true;
        }}
        .onToggleProjects=${() => { this.navigationSections.toggle("projects"); }}
        .onAddProject=${() => { this.openProjectDialog(); }}
        .onOpenProjectBrowser=${(restoreFocus: () => void) => { this.openProjectBrowser(restoreFocus); }}
        .onOpenSessionBrowser=${this.state.selectedProject === undefined ? undefined : (restoreFocus: () => void) => { this.openSessionBrowser(restoreFocus); }}
        .onToggleWorkspaces=${() => { this.navigationSections.toggle("workspaces"); }}
        .onToggleSessions=${() => { this.navigationSections.toggle("sessions"); }}
        .onSelectProject=${(project: Project) => this.selectNavigationItem("projects", "workspaces", () => this.workspaces.selectProject(project))}
        .onCloseProject=${(project: Project) => this.projects.closeProject(project.id)}
        .onCloseProjectTree=${(project: Project) => this.projects.closeProjectTree(project.id)}
        .onPinProject=${(project: Project) => this.projects.pinProject(project.id)}
        .onUnpinProject=${(project: Project) => this.projects.unpinProject(project.id)}
        .onSelectWorkspace=${(workspace: Workspace) => this.selectNavigationItem("workspaces", "sessions", () => this.workspaces.selectWorkspace(workspace))}
        .onDeleteWorkspace=${(workspace: Workspace) => { void this.deleteWorkspace(workspace); }}
        .onArchivedCollapsed=${() => { this.sessions.clearSelectionAfterArchivedCollapse(); }}
        .onStartSession=${() => this.startSessionFromNavigation()}
        .onSelectSession=${(session: SessionInfo) => this.selectNavigationItem("sessions", "chat", () => this.selectSessionFromNavigation(session))}
        .onRenameSessionStart=${() => { this.cancelPendingNavigationSelection(); }}
        .onRenameSession=${(session: SessionInfo, name: string) => this.sessions.renameSession(session, name)}
        .onArchiveSession=${(session: SessionInfo) => this.sessions.archiveSession(session)}
        .onArchiveSessionWithDescendants=${(session: SessionInfo) => this.sessions.archiveSessionWithDescendants(session)}
        .onArchiveSessions=${(sessions: SessionInfo[]) => this.sessions.archiveSessions(sessions)}
        .onRestoreSession=${(session: SessionInfo) => this.selectNavigationItem("sessions", "chat", () => this.sessions.restoreSession(session))}
        .onDeleteCachedNewSession=${(session: SessionInfo) => this.sessions.deleteCachedNewSession(session)}
        .onDeleteArchivedSession=${(session: SessionInfo) => this.sessions.deleteArchivedSessions([session])}
        .onDeleteArchivedSessions=${(sessions: SessionInfo[]) => this.sessions.deleteArchivedSessions(sessions)}
        .onDetachParentSession=${(session: SessionInfo) => this.sessions.detachParent(session)}
        .onReloadSession=${(session: SessionInfo) => this.sessions.reloadSession(session)}
        .onReorderSession=${(session: SessionInfo, input: SessionReorderRequest) =>
          this.sessions.reorderSession(session, input)}
        .onPinSession=${(session: SessionInfo) => this.sessions.pinSession(session)}
        .onUnpinSession=${(session: SessionInfo) => this.sessions.unpinSession(session)}
        .onCleanupSessions=${() => { this.openSessionCleanupDialog(); }}
        .onRetrySessionList=${(failure: SessionListFailure) => this.workspaces.retrySessionList(failure)}
        .onRaiseSessionListLimit=${(failure: SessionListFailure) => { this.raiseSessionListLimit(failure); }}
        .onFocusNavigationTarget=${(target: NavigationFocusTarget) => { void this.focusNavigationTarget(target); }}
        .onCancelKeyboardNavigation=${() => { void this.focusChatComposer(); }}
      ></app-navigation-panel>
    `;
  }

  private canOpenSessionHistory(): boolean {
    const session = this.state.selectedSession;
    return session !== undefined && session.persisted !== false && session.path !== "";
  }

  private openSessionHistory(): void {
    const session = this.state.selectedSession;
    if (session === undefined || !this.canOpenSessionHistory()) return;
    this.historyWindow = { machineId: selectedMachineId(this.state), session };
  }

  private openNavigationSection(section: NavigationSection): void {
    this.navigationSections.open(section, () => { this.selectMainView("navigation"); });
  }

  private cancelPendingNavigationSelection(): void {
    this.navigationSelectionSeq += 1;
  }

  private async selectNavigationItem(section: NavigationSection, nextTarget: NavigationFocusTarget, action: () => Promise<void>): Promise<void> {
    const seq = ++this.navigationSelectionSeq;
    const isCurrentSelection = () => seq === this.navigationSelectionSeq;

    await this.withChatScrollTransition(async () => {
      this.navigationSections.advanceAfterSelection(section);
      await action();
    }, isCurrentSelection);

    if (!isCurrentSelection()) return;
    await this.focusNavigationTarget(nextTarget);
  }

  private async selectSessionFromNavigation(session: SessionInfo): Promise<void> {
    if (this.state.selectedWorkspace?.path === session.cwd) {
      await this.sessions.selectSession(session);
      return;
    }
    const workspace = this.state.workspaces.find((candidate) => candidate.path === session.cwd);
    if (workspace === undefined) {
      this.setState({ error: "The session's workspace is no longer available." });
      return;
    }
    await this.workspaces.selectWorkspace(workspace, { sessionId: session.id });
  }

  private async startSessionFromNavigation(): Promise<void> {
    const seq = ++this.navigationSelectionSeq;
    const isCurrentSelection = () => seq === this.navigationSelectionSeq;

    this.navigationSections.advanceAfterSelection("sessions");
    await this.startSessionAndOpenChat(isCurrentSelection, { preserveNavigationSelection: true });
  }

  private async startSessionAndOpenChat(
    shouldComplete: () => boolean = () => true,
    options?: { preserveNavigationSelection?: boolean },
  ): Promise<void> {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return;
    const startMachineId = selectedMachineId(this.state);
    const startSelectionGeneration = this.starterModelPolicySelectionGeneration;
    let usePlusStart = this.starterModelPolicySelectionSupported(startMachineId);
    const decision = this.starterModelPolicyInputs()?.decision;
    let plusInitializer = this.starterPlusModelPolicyInitializer();
    if (
      usePlusStart
      && plusInitializer === undefined
      && decision?.kind !== "fallback"
      && (this.starterModelPolicy === undefined || this.selectedMachineModelTierCatalog() === undefined)
    ) {
      await this.loadMissingStarterPlusModelPolicyInputs(
        workspace,
        startMachineId,
        startSelectionGeneration,
      );
      if (!shouldComplete() || this.starterModelPolicySelectionGeneration !== startSelectionGeneration) return;
      usePlusStart = this.starterModelPolicySelectionSupported(startMachineId);
      plusInitializer = this.starterPlusModelPolicyInitializer();
    }
    if (this.starterModelPolicyBlocksStart()) {
      const scope = this.starterNoticeScope();
      if (shouldComplete() && scope !== undefined) this.publishStarterNotice(starterPolicyBlockedNotice(scope));
      return;
    }
    if (usePlusStart && plusInitializer === undefined) {
      plusInitializer = this.starterModelPolicyFallbackPreference();
    }
    if (usePlusStart && plusInitializer === undefined) return;
    this.starterNotice = undefined;
    // Capture the starter state synchronously, before startSession() inserts and
    // selects its pending row. Draft identity acts as a generation guard because
    // every starter edit and value-changing relink replaces the policy object;
    // a value-equivalent relink intentionally preserves it.
    const workspaceId = workspace.id;
    const starterModelPolicy = this.starterModelPolicy;
    // `startSession()` remains in flight until the backend session resolves;
    // open the chat as soon as the controller has inserted the temporary row.
    const startRequest = plusInitializer === undefined
      ? this.sessions.startSession(this.starterModelPolicyStartSnapshot())
      : this.sessions.startPlusSession(plusInitializer);
    const start = startRequest.then((started) => {
      if (!usePlusStart) this.clearStarterModelPolicyAfterSuccessfulStart(started, workspaceId, starterModelPolicy);
    }).catch((error: unknown) => {
      if (shouldComplete()) {
        const scope = { machineId: startMachineId, workspaceId };
        this.publishStarterNotice(starterFailureNotice("start-failed", `Could not start the session. ${errorMessage(error)}`, scope));
      }
    });
    if (shouldComplete()) await this.focusChatComposer(options);
    void start;
  }

  private async focusNavigationTarget(target: NavigationFocusTarget): Promise<void> {
    if (target === "chat") {
      await this.focusChatComposer();
      return;
    }
    await this.focusNavigationSection(target);
  }

  private async focusNavigationSection(section: NavigationSection): Promise<void> {
    if (section === "machines" && !shouldShowMachinesSection(this.state.machines)) {
      await this.focusNavigationSection("projects");
      return;
    }
    this.panelCollapse.expandNavigationPanel();
    if (this.appShell.isMobileNavigationLayout) this.selectMainView("navigation");
    this.navigationSections.expand(section);
    await this.updateComplete;
    await nextFrame();
    await this.navigationPanel?.focusSection(section);
  }

  private async focusChatComposer(options?: { preserveNavigationSelection?: boolean }): Promise<void> {
    if (this.state.mainView !== "chat") this.selectMainView("chat", options);
    await this.updateComplete;
    await nextFrame();
    this.promptEditor?.focusInput();
  }

  private async navigateSessionTree(targetId: string, summaryChoice: SessionTreeSummaryChoice): Promise<SessionTreeNavigateResult> {
    const originMachineId = selectedMachineId(this.state);
    const originSessionId = this.state.selectedSession?.id;
    const result = await this.sessions.navigateTree(targetId, summaryChoice);
    if (!result.cancelled
      && originSessionId !== undefined
      && selectedMachineId(this.state) === originMachineId
      && this.state.selectedSession?.id === originSessionId) {
      await this.focusChatComposer();
    }
    return result;
  }

  private closeSessionTreeNavigator(): void {
    this.sessions.closeTreeDialog();
    void this.focusChatComposer();
  }

  private renderSessionTreeNavigator(state: AppState) {
    return state.treeDialog === undefined ? null : html`
      <session-tree-navigator
        .tree=${state.treeDialog}
        .onNavigate=${(targetId: string, summaryChoice: SessionTreeSummaryChoice) => this.navigateSessionTree(targetId, summaryChoice)}
        .onAbort=${() => this.sessions.abortTreeNavigation()}
        .onCancel=${() => { this.closeSessionTreeNavigator(); }}
      ></session-tree-navigator>
    `;
  }

  private renderRecentProjectDialog(): TemplateResult | null {
    const entry = this.recentProjectDialogEntry;
    const machineId = this.recentProjectDialogMachineId;
    if (entry === undefined || machineId === undefined) return null;
    const generation = this.recentProjectDialogGeneration;
    return html`
      <recent-project-dialog
        .entry=${entry}
        .initialView=${this.recentProjectDialogInitialView}
        .onReopen=${async () => {
          if (!this.isCurrentRecentProjectDialog(machineId, entry, generation)) return;
          await this.projects.addRegisteredProject(entry.path, entry.name);
          if (!this.isCurrentRecentProjectDialog(machineId, entry, generation)) return;
          await this.recentProjects.load();
        }}
        .onRemove=${async () => {
          if (!this.isCurrentRecentProjectDialog(machineId, entry, generation)) return;
          await this.recentProjects.removeEntry(entry.id);
          if (!this.isCurrentRecentProjectDialog(machineId, entry, generation)) return;
          this.closeRecentProjectDialog(machineId, entry, generation, "removal");
        }}
        .onClose=${() => { this.closeRecentProjectDialog(machineId, entry, generation, "cancel"); }}
      ></recent-project-dialog>
    `;
  }

  private openRecentProjectDialog(
    entry: RecentProjectEntry,
    initialView: RecentProjectDialogView,
    cancelFocus: () => void,
    removalFocus: () => void,
  ): void {
    this.recentProjectDialogGeneration += 1;
    this.recentProjectDialogMachineId = selectedMachineId(this.state);
    this.recentProjectDialogInitialView = initialView;
    this.recentProjectDialogCancelFocus = cancelFocus;
    this.recentProjectDialogRemovalFocus = removalFocus;
    this.recentProjectDialogEntry = entry;
  }

  private closeRecentProjectDialogForMachineChange(): void {
    const machineId = this.recentProjectDialogMachineId;
    const entry = this.recentProjectDialogEntry;
    if (machineId === undefined || entry === undefined) return;
    this.closeRecentProjectDialog(machineId, entry, this.recentProjectDialogGeneration);
  }

  private isCurrentRecentProjectDialog(machineId: string, entry: RecentProjectEntry, generation: number): boolean {
    return selectedMachineId(this.state) === machineId
      && this.recentProjectDialogMachineId === machineId
      && this.recentProjectDialogEntry === entry
      && this.recentProjectDialogGeneration === generation;
  }

  private closeRecentProjectDialog(
    machineId: string,
    entry: RecentProjectEntry,
    generation: number,
    focus?: "cancel" | "removal",
  ): void {
    if (this.recentProjectDialogMachineId !== machineId
      || this.recentProjectDialogEntry !== entry
      || this.recentProjectDialogGeneration !== generation) return;
    if (focus !== undefined && selectedMachineId(this.state) !== machineId) return;
    const restoreFocus = focus === "cancel"
      ? this.recentProjectDialogCancelFocus
      : focus === "removal"
        ? this.recentProjectDialogRemovalFocus
        : undefined;
    const dialog = this.renderRoot.querySelector<RecentProjectDialog>("recent-project-dialog");
    if (dialog?.isConnected === true) dialog.close();
    this.recentProjectDialogCancelFocus = undefined;
    this.recentProjectDialogRemovalFocus = undefined;
    this.recentProjectDialogMachineId = undefined;
    this.recentProjectDialogInitialView = "closed-actions";
    this.recentProjectDialogEntry = undefined;
    if (restoreFocus === undefined) return;
    void this.updateComplete.then(() => {
      if (this.recentProjectDialogMachineId === undefined
        && this.recentProjectDialogEntry === undefined
        && this.recentProjectDialogGeneration === generation
        && selectedMachineId(this.state) === machineId) {
        restoreFocus();
      }
    });
  }

  private workspacePanels(): QualifiedWorkspacePanelContribution[] {
    const panels = this.plugins.getWorkspacePanels();
    this.synchronizeWorkspaceTasksObservationForSelectedWorkspace(panels);
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return [];
    const context = this.createWorkspacePanelContext(workspace);
    return panels.filter((panel) => panel.visible?.(context) ?? true);
  }

  private synchronizeMemoryPollingForSelectedWorkspace(
    activities: readonly QualifiedActivityRailContribution[] = this.plugins.getActivityRailItems(),
  ): void {
    if (this.state.selectedWorkspace === undefined) {
      this.memory.updatePolling(false);
      return;
    }
    this.synchronizeMemoryPolling(activities);
  }

  private synchronizeMemoryPolling(
    activities: readonly QualifiedActivityRailContribution[],
  ): void {
    const observed = activities.some((activity) => isMemoryActivityRailItem(activity)
      && isActivityRailItemVisible(
        activity,
        this.createActivityRailContext(activity.id),
        this.reportActivityRailError,
      ));
    this.memory.updatePolling(observed);
  }

  private synchronizeLearnedSkillsPollingForSelectedWorkspace(
    activities: readonly QualifiedActivityRailContribution[] = this.plugins.getActivityRailItems(),
  ): void {
    if (this.state.selectedWorkspace === undefined) {
      this.learnedSkills.updatePolling(false);
      return;
    }
    this.synchronizeLearnedSkillsPolling(activities);
  }

  private synchronizeLearnedSkillsPolling(
    activities: readonly QualifiedActivityRailContribution[],
  ): void {
    const observed = activities.some((activity) => isLearnedSkillsActivityRailItem(activity)
      && isActivityRailItemVisible(
        activity,
        this.createActivityRailContext(activity.id),
        this.reportActivityRailError,
      ));
    this.learnedSkills.updatePolling(observed);
  }

  private synchronizeWorkspaceTasksObservationForSelectedWorkspace(
    panels: readonly QualifiedWorkspacePanelContribution[] = this.plugins.getWorkspacePanels(),
  ): void {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) {
      this.workspaceTasks.observe(false);
      return;
    }
    const context = this.createWorkspacePanelContext(workspace);
    const observed = panels.some((panel) => isWorkspaceTasksPanelContribution(panel)
      && (panel.visible?.(context) ?? true));
    this.workspaceTasks.observe(observed);
  }

  private visibleWorkspacePanels(): QualifiedWorkspacePanelContribution[] {
    const hiddenTools = this.hiddenWorkspacePanelTools();
    return this.workspacePanels().filter((panel) => !hiddenTools.includes(panel.id));
  }

  private hiddenWorkspacePanelTools(): QualifiedContributionId[] {
    const hiddenTools: QualifiedContributionId[] = [];
    if (this.terminalTabHidden) hiddenTools.push("core:workspace.terminal");
    if (this.infoTabHidden) hiddenTools.push("core:workspace.info");
    return hiddenTools;
  }

  private workspacePanelEmptyState(): WorkspacePanelEmptyState {
    const project = this.state.selectedProject;
    if (this.state.isLoadingProjects) {
      return {
        title: "Loading projects…",
        body: "Looking for projects you have added to PI WEBUI.",
      };
    }
    if (project === undefined) {
      return this.state.projects.length === 0
        ? {
            title: "No projects yet",
            body: "Use Actions → Add Project to add a folder. Workspace tools will appear here after you choose a workspace.",
          }
        : {
            title: "Select a project",
            body: "Choose a project from the sidebar, then select a workspace to inspect files, Git, or terminals.",
          };
    }
    if (this.state.isLoadingWorkspaces) {
      return {
        title: "Loading workspaces…",
        body: `Preparing workspace tools for ${project.name}.`,
      };
    }
    if (this.state.workspaces.length === 0) {
      return {
        title: "No workspaces found",
        body: `${project.name} does not have any available workspaces. Try selecting the project again or re-adding it.`,
      };
    }
    return {
      title: "Select a workspace",
      body: `Choose a workspace in ${project.name} to inspect files, Git, or terminals.`,
    };
  }

  private sessionEmptyMessage(): string {
    if (this.state.isLoadingProjects) return "Loading projects…";
    if (this.state.isLoadingSessions) return "Loading sessions…";
    if (this.state.selectedWorkspace !== undefined) return "Select or start a session.";
    if (this.state.selectedProject !== undefined) return "Select a workspace to start a session.";
    if (this.state.projects.length === 0) return "Add a project to start a session.";
    return "Select a project and workspace to start a session.";
  }

  private shouldShowSessionStartScreen(state: AppState): boolean {
    return state.selectedWorkspace !== undefined
      && state.selectedSession === undefined
      && !state.isLoadingSessions
      // A typed list failure owns the explanation of the empty list; the start
      // screen would cover that notice with its own starter controls.
      && state.sessionListFailure === undefined
      && state.sessions.every((session) => session.archived === true)
      && state.error === "";
  }

  /**
   * The starter notice renders as a sibling of the `state.error` banner rather
   * than inside `renderSessionStartScreen()`, so it is visible whether or not a
   * session is selected. A notice confined to the start screen produces no output
   * at all when `render()` takes the `state.selectedSession` branch, which made
   * "New session" with an unusable remembered tier completely inert.
   *
   * A policy-blocked notice reads its text live, so repairing the ladder or
   * choosing a valid tier retires it on the next render with no stale string.
   */
  private renderStarterNotice() {
    const text = starterNoticeVisibleText(
      this.starterNotice,
      this.starterNoticeScope(),
      this.starterModelPolicyInputs()?.status.blockedReason,
    ) ?? this.confirmedStarterModelPolicyWarning();
    if (text === undefined) return null;
    return html`<p class="starter-notice" role="alert">${text}</p>`;
  }

  private renderSessionStartScreen(state: AppState) {
    const workspace = state.selectedWorkspace;
    if (workspace === undefined) return html``;
    const defaults = this.starterSessionDefaults;
    const configuration = this.starterSessionConfiguration();
    const catalog = this.selectedMachineModelTierCatalog();
    const canSelectDefaultModel = defaults !== undefined
      && (this.starterModelPolicySelectionSupported() ? (catalog?.models.length ?? 0) > 0 : defaults.models.length > 0);
    const canSelectDefaultThinking = defaults !== undefined && defaults.thinkingLevels.length > 0;
    const policy = this.starterModelPolicyInputs();
    const policyThinkingOptions = policy === undefined || defaults === undefined
      ? []
      : this.policyThinkingOptions(this.starterModelPolicy?.exact ?? policy.status.resolved, defaults.thinkingLevels);
    return html`
      <section class="session-start-screen" aria-labelledby="session-start-heading">
        <div class="session-start-content">
          <p class="session-start-eyebrow">PI WEBUI · ${workspace.label}</p>
          <h1 id="session-start-heading">What would you like to build?</h1>
          <p class="session-start-copy">Start a conversation in <strong>${workspace.label}</strong>. Ask Pi to explore the codebase, plan a change, or help you make it.</p>
          <div class="session-start-composer">
            <prompt-editor .cwd=${workspace.path} .machineId=${selectedMachineId(state)} .projectId=${workspace.projectId} .workspaceId=${workspace.id} .workspaceScopedFileSuggestions=${this.supportsWorkspaceFileSuggestions()} .speechInputSettings=${this.speechInputSettings} .showSessionConfiguration=${true} .sessionConfiguration=${configuration} .availableThinkingLevels=${defaults?.thinkingLevels ?? []} .modelPolicyStatus=${policy?.status} .modelTierCatalog=${policy === undefined ? undefined : catalog} .policyThinkingOptions=${policyThinkingOptions} .modelPolicyLoading=${policy !== undefined && this.modelTierCatalogLoading} .modelPolicySaving=${this.currentConfirmedStarterModelPolicyWriterSnapshot()?.saving === true} .modelPolicyError=${this.starterModelPolicyError()} .modelPolicyWarning=${policy?.warning ?? ""} .sendDisabled=${policy?.status.blockedReason !== undefined} .onSelectPolicyMode=${policy === undefined ? undefined : this.handleSelectStarterPolicyMode} .onSelectPolicyTier=${policy === undefined ? undefined : this.handleSelectStarterPolicyTier} .onSelectPolicyThinking=${policy === undefined ? undefined : this.handleSelectStarterPolicyThinking} .onSend=${this.handleStartSessionPrompt} .onSelectModel=${canSelectDefaultModel ? this.handleSelectStarterModel : undefined} .onSelectThinking=${canSelectDefaultThinking ? this.handleSelectStarterThinking : undefined}></prompt-editor>
          </div>
          <p class="session-start-hint">Describe a goal, paste a task, or attach a file to begin.</p>
        </div>
      </section>
    `;
  }

  private starterSessionConfiguration(): SessionDefaultsResponse | SessionDefaultsV2Response | undefined {
    const defaults = this.starterSessionDefaults;
    const draft = this.starterModelPolicy;
    if (defaults === undefined || draft === undefined || !this.starterModelPolicySelectionSupported()) return defaults;
    return {
      ...defaults,
      model: { provider: draft.exact.model.provider, id: draft.exact.model.id },
      thinkingLevel: draft.exact.thinkingLevel,
    };
  }

  private modelTierCatalogUnavailableReason(): string {
    return this.modelTierCatalogError === ""
      ? "Loading model policy choices"
      : this.modelTierCatalogError;
  }

  /**
   * Project the local starter draft into the same inputs the active composer
   * receives. There is no session yet, so the "live status" and the "confirmed
   * response" are both derived locally from the draft and the catalog; the
   * synthetic response exists only so the control can open its editable form, and
   * its placeholder `sessionId` is never sent to an API.
   *
   * `blockedReason` is diagnostic here, exactly as it is for a live session. V2
   * validation uses the shared starter evaluator; legacy peers retain the
   * active-branch projection used by their existing start contract.
   *
   * Two things this must not misreport. The resolved tuple is only a tier entry
   * while the policy is actually Tiered — a persisted policy legitimately keeps a
   * remembered canonical tier in Exact mode, and there is no server confirmation
   * for a starter, so the local exact tuple is the only authoritative source of
   * what the session will start from. And an unknown (still loading, or failed)
   * catalog is not an invalid ladder: reporting `ladderValid: false` before the
   * catalog arrives would assert a configuration error that does not exist and
   * announce it to assistive tech beside the loading text.
   */
  private starterModelPolicyInputs():
    | {
        status: ClientSessionModelPolicyStatus;
        response: SessionModelPolicyResponse;
        decision?: StarterStartDecision;
        warning?: string;
      }
    | undefined {
    const defaults = this.starterSessionDefaults;
    const policy = this.starterModelPolicy;
    if (defaults === undefined || policy === undefined || !this.sessionModelPolicySupported()) return undefined;
    const catalog = this.selectedMachineModelTierCatalog();
    if (this.starterModelPolicySelectionSupported()) {
      const decision = starterStartDecision({
        draft: policy,
        catalog,
        fallbackSupported: this.starterModelPolicyLightweightFallbackSupported(),
        catalogUnavailableReason: this.modelTierCatalogUnavailableReason(),
      });
      if (decision === undefined) return undefined;
      const evaluation: StarterModelPolicyEvaluation = catalog === undefined
        ? { kind: "blocked", reason: this.modelTierCatalogUnavailableReason() }
        : evaluateStarterModelPolicyDraft(policy, catalog);
      const status: ClientSessionModelPolicyStatus = {
        mode: policy.mode,
        ...(policy.tier === undefined ? {} : { tier: policy.tier }),
        resolved: evaluation.kind === "ready" ? evaluation.resolved : policy.exact,
        ladderValid: catalog?.valid ?? true,
        ...(decision.kind === "blocked" ? { blockedReason: decision.reason } : {}),
      };
      return {
        status,
        response: {
          contractVersion: 1,
          policy,
          session: {
            sessionId: "starter",
            isStreaming: false,
            isCompacting: false,
            isBashRunning: false,
            pendingMessageCount: 0,
            queuedMessages: [],
            tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            cost: 0,
            ...(defaults.model === undefined ? {} : { model: defaults.model }),
            thinkingLevel: defaults.thinkingLevel,
            modelPolicy: status,
          },
        },
        decision,
        ...(decision.kind === "fallback" && decision.warning !== undefined
          ? { warning: decision.warning }
          : {}),
      };
    }
    const selectedTier = policy.tier;
    const selectedTierRow = selectedTier === undefined ? undefined : catalog?.rows[selectedTier];
    const selectedTierEntry = policy.mode === "tiered" && selectedTier !== undefined && selectedTierRow?.valid === true
      ? catalog?.ladder?.[selectedTier]
      : undefined;
    const linkedExact = starterExactSelection(defaults);
    const exactBlocked = policy.mode === "exact"
      && linkedExact !== undefined
      && !sameExactSelection(policy.exact, linkedExact);
    const tieredBlocked = policy.mode === "tiered" && selectedTierEntry === undefined;
    const status: ClientSessionModelPolicyStatus = {
      mode: policy.mode,
      ...(selectedTier === undefined ? {} : { tier: selectedTier }),
      resolved: selectedTierEntry ?? policy.exact,
      ladderValid: catalog === undefined || catalog.valid,
      ...(tieredBlocked
        ? {
            blockedReason: catalog?.configError
              ?? (this.modelTierCatalogError === ""
                ? "Choose a valid model tier before starting"
                : this.modelTierCatalogError),
          }
        : exactBlocked
          ? { blockedReason: "Choose a model and thinking level before starting" }
          : {}),
    };
    return {
      status,
      response: {
        contractVersion: 1,
        policy,
        session: {
          sessionId: "starter",
          isStreaming: false,
          isCompacting: false,
          isBashRunning: false,
          pendingMessageCount: 0,
          queuedMessages: [],
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          cost: 0,
          ...(defaults.model === undefined ? {} : { model: defaults.model }),
          thinkingLevel: defaults.thinkingLevel,
          modelPolicy: status,
        },
      },
    };
  }

  private starterModelPolicyBlocksStart(): boolean {
    const inputs = this.starterModelPolicyInputs();
    if (inputs === undefined) return false;
    return inputs.decision !== undefined
      ? inputs.decision.kind === "blocked"
      : inputs.status.blockedReason !== undefined;
  }

  private starterModelPolicyFallbackPreference(): StarterModelPolicyPreference | undefined {
    const decision = this.starterModelPolicyInputs()?.decision;
    return decision?.kind === "fallback" ? decision.requested : undefined;
  }

  private starterModelPolicyError(): string {
    if (this.modelTierCatalogError !== "") return this.modelTierCatalogError;
    if (this.starterModelPolicySelectionSupported()) {
      const writerError = this.currentConfirmedStarterModelPolicyWriterSnapshot()?.error;
      if (writerError !== undefined) return `${CONFIRMED_STARTER_MODEL_POLICY_WARNING} ${writerError}`;
      return this.starterModelPolicyPreferenceReadError;
    }
    const scope = this.starterModelPolicyPreferenceScope();
    const writerError = scope === undefined
      ? undefined
      : this.starterModelPolicyPreferenceWriter.snapshot(scope).error;
    if (writerError !== undefined) {
      return `Could not remember this model policy; this session will still use it. ${writerError}`;
    }
    return this.starterModelPolicyPreferenceReadError;
  }

  private currentConfirmedStarterModelPolicyWriterSnapshot() {
    const scope = this.confirmedStarterModelPolicyUiScope;
    if (
      scope === undefined
      || this.confirmedStarterModelPolicyUiGeneration !== this.starterModelPolicySelectionGeneration
      || !this.starterModelPolicyPreferenceScopeMatchesCurrentSelection(scope)
    ) return undefined;
    return this.confirmedStarterModelPolicyPreferenceWriter.snapshot(scope);
  }

  private confirmedStarterModelPolicyWarning(): string | undefined {
    const error = this.currentConfirmedStarterModelPolicyWriterSnapshot()?.error;
    return error === undefined ? undefined : `${CONFIRMED_STARTER_MODEL_POLICY_WARNING} ${error}`;
  }

  /**
   * The legacy typed policy snapshot to carry into `POST /sessions`, or undefined
   * when the starter never diverged from the defaults the daemon will apply.
   * A Tiered choice always travels; an Exact choice travels only when the user
   * repaired it away from the confirmed defaults, so an untouched starter keeps
   * the existing request body byte-for-byte.
   */
  private starterModelPolicyStartSnapshot(): SessionModelPolicyUpdate | undefined {
    const policy = this.starterModelPolicy;
    const defaults = this.starterSessionDefaults;
    if (policy === undefined || defaults === undefined || !this.sessionModelPolicySupported()) return undefined;
    if (policy.mode === "tiered") {
      return policy.tier === undefined ? undefined : { mode: "tiered", tier: policy.tier };
    }
    const linked = starterExactSelection(defaults);
    if (linked === undefined || sameExactSelection(linked, policy.exact)) return undefined;
    return { mode: "exact", exact: { model: { ...policy.exact.model }, thinkingLevel: policy.exact.thinkingLevel } };
  }

  private starterPlusModelPolicyInitializer(): StarterModelPolicyPreference | undefined {
    if (!this.starterModelPolicySelectionSupported()) return undefined;
    const policy = this.starterModelPolicy;
    const catalog = this.selectedMachineModelTierCatalog();
    if (policy === undefined || catalog === undefined) return undefined;
    const evaluation = evaluateStarterModelPolicyDraft(policy, catalog);
    return evaluation.kind === "ready" ? evaluation.initialModelPolicy : undefined;
  }

  private async loadMissingStarterPlusModelPolicyInputs(
    workspace: Workspace,
    machineId: string,
    selectionGeneration: number,
  ): Promise<void> {
    if (this.starterModelPolicy === undefined) {
      await this.loadStarterSessionDefaults(workspace, {
        awaitModelTierCatalog: true,
        expectedSelectionGeneration: selectionGeneration,
      });
      return;
    }
    if (this.selectedMachineModelTierCatalog() === undefined) {
      await this.ensureModelTierCatalog(machineId);
    }
  }

  private clearStarterModelPolicyAfterSuccessfulStart(
    started: boolean,
    workspaceId: string | undefined,
    starterModelPolicy: SessionModelPolicyDraft | undefined,
  ): void {
    if (!started || this.state.selectedWorkspace?.id !== workspaceId || this.starterModelPolicy !== starterModelPolicy) return;
    this.starterModelPolicy = undefined;
  }

  /**
   * Record meaningful user work on the selected project. Called only from
   * user-initiated boundaries: prompt submission, terminal start, terminal input,
   * and task or terminal-command dispatch. Selection, browsing, polling, and
   * streaming must never call this.
   */
  private selectedProjectWorkTarget(machineId = selectedMachineId(this.state)): ProjectWorkTarget | undefined {
    if (selectedMachineId(this.state) !== machineId) return undefined;
    const projectId = this.state.selectedProject?.id;
    return projectId === undefined ? undefined : { machineId, projectId };
  }

  private recordProjectWork(target: ProjectWorkTarget | undefined): void {
    if (target === undefined) return;
    this.recentProjects.recordWork(target.projectId, target.machineId);
  }

  private mobilePanelBadge(panel: QualifiedWorkspacePanelContribution): unknown {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return undefined;
    return panel.badge?.(this.createWorkspacePanelContext(workspace));
  }

  private mobilePanelIcon(panel: QualifiedWorkspacePanelContribution): AppMobileMainTabIcon | undefined {
    switch (panel.id) {
      case "core:workspace.files": return "files";
      case "core:workspace.git": return "git";
      case "core:workspace.terminal": return "terminal";
      default: return undefined;
    }
  }

  private workspaceLabelItems(workspace: Workspace): WorkspaceLabelItem[] {
    return this.plugins.getWorkspaceLabelItems(this.createWorkspaceLabelContext(workspace));
  }

  private createWorkspaceLabelContext(workspace: Workspace): WorkspaceLabelContext {
    const machine = pluginMachineFromState(this.state);
    return {
      machine,
      workspace,
      state: this.state,
      files: this.createWorkspaceFiles(workspace, machine.id),
      host: this.createWorkspaceHost(),
    };
  }

  private createWorkspaceFiles(workspace: Workspace, machineId: string): WorkspaceFiles {
    return {
      readFile: (path: string) => workspacesApi.workspaceFile(workspace.projectId, workspace.id, path, machineId),
      writeFile: async (path, content, options) => {
        const result = await workspacesApi.writeWorkspaceFile(workspace.projectId, workspace.id, path, content, options, machineId);
        void this.files.refreshFiles();
        return result;
      },
      deleteFile: async (path) => {
        const result = await workspacesApi.deleteWorkspaceFile(workspace.projectId, workspace.id, path, machineId);
        void this.files.refreshFiles();
        return result;
      },
      moveFile: async (fromPath, toPath, options) => {
        const result = await workspacesApi.moveWorkspaceFile(workspace.projectId, workspace.id, fromPath, toPath, options, machineId);
        void this.files.refreshFiles();
        return result;
      },
    };
  }

  private createWorkspaceHost(): WorkspaceHost {
    return {
      requestRender: () => { this.requestUpdate(); },
    };
  }

  private createWorkspacePanelTerminal(workspace: Workspace, machineId: string, origin: string): WorkspacePanelTerminal {
    const terminalCommandRuns = this.terminalCommandRunsForOrigin(origin, machineId);
    return {
      open: (options) => { void this.openRuntimeTerminal(machineId, workspace, options); },
      runCommand: (input) => terminalCommandRuns.runCommand({ ...input, workspace }),
    };
  }

  private createWorkspacePanelContext(workspace: Workspace): WorkspacePanelContext {
    const machine = pluginMachineFromState(this.state);
    const machineId = machine.id;
    const createContext = (origin: string, identity?: PluginContributionIdentity): WorkspacePanelContext => {
      const terminalCommandRuns = this.terminalCommandRunsForOrigin(origin, machineId);
      const baseContext: WorkspacePanelContext = {
        machine,
        workspace,
        state: this.state,
        files: this.createWorkspaceFiles(workspace, machineId),
        prompt: this.createPromptEditor(),
        terminal: this.createWorkspacePanelTerminal(workspace, machineId, origin),
        openTerminal: (options) => { void this.openRuntimeTerminal(machineId, workspace, options); },
        host: this.createWorkspaceHost(),
        piWebUiUnstable: { terminalCommandRuns },
        fileTree: this.state.fileTree,
        expandedDirs: this.state.expandedDirs,
        selectedFilePath: this.state.selectedFilePath,
        selectedFileContent: this.state.selectedFileContent,
        fileTreeStale: this.state.fileTreeStale,
        gitStatus: this.state.gitStatus,
        selectedDiffPath: this.state.selectedDiffPath,
        selectedDiff: this.state.selectedDiff,
        selectedStagedDiff: this.state.selectedStagedDiff,
        gitStale: this.state.gitStale,
        activeTerminalCount: this.state.activeTerminalCount,
        selectedTerminalId: this.state.selectedTerminalId,
        terminalAutoStart: this.terminalAutoStartWorkspaceId === workspace.id,
        workspaceUploadDefaultFolder: workspaceEffectiveUploadFolder(workspace.effectiveConfig, this.workspaceUploadDefaultFolder),
        selectedFileTopLine: this.files.topLine(this.state.selectedFilePath) ?? this.state.selectedFileTopLine,
        onFileTopLineChange: (path, line) => {
          this.files.rememberTopLine(JSON.stringify([machine.id, workspace.projectId, workspace.id]), path, line);
        },
        onCollapseAll: () => { this.files.collapseAll(); },
        onRefreshFiles: () => { void this.files.refreshFiles(); },
        onExpandDir: (path: string) => { void this.files.expandDir(path); },
        onSelectFile: (path: string) => { void this.files.selectFile(path); },
        onStartWorkspaceUpload: (files, options) => this.files.startWorkspaceUpload(files, options),
        onCancelWorkspaceUpload: (batchId) => { this.files.cancelWorkspaceUpload(batchId); },
        onClearWorkspaceUpload: (batchId) => { this.files.clearWorkspaceUpload(batchId); },
        onRefreshGit: () => { void this.git.refreshGit(); },
        onRefreshMemory: () => { void this.memory.refresh(); },
        onSelectDiff: (path: string) => { void this.git.selectDiff(path); },
        onSelectTerminal: (terminalId: string | undefined, options?: { replace?: boolean | undefined }) => { this.selectTerminal(terminalId, options); },
      };
      const context: WorkspacePanelContext | InternalWorkspaceTasksPanelContext = isWorkspaceTasksPanelIdentity(identity)
        ? { ...baseContext, workspaceTasks: { state: this.workspaceTasks.state, actions: this.workspaceTasks.actions } }
        : baseContext;
      return installWorkspacePanelScope(context, (scopedIdentity) => createContext(scopedIdentity.pluginId, scopedIdentity));
    };
    return createContext("core");
  }

  private getActions(): AppAction[] {
    return applyActiveShortcutPreferences(this.getDefaultActions(), this.shortcutConfig);
  }

  private getDefaultActions(): AppAction[] {
    return [...this.plugins.getActions(this.createPluginRuntimeContext()), ...this.sessionActions(), ...this.navigationFocusActions(), ...this.panelLayoutActions()];
  }

  private sessionActions(): AppAction[] {
    const canCleanup = this.canCleanupSessions();
    return [
      {
        id: "app.sessions.cleanup",
        title: "Clean Up Sessions",
        description: "Preview and manually clean up idle or archived sessions on the selected machine",
        group: "Sessions",
        closesActionPalette: true,
        ...(canCleanup ? {} : { enabled: false, disabledReason: this.sessionCleanupUnavailableMessage() }),
        run: () => { this.openSessionCleanupDialog(); },
      },
    ];
  }

  private panelLayoutActions(): AppAction[] {
    return [
      {
        id: "app.layout.toggle-terminal-tab",
        title: this.terminalTabHidden ? "Show Terminal Tab" : "Hide Terminal Tab",
        description: this.terminalTabHidden
          ? "Show the terminal tab in the workspace panel"
          : "Hide the terminal tab from the workspace panel",
        group: "View",
        run: () => { this.toggleTerminalTab(); },
      },
      {
        id: "app.layout.toggle-info-tab",
        title: this.infoTabHidden ? "Show Info Tab" : "Hide Info Tab",
        description: this.infoTabHidden
          ? "Show the info tab in the workspace panel"
          : "Hide the info tab from the workspace panel",
        group: "View",
        run: () => { this.toggleInfoTab(); },
      },
      {
        id: "app.layout.reset-navigation-panel-size",
        title: "Reset Navigation Panel Size",
        description: "Restore the navigation panel to its default width",
        group: "View",
        run: () => { this.resetResizablePanel("navigation"); },
      },
      {
        id: "app.layout.reset-workspace-panel-size",
        title: "Reset Workspace Panel Size",
        description: "Restore the workspace panel to its default width",
        group: "View",
        run: () => { this.resetResizablePanel("workspace"); },
      },
      {
        id: "app.layout.reset-panel-sizes",
        title: "Reset Panel Sizes",
        description: "Restore all side panels to their default widths",
        group: "View",
        run: () => { this.resetResizablePanels(); },
      },
    ];
  }

  private navigationFocusActions(): AppAction[] {
    return [
      {
        id: "app.navigation.focus-machines",
        title: "Focus Machines",
        description: "Move keyboard focus to the machine selector",
        shortcut: "mod+g m",
        group: "Navigation",
        closesActionPalette: true,
        run: () => this.focusNavigationSection("machines"),
      },
      {
        id: "app.navigation.focus-projects",
        title: "Focus Projects",
        description: "Move keyboard focus to the projects list",
        shortcut: "mod+g p",
        group: "Navigation",
        closesActionPalette: true,
        run: () => this.focusNavigationSection("projects"),
      },
      {
        id: "app.navigation.focus-workspaces",
        title: "Focus Workspaces",
        description: "Move keyboard focus to the workspaces list",
        shortcut: "mod+g w",
        group: "Navigation",
        closesActionPalette: true,
        run: () => this.focusNavigationSection("workspaces"),
      },
      {
        id: "app.navigation.focus-sessions",
        title: "Focus Sessions",
        description: "Move keyboard focus to the sessions list",
        shortcut: "mod+g s",
        group: "Navigation",
        closesActionPalette: true,
        run: () => this.focusNavigationSection("sessions"),
      },
    ];
  }

  private ensureGatewayPluginsLoaded(): Promise<void> {
    this.gatewayPluginLoadPromise ??= this.loadExternalPlugins();
    return this.gatewayPluginLoadPromise;
  }

  private async loadExternalPlugins(): Promise<void> {
    await this.registerExternalPlugins("PI WEBUI plugins", () => loadExternalPlugins());
  }

  private async loadPluginsForSelectedMachine(): Promise<void> {
    const machine = this.state.selectedMachine;
    if (machine?.kind !== "remote") return;
    await this.loadPluginsForMachine(machine);
  }

  private async loadPluginsForMachine(machine: Machine): Promise<void> {
    await this.ensureGatewayPluginsLoaded();
    if (machine.kind !== "remote" || this.loadedMachinePluginIds.has(machine.id)) return;
    const existing = this.machinePluginLoadPromises.get(machine.id);
    if (existing !== undefined) return existing;

    const load = this.registerExternalPlugins(`PI WEBUI plugins from ${machine.name}`, () => loadExternalPlugins(`api/machines/${encodeURIComponent(machine.id)}/pi-webui-plugins/manifest.json`, {
      machineId: machine.id,
      shouldLoadPlugin: (entry) => this.plugins.shouldLoadRemotePlugin(entry.id, entry.machineSpecific),
    }))
      .then((loaded) => { if (loaded) this.loadedMachinePluginIds.add(machine.id); })
      .finally(() => { this.machinePluginLoadPromises.delete(machine.id); });
    this.machinePluginLoadPromises.set(machine.id, load);
    await load;
  }

  private async registerExternalPlugins(label: string, load: () => Promise<PiWebUiPluginRegistration[]>): Promise<boolean> {
    try {
      const registrations = await load();
      for (const registration of registrations) {
        try {
          this.plugins.register(registration);
        } catch (error) {
          console.warn(`Failed to register PI WEBUI plugin ${registration.id}`, error);
        }
      }
      this.synchronizeMemoryPollingForSelectedWorkspace();
      this.synchronizeLearnedSkillsPollingForSelectedWorkspace();
      this.synchronizeWorkspaceTasksObservationForSelectedWorkspace();
      this.applyPreferredTheme(false);
      this.requestUpdate();
      return true;
    } catch (error) {
      console.warn(`Failed to load ${label}`, error);
      return false;
    }
  }

  private createPromptEditor(): PluginPromptEditor {
    return {
      insertText: (text: string) => {
        const editor = this.promptEditor?.view;
        if (!editor) return;
        if (!editor.hasFocus) editor.focus();
        const sel = editor.state.selection.main;
        editor.dispatch({
          changes: { from: sel.from, to: sel.to, insert: text },
          selection: { anchor: sel.from + text.length },
        });
      },
      getText: () => {
        return this.promptEditor?.view?.state.doc.toString() ?? "";
      },
      getSelection: () => {
        const editor = this.promptEditor?.view;
        if (!editor) return null;
        const sel = editor.state.selection.main;
        if (sel.empty) return null;
        return { start: sel.from, end: sel.to, text: editor.state.sliceDoc(sel.from, sel.to) };
      },
    };
  }

  private createPluginRuntimeContext(): PluginRuntimeContext {
    return this.createPluginRuntimeContextForOrigin("core", selectedMachineId(this.state));
  }

  private createPluginRuntimeContextForOrigin(origin: string, machineId: string): PluginRuntimeContext {
    const createContext = (scopedOrigin: string): PluginRuntimeContext => installPluginRuntimeScope({
      state: this.state,
      prompt: this.createPromptEditor(),
      piWebUiUnstable: {
        terminalCommandRuns: this.terminalCommandRunsForOrigin(scopedOrigin, machineId),
        openSettings: (section) => { this.openSettings(section); },
      },
      openActionPalette: () => { this.setState({ actionPaletteOpen: true }); },
      focusPrompt: () => { void this.focusChatComposer(); },
      addProject: () => { this.openProjectDialog(); },
      addMachine: () => { this.openMachineDialog(); },
      refreshSelectedMachine: async () => {
        await Promise.all([this.machines.refreshMachineHealth(), this.machines.refreshMachineRuntime()]);
      },
      removeSelectedMachine: () => this.removeMachine(),
      openSelectedMachine: () => { this.openSelectedMachine(); },
      configureAuth: () => this.auth.openLogin(),
      logoutAuth: () => this.auth.openLogout(),
      openThemePicker: () => { this.openThemeDialog(); },
      selectMainView: (view) => { this.selectMainView(view); },
      selectWorkspaceTool: (tool) => { this.openWorkspaceTool(tool); },
      openTerminal: (options) => { this.openTerminal(options); },
      refreshFiles: () => this.files.refreshFiles(),
      refreshGit: () => this.git.refreshGit(),
      refreshAppData: () => this.refreshAppData(),
      checkForPiWebUiUpdates: () => this.piWebUiStatusController.checkForUpdates(),
      reloadPage: () => { this.hardReloadApp(); },
      deleteWorkspace: (workspace) => this.deleteWorkspace(workspace),
      startSession: () => this.withChatScrollTransition(() => this.startSessionAndOpenChat()),
      archiveSession: () => this.sessions.archiveSession(),
      reloadSession: () => this.sessions.reloadSession(),
      deleteCachedNewSession: () => this.sessions.deleteCachedNewSession(),
      stopActiveWork: () => this.sessions.stopActiveWork(),
      sessionLinks: this.sessionLinks,
    }, createContext);
    return createContext(origin);
  }

  private createActivityRailContext(contributionId: QualifiedContributionId): ActivityRailContext {
    const machine = pluginMachineFromState(this.state);
    const workspace = this.state.selectedWorkspace;
    // Activity callbacks can outlive a render, so host.close is valid only for this active instance.
    const activityRailGeneration = this.activeActivityRailId === contributionId
      ? this.activeActivityRailGeneration
      : undefined;
    const isSessionGraph = this.plugins.getActivityRailItems()
      .some((activity) => activity.id === contributionId && this.isSessionGraphContribution(activity));
    const createContext = (origin: string): InternalActivityRailContext => installActivityRailScope({
      ...this.createPluginRuntimeContextForOrigin(origin, machine.id),
      machine,
      ...(workspace === undefined ? {} : {
        workspaceScope: {
          workspace,
          files: this.createWorkspaceFiles(workspace, machine.id),
          terminal: this.createWorkspacePanelTerminal(workspace, machine.id, origin),
        },
      }),
      ...(this.state.sessionGraphResolution === undefined ? {} : { sessionGraphResolution: this.state.sessionGraphResolution }),
      host: {
        requestRender: () => { this.requestUpdate(); },
        ...(isSessionGraph ? {
          refreshSessionGraph: async () => {
            if (activityRailGeneration !== undefined && this.activeActivityRailItem()?.generation === activityRailGeneration) {
              await this.sessionGraphAvailability?.refresh();
            }
          },
        } : {}),
        close: () => {
          if (activityRailGeneration !== undefined) {
            this.closeActivityRailItem(contributionId, activityRailGeneration);
          }
        },
      },
      onRefreshMemory: () => { void this.memory.refresh(); },
      onRefreshLearnedSkills: () => { void this.learnedSkills.refresh(); },
    }, createContext);
    return createContext("core");
  }

  private activityRailItems(): ActivityRailDisplayItem[] {
    const activities = this.plugins.getActivityRailItems();
    this.synchronizeMemoryPollingForSelectedWorkspace(activities);
    this.synchronizeLearnedSkillsPollingForSelectedWorkspace(activities);
    return activities.flatMap((activity) => this.projectActivityRailItems(
      [activity],
      this.createActivityRailContext(activity.id),
    ));
  }

  private projectActivityRailItems(
    items: readonly QualifiedActivityRailContribution[],
    context: ActivityRailContext,
  ): ActivityRailDisplayItem[] {
    return visibleActivityRailItems(items, context, this.reportActivityRailError);
  }

  private activeActivityRailItem(): ActiveActivityRailItem | undefined {
    const captured = this.capturedActivityRailDialog;
    if (captured === undefined || this.activeActivityRailId !== captured.contributionId
      || selectedFeatureTargetKey(captured.target) !== selectedFeatureTargetKey(this.activityRailTarget())) return undefined;
    const activity = this.plugins.getActivityRailItems().find((item) => item.id === captured.contributionId);
    if (activity !== captured.contribution) return undefined;
    return { activity, context: this.createActivityRailContext(activity.id), generation: captured.generation };
  }

  private openActivityRailItem(id: QualifiedContributionId, restoreFocus: () => void): void {
    const resolved = this.resolveActivityRailItem(id);
    if (resolved === undefined) return;
    this.closeCompactActivityRail();
    this.activityRailRestoreFocus = restoreFocus;
    this.activeActivityRailGeneration += 1;
    this.capturedActivityRailDialog = {
      contributionId: id,
      contribution: resolved.activity,
      generation: this.activeActivityRailGeneration,
      target: this.activityRailTarget(),
    };
    this.activeActivityRailId = id;
    this.synchronizeSessionGraphOwnership();
  }

  private resolveActivityRailItem(id: QualifiedContributionId): ResolvedActivityRailItem | undefined {
    const activity = this.plugins.getActivityRailItems().find((item) => item.id === id);
    if (activity === undefined) return undefined;
    const context = this.createActivityRailContext(id);
    if (!this.projectActivityRailItems([activity], context).some((item) => item.id === id)) return undefined;
    return { activity, context };
  }

  private closeActivityRailItem(id: QualifiedContributionId, generation: number): void {
    if (this.activeActivityRailId !== id || this.activeActivityRailGeneration !== generation) return;
    const restoreFocus = this.activityRailRestoreFocus;
    this.activityRailRestoreFocus = undefined;
    this.capturedActivityRailDialog = undefined;
    this.activeActivityRailId = undefined;
    this.synchronizeSessionGraphOwnership();
    if (restoreFocus !== undefined) void this.updateComplete.then(() => {
      if (this.activeActivityRailId === undefined && this.activeActivityRailGeneration === generation) restoreFocus();
    });
  }

  private readonly closeCompactActivityRail = (): void => {
    if (!this.compactRailOpen) return;
    this.compactRailOpen = false;
    const launcher = this.compactActivityRailLauncher;
    void this.updateComplete.then(() => {
      if (!this.compactRailOpen && this.activeActivityRailId === undefined) {
        if (launcher !== undefined) this.restoreActivityRailFocus(launcher);
        else this.currentCompactActivityRailLauncher()?.focus();
      }
    });
  };

  private readonly toggleCompactActivityRail = (source?: HTMLElement): void => {
    if (this.appShell.isDesktopActivityRailLayout) return;
    if (!this.compactRailOpen && source !== undefined) this.compactActivityRailLauncher = source;
    this.compactRailOpen = !this.compactRailOpen;
  };

  private readonly handleCompactRailDialogChange = (dialog: HTMLElement | undefined): void => {
    if (this.compactRailDialog === dialog) return;
    this.compactRailDialog = dialog;
  };

  private restoreActivityRailFocus(source: HTMLElement): void {
    if (source.isConnected) {
      source.focus();
      return;
    }
    const compactLauncher = this.compactActivityRailLauncher;
    if (!this.appShell.isDesktopActivityRailLayout && compactLauncher?.isConnected === true) {
      compactLauncher.focus();
      return;
    }
    if (this.appShell.isDesktopActivityRailLayout) {
      this.activityRail?.focusSettingsButton();
      return;
    }
    this.currentCompactActivityRailLauncher()?.focus();
  }

  private currentCompactActivityRailLauncher(): HTMLElement | undefined {
    const contextBar = this.renderRoot.querySelector("app-context-bar");
    const launcher = contextBar?.shadowRoot?.querySelector<HTMLElement>(".activity-rail-action-button");
    return launcher?.isConnected === true ? launcher : undefined;
  }

  private notificationPresentation(): NotificationPresentation {
    const machineId = selectedMachineId(this.state);
    return deriveNotificationPresentation({
      selectedSession: this.state.selectedSession,
      selectedMachine: this.state.selectedMachine,
      machineHealth: this.state.machineStatuses[machineId],
      machineRuntime: this.state.machineRuntimes[machineId],
      acceptedSupport: this.notifications.acceptedSupportFor(machineId),
      runtimeGeneration: this.notifications.runtimeGenerationFor(machineId),
      selectionGeneration: this.notifications.selectionGeneration,
      inbox: this.state.selectedNotificationInbox,
      operation: this.notificationEnvironmentOperation ?? this.notifications.inboxOperation,
      isClientPendingStart: isClientPendingStartSessionInfo(this.state.selectedSession),
    });
  }

  private notificationSessionTitle(): string {
    const session = this.state.selectedSession;
    return session === undefined ? "Selected session" : sessionLabel(session);
  }

  private notificationSurfaceSemanticElement(): HTMLElement | undefined {
    const surface = this.notificationTray;
    return surface?.isConnected === true ? surface : undefined;
  }

  private notificationEventInside(event: Event): boolean {
    const path = event.composedPath();
    const surface = this.notificationSurfaceElement();
    return (surface !== undefined && path.includes(surface))
      || path.some((entry) => entry instanceof HTMLElement && (entry.matches(".notifications-button") || entry.matches(".activity-rail-action-button")));
  }

  private notificationSurfaceElement(): HTMLElement | undefined {
    const surface = this.shadowRoot?.querySelector<HTMLElement>(".notification-surface");
    return surface?.isConnected === true ? surface : undefined;
  }

  private readonly onNotificationPointerDown = (event: PointerEvent): void => {
    this.notificationFocusToken += 1;
    if (!this.notificationSurfaceOpen) return;
    if (this.notificationEventInside(event)) {
      const surface = this.notificationSurfaceElement();
      if (surface !== undefined && event.composedPath().includes(surface)) this.captureNotificationFocusIntent();
      return;
    }
    this.notificationRestoreFocusAllowed = false;
    this.closeNotificationSurface(false);
  };

  private readonly onNotificationFocusIn = (event: FocusEvent): void => {
    this.notificationFocusToken += 1;
    if (!this.notificationSurfaceOpen) return;
    const path = event.composedPath();
    const surface = this.notificationSurfaceElement();
    if (surface !== undefined && path.includes(surface)) {
      this.captureNotificationFocusIntent();
      return;
    }
    const isLauncher = path.some((entry) => entry instanceof HTMLElement && entry.matches(".notifications-button, .activity-rail-action-button"));
    if (isLauncher) return;
    this.notificationFocusIntent = undefined;
    this.notificationRestoreFocusAllowed = false;
  };

  private captureNotificationFocusIntent(): void {
    const presentation = this.notificationPresentation();
    if (presentation.kind === "ineligible") return;
    const control = this.notificationTray?.focusedControl();
    this.notificationFocusIntent = {
      token: this.notificationFocusToken,
      surfaceGeneration: this.notificationSurfaceGeneration,
      selectionGeneration: this.notifications.selectionGeneration,
      target: presentation.target,
      destination: control === undefined ? "heading" : "equivalent-control",
      ...(control === undefined ? {} : { control }),
    };
  }

  private readonly onNotificationSurfacePointerDown = (event: PointerEvent): void => {
    if (event.target === event.currentTarget && !this.appShell.isDesktopActivityRailLayout) this.closeNotificationSurface(true);
  };

  private notificationFocusState(): NotificationSurfaceState {
    const tray = this.notificationTray;
    const active = tray?.shadowRoot?.activeElement;
    return {
      focusControl: tray?.focusedControl(),
      focusInside: active instanceof HTMLElement,
    };
  }

  private notificationFocusIntentFor(control?: NotificationSurfaceControl): NotificationSurfaceFocusIntent | undefined {
    const presentation = this.notificationPresentation();
    if (presentation.kind === "ineligible") return undefined;
    return {
      token: ++this.notificationFocusToken,
      surfaceGeneration: this.notificationSurfaceGeneration,
      selectionGeneration: this.notifications.selectionGeneration,
      target: presentation.target,
      destination: control === undefined ? "heading" : "equivalent-control",
      ...(control === undefined ? {} : { control }),
    };
  }

  private validateNotificationFocusIntent(intent: NotificationSurfaceFocusIntent): boolean {
    if (!this.notificationSurfaceOpen || this.notificationFocusIntent?.token !== intent.token) return false;
    if (intent.surfaceGeneration !== this.notificationSurfaceGeneration
      || intent.selectionGeneration !== this.notifications.selectionGeneration
      || intent.token !== this.notificationFocusToken) return false;
    const presentation = this.notificationPresentation();
    return presentation.kind !== "ineligible" && notificationTargetKey(presentation.target) === notificationTargetKey(intent.target);
  }

  private syncNotificationSurface(): void {
    if (this.notificationEnvironmentSelectionGeneration !== this.notifications.selectionGeneration) {
      this.notificationEnvironmentSelectionGeneration = this.notifications.selectionGeneration;
      this.notificationEnvironmentOperation = undefined;
      this.notificationEnvironmentError = undefined;
      this.notificationEnvironmentRetry = undefined;
    }
    const desktop = this.appShell.isDesktopActivityRailLayout;
    if (this.notificationLastDesktopLayout !== undefined && this.notificationLastDesktopLayout !== desktop && this.notificationSurfaceOpen) {
      const prior = this.notificationFocusState();
      this.notificationSurfaceGeneration += 1;
      this.notificationFocusIntent = undefined;
      this.scheduleNotificationFocusIntent(prior.focusInside ? prior.focusControl : undefined);
      this.notificationRestoreFocusTarget = this.currentNotificationLauncher();
    }
    this.notificationLastDesktopLayout = desktop;
    const presentation = this.notificationPresentation();
    if (this.notificationSurfaceOpen && presentation.kind === "ineligible") {
      const shouldFallback = this.notificationFocusIntent !== undefined;
      this.closeNotificationSurface(false);
      if (shouldFallback) this.scheduleNotificationFocusFallback();
    } else if (this.notificationSurfaceOpen && this.hasBlockingAppModal()) {
      this.closeNotificationSurface(false);
    } else if (this.notificationSurfaceOpen && presentation.kind !== "ineligible" && this.notificationFocusIntent !== undefined
      && notificationTargetKey(this.notificationFocusIntent.target) !== notificationTargetKey(presentation.target)) {
      this.notificationSurfaceGeneration += 1;
      this.scheduleNotificationFocusIntent();
    }
    if (!desktop && this.notificationSurfaceOpen) this.compactRailOpen = false;
    this.syncNotificationBackgroundIsolation();
    this.syncNotificationControlRelations();
    const root = this.shadowRoot;
    if (root !== null) {
      const contextBar = root.querySelector("app-context-bar");
      const activityRail = root.querySelector("activity-rail");
      void Promise.all([
        contextBar instanceof AppContextBar ? contextBar.updateComplete : undefined,
        activityRail instanceof HTMLElement && "updateComplete" in activityRail ? activityRail.updateComplete : undefined,
      ]).then(() => {
        if (this.isConnected && this.shadowRoot === root) this.syncNotificationControlRelations();
      });
    }
  }

  private syncNotificationControlRelations(): void {
    const root = this.shadowRoot;
    if (root === null) return;
    const surface = this.notificationSurfaceSemanticElement();
    if (surface === undefined) return;
    const accessibilitySurface = this.notificationSurfaceElement();
    const controlledSurfaces = accessibilitySurface === undefined || accessibilitySurface === surface
      ? [surface]
      : [surface, accessibilitySurface];
    const contextBar = root.querySelector("app-context-bar");
    const contextSurface = this.notificationSurfaceOpen ? surface : this.compactRailDialog ?? surface;
    if (contextBar instanceof AppContextBar) {
      contextBar.controlledSurface = contextSurface;
      const launcher = contextBar.shadowRoot?.querySelector<HTMLButtonElement>(".activity-rail-action-button");
      if (launcher !== null && launcher !== undefined) {
        launcher.ariaControlsElements = contextSurface === surface ? controlledSurfaces : [contextSurface];
      }
    }
    const hosts = [this.renderRoot.querySelector("activity-rail")];
    for (const host of hosts) {
      if (!(host instanceof HTMLElement)) continue;
      Reflect.set(host, "notificationSurface", surface);
      const buttons = host.shadowRoot?.querySelectorAll<HTMLButtonElement>(".notifications-button, .activity-rail-action-button") ?? [];
      for (const button of buttons) {
        button.ariaControlsElements = controlledSurfaces;
      }
    }
  }

  private syncNotificationBackgroundIsolation(): void {
    const root = this.shadowRoot;
    if (root === null) return;
    const shell = root.querySelector<HTMLElement>(".shell");
    if (shell === null) return;
    const shouldIsolate = this.notificationSurfaceOpen && !this.appShell.isDesktopActivityRailLayout;
    if (shouldIsolate && !this.isolatedNotificationBackground.has(shell)) {
      this.isolatedNotificationBackground.set(shell, { inert: shell.inert, ariaHidden: shell.getAttribute("aria-hidden") });
      shell.inert = true;
      shell.setAttribute("aria-hidden", "true");
    } else if (!shouldIsolate) {
      this.restoreNotificationBackgroundIsolation();
    }
  }

  private restoreNotificationBackgroundIsolation(): void {
    for (const [element, previous] of this.isolatedNotificationBackground) {
      element.inert = previous.inert;
      if (previous.ariaHidden === null) element.removeAttribute("aria-hidden");
      else element.setAttribute("aria-hidden", previous.ariaHidden);
    }
    this.isolatedNotificationBackground.clear();
  }

  private hasBlockingAppModal(): boolean {
    return this.activeActivityRailId !== undefined
      || this.settingsSection !== undefined
      || this.state.treeDialog !== undefined
      || this.state.modelDialog !== undefined
      || this.state.thinkingDialog !== undefined
      || this.state.commandDialog !== undefined
      || this.state.actionPaletteOpen
      || this.projectBrowserOpen
      || this.statisticsProject !== undefined
      || this.sessionBrowserOpen
      || this.state.projectDialogOpen
      || this.state.machineDialogOpen
      || this.sessionCleanupDialog !== undefined
      || this.historyWindow !== undefined
      || this.modelsConfigDialogOpen
      || this.skillsConfigDialogOpen
      || this.pluginsConfigDialogOpen
      || this.systemPromptDialogOpen
      || this.state.themeDialog !== undefined
      || this.state.authDialog !== undefined
      || this.gitUpdateManagerPanelOpen
      || this.terminalModalOpen
      || this.recentProjectDialogEntry !== undefined;
  }

  private openNotificationSurface(source: HTMLElement, event: MouseEvent): void {
    if (this.notificationPresentation().kind === "ineligible") return;
    if (this.notificationSurfaceOpen) {
      this.closeNotificationSurface(true);
      return;
    }
    const desktop = this.appShell.isDesktopActivityRailLayout;
    this.notificationSurfaceGeneration += 1;
    this.notificationFocusToken += 1;
    if (desktop) {
      this.notificationRestoreFocusTarget = source;
    } else {
      this.notificationRestoreFocusTarget = this.currentCompactActivityRailLauncher();
      this.compactActivityRailLauncher = this.notificationRestoreFocusTarget;
      this.compactRailOpen = false;
    }
    this.notificationSurfaceOpen = true;
    this.notificationRestoreFocusAllowed = true;
    if (desktop) {
      this.notificationFocusIntent = event.detail === 0 ? this.notificationFocusIntentFor() : undefined;
    } else {
      this.notificationFocusIntent = this.notificationFocusIntentFor();
      this.syncNotificationBackgroundIsolation();
    }
  }

  private closeNotificationSurface(restoreFocus: boolean): void {
    if (!this.notificationSurfaceOpen) return;
    const shouldRestoreFocus = restoreFocus && this.notificationRestoreFocusAllowed;
    const target = shouldRestoreFocus ? this.currentNotificationLauncher() ?? this.notificationRestoreFocusTarget : undefined;
    this.notificationSurfaceGeneration += 1;
    const focusToken = ++this.notificationFocusToken;
    this.notificationFocusIntent = undefined;
    this.notificationSurfaceOpen = false;
    this.notificationRestoreFocusTarget = undefined;
    this.notificationRestoreFocusAllowed = true;
    void this.updateComplete.then(() => {
      if (!shouldRestoreFocus || this.notificationSurfaceOpen || this.notificationFocusToken !== focusToken || this.hasBlockingAppModal()) return;
      if (target?.isConnected === true && !(target instanceof HTMLButtonElement && target.disabled)) {
        target.focus();
        return;
      }
      this.restoreNotificationFocusFallback();
    });
  }

  private currentNotificationLauncher(): HTMLElement | undefined {
    if (this.appShell.isDesktopActivityRailLayout) {
      const button = this.renderRoot.querySelector("activity-rail")?.shadowRoot?.querySelector<HTMLButtonElement>(".notifications-button");
      return button?.isConnected === true && !button.disabled ? button : undefined;
    }
    const launcher = this.currentCompactActivityRailLauncher();
    return launcher?.isConnected === true && !launcher.hasAttribute("disabled") ? launcher : undefined;
  }

  private scheduleNotificationFocusIntent(control?: NotificationSurfaceControl): void {
    const surfaceGeneration = this.notificationSurfaceGeneration;
    const selectionGeneration = this.notifications.selectionGeneration;
    const desktop = this.appShell.isDesktopActivityRailLayout;
    const focusToken = ++this.notificationFocusToken;
    void this.updateComplete.then(() => {
      if (!this.notificationSurfaceOpen
        || this.notificationSurfaceGeneration !== surfaceGeneration
        || this.notifications.selectionGeneration !== selectionGeneration
        || this.appShell.isDesktopActivityRailLayout !== desktop
        || this.notificationFocusToken !== focusToken) return;
      if (!desktop) this.syncNotificationBackgroundIsolation();
      this.notificationFocusIntent = this.notificationFocusIntentFor(control);
    });
  }

  private scheduleNotificationFocusFallback(): void {
    const focusToken = this.notificationFocusToken;
    void this.updateComplete.then(() => {
      if (!this.notificationSurfaceOpen && this.notificationFocusToken === focusToken && !this.hasBlockingAppModal()) this.restoreNotificationFocusFallback();
    });
  }

  private restoreNotificationFocusFallback(): void {
    const desktop = this.appShell.isDesktopActivityRailLayout;
    const railButton = this.renderRoot.querySelector("activity-rail")?.shadowRoot?.querySelector<HTMLButtonElement>(".notifications-button");
    if (desktop && railButton?.isConnected === true && !railButton.disabled) {
      railButton.focus();
      return;
    }
    const launcher = this.currentCompactActivityRailLauncher();
    if (launcher !== undefined && !launcher.hasAttribute("disabled")) {
      launcher.focus();
      return;
    }
    this.renderRoot.querySelector<HTMLElement>("main")?.focus();
  }

  private readonly toggleNotificationsFromRail = (source: HTMLButtonElement, event: MouseEvent): void => {
    this.openNotificationSurface(source, event);
  };

  private readonly closeNotificationsFromTray = (): void => {
    this.closeNotificationSurface(true);
  };

  private async retryNotifications(): Promise<void> {
    if (this.notificationEnvironmentRetry !== undefined) return this.notificationEnvironmentRetry;
    const presentation = this.notificationPresentation();
    if (presentation.kind === "ineligible" || presentation.kind === "unsupported" || presentation.kind === "fresh" || presentation.kind === "loading") return;
    const target = presentation.target;
    const operation: NotificationEnvironmentOperation = {
      target,
      selectionGeneration: this.notifications.selectionGeneration,
      kind: presentation.kind === "offline" ? "checking-health" : "checking-capability",
    };
    this.notificationEnvironmentOperation = operation;
    this.notificationEnvironmentError = undefined;
    const run = this.runNotificationEnvironmentRetry(operation, presentation.kind);
    this.notificationEnvironmentRetry = run;
    try {
      await run;
    } finally {
      if (this.notificationEnvironmentRetry === run) this.notificationEnvironmentRetry = undefined;
      if (this.notificationEnvironmentOperation === operation) {
        this.notificationEnvironmentOperation = undefined;
        this.requestUpdate();
      }
    }
  }

  private async runNotificationEnvironmentRetry(
    operation: NotificationEnvironmentOperation,
    initialKind: NotificationPresentation["kind"],
  ): Promise<void> {
    const { target } = operation;
    const ownership: MachineRefreshOwnership = {
      isCurrent: () => this.isCurrentNotificationEnvironmentOperation(operation),
      onError: (error) => {
        if (!ownership.isCurrent()) return;
        this.notificationEnvironmentError = { kind: operation.kind, message: `Unable to check notification availability: ${errorMessage(error)}` };
        this.requestUpdate();
      },
    };
    if (initialKind === "offline") {
      const health = await this.machines.refreshMachineHealth(target.machineId, ownership);
      if (!ownership.isCurrent()) return;
      if (health?.ok !== true || health.status === "offline" || health.status === "error") {
        this.notificationEnvironmentError ??= { kind: "checking-health", message: "Notifications remain unavailable while this machine is offline." };
        return;
      }
      operation.kind = "checking-capability";
      this.requestUpdate();
    }
    if (initialKind === "offline" || initialKind === "capability-unavailable") {
      const runtime = await this.machines.refreshMachineRuntime(target.machineId, ownership);
      if (!ownership.isCurrent()) return;
      if (runtime?.ok !== true) {
        this.notificationEnvironmentError ??= { kind: "checking-capability", message: "Notification support could not be checked. Retry to try again." };
        return;
      }
      const supported = supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsNotifications)
        || this.notifications.acceptedSupportFor(target.machineId) !== undefined;
      if (!supported) {
        this.notificationEnvironmentError = { kind: "checking-capability", message: "This runtime does not support session notifications." };
        return;
      }
    }
    if (!ownership.isCurrent()) return;
    this.notificationEnvironmentOperation = undefined;
    await this.notifications.refreshSelectedSession({ id: target.sessionId, cwd: target.cwd }, target.machineId);
  }

  private isCurrentNotificationEnvironmentOperation(operation: NotificationEnvironmentOperation): boolean {
    const machine = this.state.selectedMachine;
    const session = this.state.selectedSession;
    return this.notificationEnvironmentOperation === operation
      && this.notifications.selectionGeneration === operation.selectionGeneration
      && machine !== undefined
      && session !== undefined
      && session.archived !== true
      && !isClientPendingStartSessionInfo(session)
      && notificationTargetKey({ machineId: machine.id, sessionId: session.id, cwd: session.cwd }) === notificationTargetKey(operation.target);
  }

  private readonly validateNotificationFocus = (intent: NotificationSurfaceFocusIntent): boolean => this.validateNotificationFocusIntent(intent);

  private readonly dismissNotificationFromTray = (notificationId: string): void => {
    this.handleDismissNotification(notificationId);
  };

  private readonly dismissAllNotificationsFromTray = (): void => {
    this.handleDismissAllNotifications();
  };

  private async deleteWorkspace(workspace = this.state.selectedWorkspace): Promise<void> {
    if (workspace === undefined) return;
    if (!canDeleteWorkspace(workspace)) {
      this.setState({ error: "Only secondary Git worktrees can be deleted" });
      return;
    }
    if (isWorkspaceDeletionPending(this.state, workspace)) return;
    const label = workspace.branch ?? workspace.label;
    const confirmed = confirm(`Delete workspace ${label}?\n\nThis will run git worktree remove and delete:\n${workspace.path}\n\nThe Git branch will not be deleted.`);
    if (!confirmed) return;

    const machineId = selectedMachineId(this.state);
    try {
      const run = await workspacesApi.deleteWorkspace(workspace.projectId, workspace.id, machineId);
      if (selectedMachineId(this.state) !== machineId) return;
      this.recordWorkspaceDeletionRun(run, machineId);
      const commandWorkspace = await this.workspaceForCommandRun(run);
      if (selectedMachineId(this.state) !== machineId) return;
      if (commandWorkspace !== undefined) void this.openRuntimeTerminal(machineId, commandWorkspace, { terminalId: run.terminalId });
    } catch (error) {
      if (selectedMachineId(this.state) === machineId) this.setState({ error: `Failed to start workspace deletion: ${errorMessage(error)}` });
    }
  }

  private async workspaceForCommandRun(run: TerminalCommandRun): Promise<Workspace | undefined> {
    let workspaces = this.state.selectedProject?.id === run.projectId ? this.state.workspaces : this.state.workspacesByProjectId[run.projectId];
    if (workspaces === undefined || workspaces.length === 0) workspaces = await this.workspaces.refreshProjectWorkspaces(run.projectId);
    return workspaces.find((workspace) => workspace.id === run.workspaceId);
  }

  private recordWorkspaceDeletionRun(run: TerminalCommandRun, machineId: string): void {
    if (selectedMachineId(this.state) !== machineId) return;
    const workspaceId = targetWorkspaceIdForRun(run);
    if (workspaceId === undefined) return;
    this.setState({ workspaceDeletionRuns: { ...this.state.workspaceDeletionRuns, [workspaceId]: run } });
    this.updateWorkspaceDeletionPolling();
  }

  private async refreshWorkspaceDeletionRuns(): Promise<void> {
    if (this.refreshingWorkspaceDeletionRuns) return;
    const machineId = selectedMachineId(this.state);
    const project = this.state.selectedProject;
    if (project === undefined) {
      this.setState({ workspaceDeletionRuns: {} });
      this.updateWorkspaceDeletionPolling();
      return;
    }

    this.refreshingWorkspaceDeletionRuns = true;
    try {
      const runs = await this.terminalCommandRunsForOrigin("core", machineId).listCommandRuns(workspaceDeletionRunFilter(project.id));
      if (selectedMachineId(this.state) !== machineId) return;
      const latestRuns = latestWorkspaceDeletionRuns(runs);
      this.setState({ workspaceDeletionRuns: latestRuns });
      for (const run of Object.values(latestRuns)) {
        if (!isWorkspaceDeletionRunPending(run)) await this.handleCompletedWorkspaceDeletionRun(run, machineId);
      }
    } catch (error) {
      console.warn("Failed to refresh workspace deletion runs", error);
    } finally {
      this.refreshingWorkspaceDeletionRuns = false;
      this.updateWorkspaceDeletionPolling();
    }
  }

  private updateWorkspaceDeletionPolling(): void {
    const hasPendingDeletion = Object.values(this.state.workspaceDeletionRuns).some(isWorkspaceDeletionRunPending);
    if (hasPendingDeletion && this.workspaceDeletionPollTimer === undefined) {
      this.workspaceDeletionPollTimer = window.setInterval(() => { void this.refreshWorkspaceDeletionRuns(); }, 1000);
      return;
    }
    if (!hasPendingDeletion && this.workspaceDeletionPollTimer !== undefined) {
      window.clearInterval(this.workspaceDeletionPollTimer);
      this.workspaceDeletionPollTimer = undefined;
    }
  }

  private async handleCompletedWorkspaceDeletionRun(run: TerminalCommandRun, machineId = selectedMachineId(this.state)): Promise<void> {
    if (selectedMachineId(this.state) !== machineId) return;
    const runKey = machineScopedKey(machineId, run.id);
    if (this.handledWorkspaceDeletionRunIds.has(runKey)) return;
    const workspaceId = targetWorkspaceIdForRun(run);
    if (workspaceId === undefined) return;
    this.handledWorkspaceDeletionRunIds.add(runKey);

    if (run.status === "succeeded") {
      await this.workspaces.refreshAfterWorkspaceDeleted(run.projectId, workspaceId);
      if (selectedMachineId(this.state) !== machineId) return;
      this.setState({ workspaceDeletionRuns: omitWorkspaceDeletionRun(this.state.workspaceDeletionRuns, workspaceId) });
      this.updateWorkspaceDeletionPolling();
      return;
    }

    if (run.status === "failed") {
      this.setState({ error: "Workspace deletion failed. See terminal output." });
      this.updateWorkspaceDeletionPolling();
    }
  }

  private openProjectBrowser(restoreFocus: () => void): void {
    this.projectBrowserRestoreFocus = restoreFocus;
    this.projectBrowserOpen = true;
  }

  private async showProjectStatistics(project: Project): Promise<void> {
    const requestGeneration = ++this.statisticsRequestGeneration;
    const machineId = selectedMachineId(this.state);
    const requestIsCurrent = () => requestGeneration === this.statisticsRequestGeneration
      && selectedMachineId(this.state) === machineId;
    this.statisticsProject = project;
    this.statisticsReport = undefined;
    this.statisticsSessionCount = undefined;
    this.statisticsError = undefined;
    this.statisticsLoading = true;
    try {
      const workspaces = await workspacesApi.workspaces(project.id, machineId);
      if (!requestIsCurrent()) return;
      const scope = {
        projectPath: project.path,
        liveCwds: workspaces.map((workspace) => workspace.path),
      };
      void projectsApi.projectUsageCount(scope, machineId).then(
        ({ sessionCount }) => {
          if (requestIsCurrent() && this.statisticsLoading) this.statisticsSessionCount = sessionCount;
        },
        () => undefined,
      );
      const report = await projectsApi.projectUsage(scope, machineId);
      if (!requestIsCurrent()) return;
      this.statisticsReport = report;
    } catch (error: unknown) {
      if (!requestIsCurrent()) return;
      this.statisticsError = error instanceof Error ? error.message : String(error);
    } finally {
      if (requestIsCurrent()) this.statisticsLoading = false;
    }
  }

  private closeProjectStatistics(): void {
    this.statisticsRequestGeneration += 1;
    this.statisticsProject = undefined;
    this.statisticsReport = undefined;
    this.statisticsSessionCount = undefined;
    this.statisticsError = undefined;
    this.statisticsLoading = false;
  }

  private closeProjectBrowser(options: { restoreFocus?: boolean } = {}): void {
    const restoreFocus = options.restoreFocus === true ? this.projectBrowserRestoreFocus : undefined;
    this.projectBrowserRestoreFocus = undefined;
    this.projectBrowserOpen = false;
    if (restoreFocus !== undefined) void this.updateComplete.then(() => { restoreFocus(); });
  }

  private selectProjectFromBrowser(project: Project): void {
    this.closeProjectBrowser();
    void this.selectNavigationItem("projects", "workspaces", () => this.workspaces.selectProject(project));
  }

  private addProjectFromBrowser(): void {
    this.closeProjectBrowser();
    this.openProjectDialog();
  }

  private openSessionBrowser(restoreFocus: () => void): void {
    if (this.state.selectedProject === undefined) return;
    this.sessionBrowserRestoreFocus = restoreFocus;
    this.sessionBrowserOpen = true;
  }

  private closeSessionBrowser(options: { restoreFocus?: boolean } = {}): void {
    const restoreFocus = options.restoreFocus === true ? this.sessionBrowserRestoreFocus : undefined;
    this.sessionBrowserRestoreFocus = undefined;
    this.sessionBrowserOpen = false;
    if (restoreFocus !== undefined) void this.updateComplete.then(() => { restoreFocus(); });
  }

  private selectSessionFromBrowser(session: SessionInfo): void {
    this.closeSessionBrowser();
    void this.selectNavigationItem("sessions", "chat", () => this.selectSessionFromNavigation(session));
  }

  private openProjectDialog(): void {
    this.setState({ projectDialogOpen: true });
  }

  private openMachineDialog(): void {
    this.machineDialogTarget = undefined;
    this.machineDialogFocusRequestTimeout = false;
    this.machineDialogGeneration += 1;
    this.setState({ machineDialogOpen: true, error: "" });
  }

  /**
   * Open the machine dialog prefilled for one remote machine.
   *
   * Editing is not selecting: the machine keeps its id, so the current
   * workspace, session, drafts, and attachments stay where they are.
   */
  private openMachineEditDialog(machine: Machine): void {
    if (machine.kind !== "remote") return;
    this.machineDialogTarget = machine;
    this.machineDialogFocusRequestTimeout = true;
    this.machineDialogGeneration += 1;
    this.setState({ machineDialogOpen: true, error: "" });
  }

  private closeMachineDialog(): void {
    this.machineDialogGeneration += 1;
    this.machineDialogTarget = undefined;
    this.machineDialogFocusRequestTimeout = false;
    this.setState({ machineDialogOpen: false });
  }

  /**
   * Raise the patience of the machine whose read actually failed, and only
   * while that failure still describes the selected scope.
   */
  private raiseSessionListLimit(failure: SessionListFailure): void {
    const machine = this.state.selectedMachine;
    const project = this.state.selectedProject;
    const workspace = this.state.selectedWorkspace;
    if (this.state.sessionListFailure !== failure || machine === undefined || project === undefined || workspace === undefined) return;
    if (machine.kind !== "remote" || machine.id !== failure.scope.machineId) return;
    if (project.id !== failure.scope.projectId || project.path !== failure.scope.projectPath) return;
    if (workspace.id !== failure.scope.workspaceId || workspace.path !== failure.scope.workspacePath) return;
    this.openMachineEditDialog(machine);
  }

  private async submitMachineDialog(input: MachineDialogSubmit, generation: number): Promise<void> {
    const target = this.machineDialogTarget;
    const patch = {
      name: input.name,
      baseUrl: input.baseUrl,
      requestTimeoutMs: input.requestTimeoutMs,
      ...(input.token === undefined ? {} : { token: input.token }),
    };
    // Every completion belongs to the dialog that submitted it. A superseded
    // submit may persist its record, but it must not select, publish its
    // failure, or close a dialog the user opened for something else.
    const ownership = { isCurrent: () => generation === this.machineDialogGeneration };
    if (target === undefined) {
      const machine = await this.machines.addMachine(patch, ownership);
      if (machine === undefined || !ownership.isCurrent()) return;
      this.closeMachineDialog();
      this.schedulePiWebUiStatusRefresh();
      return;
    }
    const machine = await this.machines.updateMachine(target.id, patch, ownership).catch(() => undefined);
    if (machine === undefined || !ownership.isCurrent()) return;
    this.closeMachineDialog();
  }

  private async removeMachine(machine: Machine | undefined = this.state.selectedMachine): Promise<void> {
    if (machine === undefined || machine.kind === "local") return;
    if (!window.confirm(`Remove ${machine.name}?\n\nThis only removes it from this PI WEBUI gateway.`)) return;
    const wasSelected = this.state.selectedMachine?.id === machine.id;
    if (wasSelected) this.rememberCurrentMachineNavigation();
    const fallback = await this.machines.deleteMachine(machine, { selectFallback: !wasSelected });
    if (!this.state.machines.some((candidate) => candidate.id === machine.id)) {
      this.machineNavigation.forget(machine.id);
      this.files.forgetScope(machine.id);
    }
    if (wasSelected && fallback !== undefined) await this.selectMachineWithMemory(fallback, { rememberCurrent: false });
  }

  private openSelectedMachine(): void {
    const machine = this.state.selectedMachine;
    if (machine?.kind !== "remote" || machine.baseUrl === undefined) return;
    window.open(machine.baseUrl, "_blank", "noopener,noreferrer");
  }

  private runAction(action: AppAction): void {
    void Promise.resolve()
      .then(() => action.run())
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`Action failed: ${action.id}`, error);
        this.setState({ error: `Action failed: ${message}` });
      });
  }

  private async openModelDialog() {
    const models = await this.sessions.listModels();
    const currentProvider = this.state.status?.model?.provider;
    const currentId = this.state.status?.model?.id;
    const sorted = [...models].sort((a, b) => {
      const providerA = a.provider ?? "";
      const providerB = b.provider ?? "";
      if (providerA !== providerB) return providerA.localeCompare(providerB);
      return (a.id ?? "").localeCompare(b.id ?? "");
    });
    this.setState({
      modelDialog: {
        title: "Select Model",
        ...(currentProvider !== undefined && currentId !== undefined ? { selectedValue: `${currentProvider}/${currentId}` } : {}),
        options: sorted.map((model) => {
          const provider = model.provider ?? "";
          const id = model.id ?? "";
          const isCurrent = provider === currentProvider && id === currentId;
          return {
            value: `${provider}/${id}`,
            label: id + (isCurrent ? " ✓ current" : ""),
            ...(provider === "" ? {} : { group: provider }),
          };
        }),
      },
    });
  }

  private async pickModel(value: string) {
    this.setState({ modelDialog: undefined });
    const slash = value.indexOf("/");
    if (slash <= 0) return;
    const provider = value.slice(0, slash);
    const modelId = value.slice(slash + 1);
    if (!this.sessionModelPolicySupported()) {
      await this.sessions.setModel(provider, modelId);
      return;
    }

    const draft = await this.prepareActiveModelPolicyDraft();
    if (draft === undefined || draft !== this.activeModelPolicyDraftForState(this.state) || draft.mode !== "exact") return;
    const catalog = this.selectedMachineModelTierCatalog();
    const option = catalog?.models.find((candidate) => (
      candidate.model.provider === provider && candidate.model.id === modelId
    ));
    if (option === undefined) {
      if (catalog !== undefined) this.modelTierCatalogError = `Model ${provider}/${modelId} is unavailable in the model policy catalog`;
      return;
    }
    this.modelTierCatalogError = "";
    this.setActiveModelPolicyDraft(updateDraftExactModel(draft, option));
    this.scheduleActiveExactModelPolicyApply();
  }

  private openStarterModelDialog(): void {
    const defaults = this.starterSessionDefaults;
    if (defaults === undefined) return;
    const fullSelection = this.starterModelPolicySelectionSupported();
    const selectedExact = fullSelection ? this.starterModelPolicy?.exact : undefined;
    const currentProvider = selectedExact?.model.provider ?? defaults.model?.provider;
    const currentId = selectedExact?.model.id ?? defaults.model?.id;
    const availableModels = fullSelection
      ? (this.selectedMachineModelTierCatalog()?.models ?? []).map((option) => ({
          provider: option.model.provider,
          id: option.model.id,
          ...(option.name === undefined ? {} : { name: option.name }),
        }))
      : [...defaults.models];
    const selectedIsUnavailable = currentProvider !== undefined
      && currentId !== undefined
      && !availableModels.some((model) => model.provider === currentProvider && model.id === currentId);
    const models = selectedIsUnavailable
      ? [...availableModels, { provider: currentProvider, id: currentId }]
      : availableModels;
    const sorted = [...models].sort((a, b) => {
      const providerA = a.provider ?? "";
      const providerB = b.provider ?? "";
      if (providerA !== providerB) return providerA.localeCompare(providerB);
      return (a.id ?? "").localeCompare(b.id ?? "");
    });
    this.setState({
      modelDialog: {
        title: "Select Default Model",
        source: "starter",
        ...(currentProvider !== undefined && currentId !== undefined ? { selectedValue: `${currentProvider}/${currentId}` } : {}),
        options: sorted.map((model) => {
          const provider = model.provider ?? "";
          const id = model.id ?? "";
          const isCurrent = provider === currentProvider && id === currentId;
          return {
            value: `${provider}/${id}`,
            label: id + (isCurrent ? " ✓ current" : "") + (isCurrent && selectedIsUnavailable ? " (unavailable)" : ""),
            ...(provider === "" ? {} : { group: provider }),
          };
        }),
      },
    });
  }

  private async pickStarterModel(value: string): Promise<void> {
    this.setState({ modelDialog: undefined });
    const slash = value.indexOf("/");
    if (slash <= 0) return;
    if (this.starterModelPolicySelectionSupported()) {
      const current = this.starterModelPolicy;
      const provider = value.slice(0, slash);
      const id = value.slice(slash + 1);
      const option = this.selectedMachineModelTierCatalog()?.models.find((candidate) => (
        candidate.model.provider === provider && candidate.model.id === id
      ));
      if (current === undefined || option === undefined) return;
      this.setStarterModelPolicyDraft(updateDraftExactModel(current, option));
      return;
    }
    await this.updateStarterSessionDefaults({ model: { provider: value.slice(0, slash), modelId: value.slice(slash + 1) } });
  }

  private openThemeDialog() {
    const themes = this.plugins.getThemes();
    const resolution = this.resolveCurrentThemePreference(themes);
    const selectedThemeId = resolution.selectedTheme?.id;
    const autoValue = this.themePreference.auto ? THEME_AUTO_OFF_VALUE : THEME_AUTO_ON_VALUE;
    this.setState({
      themeDialog: {
        title: "Select Theme",
        selectedValue: selectedThemeId === undefined ? autoValue : `${THEME_OPTION_PREFIX}${selectedThemeId}`,
        options: [
          {
            value: autoValue,
            label: `Auto ${this.themePreference.auto ? "✓ on" : "off"}`,
            description: this.autoThemeDescription(resolution),
          },
          ...themes.map((theme) => ({
            value: `${THEME_OPTION_PREFIX}${theme.id}`,
            label: this.themeOptionLabel(theme, selectedThemeId),
            description: this.themeOptionDescription(theme),
          })),
        ],
      },
    });
  }

  private pickTheme(value: string) {
    this.setState({ themeDialog: undefined });
    if (value === THEME_AUTO_ON_VALUE || value === THEME_AUTO_OFF_VALUE) {
      const selectedThemeId = this.resolveCurrentThemePreference().selectedTheme?.id;
      if (selectedThemeId === undefined) return;
      this.themePreference = { themeId: selectedThemeId, auto: value === THEME_AUTO_ON_VALUE };
      this.applyPreferredTheme(true);
      return;
    }
    if (!value.startsWith(THEME_OPTION_PREFIX)) return;
    const themeId = value.slice(THEME_OPTION_PREFIX.length);
    const theme = this.plugins.getThemes().find((candidate) => candidate.id === themeId);
    if (theme === undefined) return;
    this.themePreference = { themeId: theme.id, auto: this.themePreference.auto };
    this.applyPreferredTheme(true);
  }

  private applyPreferredTheme(persist: boolean): void {
    const theme = this.resolveCurrentThemePreference().activeTheme;
    if (theme === undefined) return;
    this.activeThemeId = theme.id;
    applyPiWebUiTheme(theme);
    if (persist) writeStoredThemePreference(this.themePreference);
  }

  private resolveCurrentThemePreference(themes = this.plugins.getThemes()): ThemePreferenceResolution {
    return resolveThemePreference({
      themes,
      themePairs: this.plugins.getThemePairs(),
      preference: this.themePreference,
      prefersLight: this.systemPrefersLight(),
    });
  }

  private themePairForTheme(themeId: QualifiedContributionId): QualifiedThemePairContribution | undefined {
    return findThemePairForTheme(this.plugins.getThemePairs(), themeId);
  }

  private systemPrefersLight(): boolean {
    return this.systemLightThemeMedia?.matches ?? false;
  }

  private autoThemeDescription(resolution: ThemePreferenceResolution): string {
    if (!this.themePreference.auto) return "Follow the system light/dark preference when the selected theme has a pair.";
    if (resolution.selectedTheme === undefined) return "Follow the system light/dark preference when the selected theme has a pair.";
    if (resolution.selectedThemePair === undefined) return "On, but the selected theme has no light/dark pair, so it will stay selected.";
    return `On · ${resolution.selectedThemePair.name} follows the system ${this.systemPrefersLight() ? "light" : "dark"} preference.`;
  }

  private themeOptionLabel(theme: QualifiedThemeContribution, selectedThemeId: QualifiedContributionId | undefined): string {
    const markers = [
      ...(theme.id === selectedThemeId ? ["selected"] : []),
      ...(theme.id === this.activeThemeId && theme.id !== selectedThemeId ? ["active"] : []),
    ];
    return markers.length === 0 ? theme.name : `${theme.name} ✓ ${markers.join(" · ")}`;
  }

  private themeOptionDescription(theme: QualifiedThemeContribution): string {
    const parts: string[] = [theme.colorScheme];
    if (this.themePairForTheme(theme.id) !== undefined) parts.push("auto pair");
    if (theme.description !== undefined) parts.push(theme.description);
    return parts.join(" · ");
  }

  private async openThinkingDialog() {
    const levels = await this.sessions.listThinkingLevels();
    const current = this.state.status?.thinkingLevel ?? "off";
    this.setState({
      thinkingDialog: {
        title: "Select Thinking Level",
        selectedValue: current,
        options: levels.map((level) => { const description = thinkingDescription(level); return { value: level, label: `${level}${level === current ? " ✓ current" : ""}`, ...(description === undefined ? {} : { description }) }; }),
      },
    });
  }

  private async pickThinking(value: string) {
    this.setState({ thinkingDialog: undefined });
    if (value === "") return;
    if (!this.sessionModelPolicySupported()) {
      await this.sessions.setThinkingLevel(value);
      return;
    }

    const draft = await this.prepareActiveModelPolicyDraft();
    if (draft === undefined || draft !== this.activeModelPolicyDraftForState(this.state) || draft.mode !== "exact") return;
    const next = updateDraftExactThinking(draft, value);
    this.setActiveModelPolicyDraft(next);
    const option = this.selectedMachineModelTierCatalog()?.models.find((candidate) => (
      candidate.model.provider === next.exact.model.provider && candidate.model.id === next.exact.model.id
    ));
    if (option?.thinkingLevels.includes(value) !== true) {
      this.cancelActiveModelPolicyApply();
      this.modelTierCatalogError = `Thinking level ${value} is unsupported by ${next.exact.model.provider}/${next.exact.model.id}`;
      return;
    }
    this.modelTierCatalogError = "";
    this.scheduleActiveExactModelPolicyApply();
  }

  private openStarterThinkingDialog(): void {
    const defaults = this.starterSessionDefaults;
    if (defaults === undefined) return;
    const current = this.starterModelPolicySelectionSupported()
      ? this.starterModelPolicy?.exact.thinkingLevel ?? defaults.thinkingLevel
      : defaults.thinkingLevel;
    const levels = defaults.thinkingLevels.includes(current)
      ? defaults.thinkingLevels
      : [current, ...defaults.thinkingLevels];
    this.setState({
      thinkingDialog: {
        title: "Select Default Thinking Level",
        source: "starter",
        selectedValue: current,
        options: levels.map((level) => { const description = thinkingDescription(level); return { value: level, label: `${level}${level === current ? " ✓ current" : ""}`, ...(description === undefined ? {} : { description }) }; }),
      },
    });
  }

  private async pickStarterThinking(value: string): Promise<void> {
    this.setState({ thinkingDialog: undefined });
    if (value === "") return;
    if (this.starterModelPolicySelectionSupported()) {
      const current = this.starterModelPolicy;
      if (current !== undefined) this.setStarterModelPolicyDraft(updateDraftExactThinking(current, value));
      return;
    }
    await this.updateStarterSessionDefaults({ thinkingLevel: value });
  }

  private async updateStarterSessionDefaults(update: SessionDefaultsUpdate): Promise<void> {
    const workspace = this.state.selectedWorkspace;
    if (workspace === undefined) return;
    const machineId = selectedMachineId(this.state);
    try {
      const defaults = await sessionsApi.updateSessionDefaults(workspace.path, update, machineId);
      if (selectedMachineId(this.state) !== machineId || this.state.selectedWorkspace?.id !== workspace.id) return;
      this.starterSessionDefaults = defaults;
      this.starterNotice = undefined;
      this.starterModelPolicyPreferenceReadError = defaults.starterModelPolicyPreferenceError ?? "";
      const current = this.starterModelPolicy;
      const next = current === undefined
        ? seedStarterModelPolicyDraft(defaults)
        : relinkStarterExactBranch(current, defaults);
      this.starterModelPolicy = next;
      const exact = starterExactSelection(defaults);
      if (next.mode === "exact" && exact !== undefined && sameExactSelection(next.exact, exact)) {
        this.persistStarterModelPolicyPreference(next);
      }
    } catch (error) {
      if (selectedMachineId(this.state) === machineId && this.state.selectedWorkspace?.id === workspace.id) {
        this.publishStarterNotice(starterFailureNotice(
          "defaults-failed",
          `Could not save this workspace's model defaults. ${errorMessage(error)}`,
          { machineId, workspaceId: workspace.id },
        ));
      }
    }
  }

  private sendPrompt(text: string, streamingBehavior?: "steer" | "followUp", attachments?: import("../api").PromptAttachment[], delivery?: import("../../../shared/apiTypes").PromptAttachmentDelivery): void {
    const hasAttachments = attachments !== undefined && attachments.length > 0;
    if (!hasAttachments && streamingBehavior === undefined && this.auth.handleSlashCommand(text)) return;
    const workTarget = this.selectedProjectWorkTarget();
    void this.sessions.send(text, streamingBehavior, attachments, delivery).then((accepted) => {
      if (accepted) this.recordProjectWork(workTarget);
    });
  }

  // Stable handler identities for child components. Inlined arrow closures
  // would be a fresh reference on every render, forcing Lit to re-commit the
  // bindings each time the app re-renders; bound class fields keep them constant.
  private readonly handleSendPrompt = (text: string, streamingBehavior?: "steer" | "followUp", attachments?: import("../api").PromptAttachment[], delivery?: import("../../../shared/apiTypes").PromptAttachmentDelivery): void => {
    this.sendPrompt(text, streamingBehavior, attachments, delivery);
  };

  private readonly handleStartSessionPrompt = (text: string, streamingBehavior?: "steer" | "followUp", attachments?: import("../api").PromptAttachment[], delivery?: import("../../../shared/apiTypes").PromptAttachmentDelivery): void => {
    const hasAttachments = attachments !== undefined && attachments.length > 0;
    if (!hasAttachments && streamingBehavior === undefined && this.auth.handleSlashCommand(text)) return;
    if (this.starterModelPolicyBlocksStart()) {
      const scope = this.starterNoticeScope();
      if (scope !== undefined) this.publishStarterNotice(starterPolicyBlockedNotice(scope));
      return;
    }
    this.starterNotice = undefined;
    // Capture the starter state before the controller inserts and selects its
    // pending row. A failed start retains this draft for a retry; a successful
    // stale completion cannot clear a newer draft or another workspace's draft.
    const workspaceId = this.state.selectedWorkspace?.id;
    const startMachineId = selectedMachineId(this.state);
    const workTarget = this.selectedProjectWorkTarget(startMachineId);
    const starterModelPolicy = this.starterModelPolicy;
    const decision = this.starterModelPolicyInputs()?.decision;
    const plusInitializer = decision?.kind === "fallback"
      ? decision.requested
      : this.starterPlusModelPolicyInitializer();
    const usePlusStart = this.starterModelPolicySelectionSupported(startMachineId);
    if (usePlusStart && plusInitializer === undefined) return;
    const start = plusInitializer !== undefined
      ? this.sessions.startPlusSessionWithPrompt(
          text,
          streamingBehavior,
          attachments,
          delivery ?? "inline",
          plusInitializer,
          () => undefined,
        )
      : this.sessions.startSessionWithPrompt(
          text,
          streamingBehavior,
          attachments,
          delivery,
          this.starterModelPolicyStartSnapshot(),
          (started) => {
            this.clearStarterModelPolicyAfterSuccessfulStart(started, workspaceId, starterModelPolicy);
          },
        );
    void start.then((accepted) => {
      if (accepted) this.recordProjectWork(workTarget);
    }).catch((error: unknown) => {
      if (workspaceId === undefined) return;
      this.publishStarterNotice(starterFailureNotice(
        "start-failed",
        `Could not start the session. ${errorMessage(error)}`,
        { machineId: startMachineId, workspaceId },
      ));
    });
    void this.focusChatComposer();
  };

  private readonly handleSelectStarterModel = (): void => {
    this.openStarterModelDialog();
  };

  private readonly handleSelectStarterThinking = (): void => {
    this.openStarterThinkingDialog();
  };

  private async ensureStarterModelPolicyCatalog(): Promise<ModelTierSettingsResponse | undefined> {
    const current = this.selectedMachineModelTierCatalog();
    if (current !== undefined) return current;
    await this.ensureModelTierCatalog(selectedMachineId(this.state));
    return this.selectedMachineModelTierCatalog();
  }

  private setStarterModelPolicyDraft(draft: SessionModelPolicyDraft): SessionModelPolicyDraft {
    // Any explicit starter edit is a fresh attempt at a valid choice, so it
    // retires the previous refusal notice. A policy-blocked notice is
    // additionally gated on the live block, so a repair retires it even without
    // this reset.
    this.starterNotice = undefined;
    const stored = {
      mode: draft.mode,
      exact: { model: { ...draft.exact.model }, thinkingLevel: draft.exact.thinkingLevel },
      ...(draft.tier === undefined ? {} : { tier: draft.tier }),
    };
    this.starterModelPolicy = stored;
    return stored;
  }

  private readonly handleSelectStarterPolicyMode = async (mode: "exact" | "tiered"): Promise<void> => {
    const current = this.starterModelPolicy;
    if (current === undefined || current.mode === mode) return;

    if (this.starterModelPolicySelectionSupported()) {
      const next = mode === "exact"
        ? selectDraftExact(current)
        : current.tier === undefined
          ? { ...current, mode: "tiered" as const }
          : selectDraftTier(current, current.tier);
      this.setStarterModelPolicyDraft(next);
      void this.ensureModelTierCatalog(selectedMachineId(this.state));
      return;
    }

    if (mode === "exact") {
      const next = selectDraftExact(current);
      this.setStarterModelPolicyDraft(next);
      const defaults = this.starterSessionDefaults;
      const exact = defaults === undefined ? undefined : starterExactSelection(defaults);
      if (exact !== undefined && sameExactSelection(next.exact, exact)) {
        this.persistStarterModelPolicyPreference(next);
      }
      return;
    }

    const next: SessionModelPolicyDraft = current.tier === undefined
      ? { ...current, mode: "tiered" }
      : selectDraftTier(current, current.tier);
    const applied = this.setStarterModelPolicyDraft(next);
    if (next.tier === undefined) {
      void this.ensureModelTierCatalog(selectedMachineId(this.state));
      return;
    }

    const catalog = await this.ensureStarterModelPolicyCatalog();
    if (this.starterModelPolicy !== applied || catalog === undefined) return;
    if (sessionModelPolicyUpdateFromDraft(applied, catalog) !== undefined) {
      this.persistStarterModelPolicyPreference(applied);
    }
  };

  private readonly handleSelectStarterPolicyTier = async (tier: ModelTier): Promise<void> => {
    const current = this.starterModelPolicy;
    const catalog = await this.ensureStarterModelPolicyCatalog();
    if (current === undefined || current !== this.starterModelPolicy || catalog === undefined) return;
    const next = selectDraftTier(current, tier);
    if (this.starterModelPolicySelectionSupported()) {
      this.setStarterModelPolicyDraft(next);
      return;
    }
    if (sessionModelPolicyUpdateFromDraft(next, catalog) === undefined) return;
    this.setStarterModelPolicyDraft(next);
    this.persistStarterModelPolicyPreference(next);
  };

  private readonly handleSelectStarterPolicyThinking = async (level: string): Promise<void> => {
    await this.pickStarterThinking(level);
  };

  private readonly handleSelectActivePolicyMode = async (mode: "exact" | "tiered"): Promise<void> => {
    const draft = await this.prepareActiveModelPolicyDraft();
    if (draft === undefined || draft !== this.activeModelPolicyDraftForState(this.state) || draft.mode === mode) return;
    this.cancelActiveModelPolicyApply();

    if (mode === "exact") {
      this.setActiveModelPolicyDraft(selectDraftExact(draft));
      this.scheduleActiveExactModelPolicyApply();
      return;
    }

    if (draft.tier === undefined) {
      // Preserve an absent remembered tier as absent. The tier menu is the only
      // place that may choose one, so a mode change cannot silently select Standard.
      this.setActiveModelPolicyDraft({ ...draft, mode: "tiered" });
      return;
    }
    this.setActiveModelPolicyDraft(selectDraftTier(draft, draft.tier));
    await this.applyActiveModelPolicyDraft();
  };

  private readonly handleSelectActivePolicyTier = async (tier: ModelTier): Promise<void> => {
    const draft = await this.prepareActiveModelPolicyDraft();
    if (draft === undefined || draft !== this.activeModelPolicyDraftForState(this.state)) return;
    this.cancelActiveModelPolicyApply();
    const next = selectDraftTier(draft, tier);
    this.setActiveModelPolicyDraft(next);
    await this.applyActiveModelPolicyDraft();
  };

  private readonly handleSelectActivePolicyThinking = async (level: string): Promise<void> => {
    await this.pickThinking(level);
  };

  private readonly handleOpenTerminalFromRail = (): void => {
    this.closeCompactActivityRail();
    if (this.state.selectedWorkspace === undefined) return;
    this.terminalModalOpen = true;
  };

  private readonly handleOpenGitUpdateManagerFromRail = (): void => {
    this.closeCompactActivityRail();
    if (this.state.selectedWorkspace === undefined) return;
    this.gitUpdateManagerPanelOpen = true;
  };

  private readonly handleCloseGitUpdateManagerPanel = (): void => {
    this.gitUpdateManagerPanelOpen = false;
  };

  private applyGitUpdateManagerStatus(workspace: Workspace, machineId: string, gitStatus: GitStatusResponse): void {
    const selectedWorkspace = this.state.selectedWorkspace;
    if (selectedMachineId(this.state) !== machineId || selectedWorkspace?.id !== workspace.id || selectedWorkspace.projectId !== workspace.projectId) return;
    this.setState({ gitStatus, gitStale: false });
  }

  private readonly handleOpenThemeFromRail = (): void => {
    this.closeCompactActivityRail();
    this.openThemeDialog();
  };

  private readonly handleRailOrderChange = (order: ReorderableRailItem[]): void => {
    this.railOrder = order;
    writeRailOrder(order);
  };

  private readonly handleCloseTerminalModal = (): void => {
    this.finishTerminalModalPointerInteraction();
    this.terminalModalOpen = false;
  };

  private readonly toggleTerminalModalMaximized = (): void => {
    this.finishTerminalModalPointerInteraction();
    this.terminalModalMaximized = !this.terminalModalMaximized;
  };

  private readonly handleTerminalModalMovePointerDown = (event: TerminalModalPointerEvent): void => {
    this.startTerminalModalPointerInteraction("move", event);
  };

  private readonly handleTerminalModalResizePointerDown = (event: TerminalModalPointerEvent): void => {
    this.startTerminalModalPointerInteraction("resize", event);
  };

  private readonly handleTerminalModalPointerMove = (event: TerminalModalPointerEvent): void => {
    const interaction = this.terminalModalPointerInteraction;
    if (interaction?.pointerId !== event.pointerId) return;
    event.preventDefault();
    const delta = { x: event.clientX - interaction.startClientX, y: event.clientY - interaction.startClientY };
    const viewport = this.terminalModalViewport();
    this.terminalModalBounds = interaction.operation === "move"
      ? moveTerminalModal(interaction.bounds, delta, viewport)
      : resizeTerminalModal(interaction.bounds, delta, viewport);
  };

  private readonly handleTerminalModalPointerUp = (event: TerminalModalPointerEvent): void => {
    if (this.terminalModalPointerInteraction?.pointerId !== event.pointerId) return;
    event.preventDefault();
    this.finishTerminalModalPointerInteraction();
  };

  private readonly handleTerminalModalPointerCancel = (event: TerminalModalPointerEvent): void => {
    if (this.terminalModalPointerInteraction?.pointerId !== event.pointerId) return;
    this.finishTerminalModalPointerInteraction();
  };

  private startTerminalModalPointerInteraction(operation: TerminalModalPointerInteraction["operation"], event: TerminalModalPointerEvent): void {
    if (this.terminalModalMaximized || event.button !== 0) return;
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    const frame = target.closest(".terminal-modal-frame");
    if (!(frame instanceof HTMLElement)) return;

    event.preventDefault();
    event.stopPropagation();
    const bounds = fitTerminalModalBounds(this.terminalModalBoundsFromFrame(frame), this.terminalModalViewport());
    target.setPointerCapture(event.pointerId);
    this.terminalModalBounds = bounds;
    this.terminalModalPointerInteraction = {
      operation,
      pointerId: event.pointerId,
      target,
      startClientX: event.clientX,
      startClientY: event.clientY,
      bounds,
    };
  }

  private terminalModalBoundsFromFrame(frame: HTMLElement): TerminalModalBounds {
    const { left, top, width, height } = frame.getBoundingClientRect();
    return { left, top, width, height };
  }

  private terminalModalViewport(): TerminalModalViewport {
    if (typeof window === "undefined") return { width: 0, height: 0 };
    return { width: window.innerWidth, height: window.innerHeight };
  }

  private terminalModalFrameStyle(): string {
    const bounds = this.terminalModalMaximized ? undefined : this.terminalModalBounds;
    const geometry = bounds === undefined ? "" : `; left: ${String(bounds.left)}px; top: ${String(bounds.top)}px; width: ${String(bounds.width)}px; height: ${String(bounds.height)}px`;
    return `--terminal-modal-opacity: ${String(this.terminalModalOpacity)}%${geometry};`;
  }

  private finishTerminalModalPointerInteraction(): void {
    const interaction = this.terminalModalPointerInteraction;
    if (interaction === undefined) return;
    try {
      interaction.target.releasePointerCapture(interaction.pointerId);
    } catch {
      // Pointer capture may already be gone after a browser cancellation.
    }
    this.terminalModalPointerInteraction = undefined;
  }

  private readonly adjustTerminalFontSize = (delta: number): void => {
    const fontSize = clampTerminalModalFontSize(this.terminalModalFontSize + delta);
    if (fontSize === this.terminalModalFontSize) return;
    this.terminalModalFontSize = fontSize;
    this.persistTerminalModalPreferences();
  };

  private readonly adjustTerminalOpacity = (delta: number): void => {
    const opacity = clampTerminalModalOpacity(this.terminalModalOpacity + delta);
    if (opacity === this.terminalModalOpacity) return;
    this.terminalModalOpacity = opacity;
    this.persistTerminalModalPreferences();
  };

  private persistTerminalModalPreferences(): void {
    writeTerminalModalPreferences({
      fontSize: this.terminalModalFontSize,
      opacity: this.terminalModalOpacity,
    });
  }

  private toggleTerminalTab(): void {
    this.terminalTabHidden = !this.terminalTabHidden;
    this.persistWorkspaceTabVisibility();
  }

  private toggleInfoTab(): void {
    this.infoTabHidden = !this.infoTabHidden;
    this.persistWorkspaceTabVisibility();
  }

  private persistWorkspaceTabVisibility(): void {
    writeWorkspaceTabVisibility({ terminalHidden: this.terminalTabHidden, infoHidden: this.infoTabHidden });
  }

  private readonly handleStopActiveWork = (): void => {
    void this.sessions.stopActiveWork();
  };

  private readonly handleCompact = (): void => {
    void this.sessions.runCommand("/compact");
  };

  private readonly handleToggleHostSpeech = (target: { messageKey: string; text: string }): void => {
    const session = this.state.selectedSession;
    if (session === undefined || selectedMachineId(this.state) !== "local") return;
    const active = this.hostSpeech.snapshot.active;
    if (active?.sessionId === session.id && active.messageKey === target.messageKey) {
      void this.hostSpeech.stop();
      return;
    }
    void this.hostSpeech.startManual({
      machineId: "local",
      sessionId: session.id,
      messageKey: target.messageKey,
      text: target.text,
    });
  };

  private readonly handleClearServerQueue = (): void => {
    void this.sessions.clearServerQueue();
  };

  private readonly handleEditFromHere = async (assistantEntryId: string, draft: ChatMessageEditDraft): Promise<void> => {
    const originMachineId = selectedMachineId(this.state);
    const originSessionId = this.state.selectedSession?.id;
    try {
      const result = await this.sessions.editFromHere(assistantEntryId, draft);
      if (!result.cancelled
        && originSessionId !== undefined
        && selectedMachineId(this.state) === originMachineId
        && this.state.selectedSession?.id === originSessionId) {
        await this.focusChatComposer();
      }
    } catch {
      // SessionController records the actionable error in app state; a message
      // action is fire-and-forget from Lit, so avoid an unhandled rejection.
    }
  };

  private readonly handleForkFromHere = async (userEntryId: string): Promise<void> => {
    await this.sessions.forkFromHere(userEntryId);
  };

  private readonly handleDismissWarning = (dismissId: string): void => {
    void this.sessions.dismissWarning(dismissId);
  };

  private readonly handleDismissNotification = (notificationId: string): void => {
    const presentation = this.notificationPresentation();
    const activeControl = this.notificationTray?.focusedControl();
    if (presentation.kind === "fresh" && activeControl?.role === "dismiss" && activeControl.notificationId === notificationId) {
      const focusTarget = notificationFocusTargetAfterDismiss(presentation.view.notifications, notificationId);
      this.notificationFocusIntent = focusTarget.kind === "header"
        ? this.notificationFocusIntentFor()
        : this.notificationFocusIntentFor({ role: "dismiss", notificationId: focusTarget.notificationId });
    }
    void this.notifications.dismissNotification(notificationId);
  };

  private readonly handleDismissAllNotifications = (): void => {
    this.notificationFocusIntent = this.notificationFocusIntentFor();
    void this.notifications.dismissAll();
  };

  private readonly handleToggleWarnings = (): void => {
    const next = toggleSessionWarnings(this.sessionWarningVisibility);
    if (next === this.sessionWarningVisibility) return;
    this.sessionWarningVisibility = next;
    this.requestUpdate();
  };

  private readonly handleSelectModel = (): void => {
    void this.openModelDialog();
  };

  private readonly handleSelectThinking = (): void => {
    void this.openThinkingDialog();
  };

  /**
   * Whether the active composer may show the policy control, plus the single
   * error string it should display. Requires both the negotiated capability and a
   * live status projection: a peer that supports the feature but has not published
   * a policy status yet has nothing to render a trigger from, and the control would
   * render nothing anyway.
   *
   * A policy transport error outranks a catalog error, because the control cannot
   * open its form at all without a policy response.
   */
  private activeModelPolicyInputs(state: AppState): {
    error: string;
    status: ClientSessionModelPolicyStatus;
    editorStatus: SessionStatus;
    thinkingOptions: ThinkingLevelOption[];
  } | undefined {
    const confirmed = state.status?.modelPolicy;
    if (state.status === undefined || confirmed === undefined || !this.sessionModelPolicySupported()) return undefined;
    const draft = this.activeModelPolicyDraftForState(state);
    if (draft === undefined) {
      return {
        error: state.modelPolicyError ?? this.modelTierCatalogError,
        status: confirmed,
        editorStatus: state.status,
        thinkingOptions: this.policyThinkingOptions(confirmed.resolved, state.availableThinkingLevels),
      };
    }

    const tier = draft.tier;
    const tierResolution = tier === undefined || this.selectedMachineModelTierCatalog()?.rows[tier].valid !== true
      ? undefined
      : this.selectedMachineModelTierCatalog()?.ladder?.[tier];
    const resolved = draft.mode === "exact" ? draft.exact : tierResolution ?? confirmed.resolved;
    const status: ClientSessionModelPolicyStatus = {
      mode: draft.mode,
      ...(tier === undefined ? {} : { tier }),
      resolved: { model: { ...resolved.model }, thinkingLevel: resolved.thinkingLevel },
      ladderValid: confirmed.ladderValid,
      ...(confirmed.blockedReason === undefined ? {} : { blockedReason: confirmed.blockedReason }),
    };
    const hasDraftModel = draft.exact.model.provider !== "" && draft.exact.model.id !== "";
    const editorStatus: SessionStatus = draft.mode === "exact"
      ? {
          ...state.status,
          ...(hasDraftModel ? { model: { ...draft.exact.model } } : {}),
          thinkingLevel: draft.exact.thinkingLevel,
          modelPolicy: status,
        }
      : { ...state.status, modelPolicy: status };
    return {
      error: state.modelPolicyError ?? this.modelTierCatalogError,
      status,
      editorStatus,
      thinkingOptions: this.policyThinkingOptions(draft.exact, state.availableThinkingLevels),
    };
  }

  private fileLinkAppBasePath?: string;
  private fileLinkResolverMemo: { key: string; resolve: (rawTarget: string) => string | undefined } | undefined;

  /**
   * Resolve local file targets for the selected session's owning workspace.
   * Ownership is checked with a syntactically valid pathname before any
   * browser URL state is read, so detached renders and nonbrowser hosts never
   * touch `document`.
   */
  private fileLinkResolver(state: AppState, session: SessionInfo): ((rawTarget: string) => string | undefined) | undefined {
    const project = state.selectedProject;
    if (typeof document === "undefined" || project === undefined) {
      this.fileLinkResolverMemo = undefined;
      return undefined;
    }
    const workspaces = state.workspaces.filter((candidate) => candidate.projectId === project.id);
    // The temporary `/` is only an ownership-check input, never a base fallback.
    const ownership = transcriptFileLinkContext(session.cwd, workspaces, selectedMachineId(state), "/");
    if (ownership === undefined) {
      this.fileLinkResolverMemo = undefined;
      return undefined;
    }
    if (this.fileLinkAppBasePath === undefined) {
      const context = browserAppUrlContext();
      this.fileLinkAppBasePath = new URL(context.viteBaseUrl, context.documentBaseUrl).pathname;
    }
    const context = transcriptFileLinkContext(session.cwd, workspaces, selectedMachineId(state), this.fileLinkAppBasePath);
    if (context === undefined) {
      this.fileLinkResolverMemo = undefined;
      return undefined;
    }
    const key = JSON.stringify([session.id, context.cwd, context.projectId, context.workspaceId, context.machineId, context.appBasePath]);
    if (this.fileLinkResolverMemo?.key !== key) {
      const pinned: TranscriptFileLinkContext = Object.freeze({ ...context });
      this.fileLinkResolverMemo = { key, resolve: (raw) => resolveTranscriptFilePreviewUrl(raw, pinned) };
    }
    return this.fileLinkResolverMemo.resolve;
  }

  private renderChatView(state: AppState, session: SessionInfo) {
    const localHostSpeech = selectedMachineId(state) === "local" ? this.hostSpeech.snapshot : undefined;
    const resolveFileLink = this.fileLinkResolver(state, session);
    return html`
      <chat-view .sessionId=${session.id} .sessionInfo=${session} .messages=${state.messages} .messageStart=${state.messagePageStart} .messageEnd=${state.messagePageEnd} .messageTotal=${state.messagePageTotal} .hasMore=${state.messagePageStart > 0} .loadingMore=${state.isLoadingEarlierMessages} .isSendingPrompt=${state.sendingPrompts[session.id] === true} .isCompacting=${state.status?.isCompacting === true} .pendingMessageCount=${state.status?.pendingMessageCount ?? 0} .clientQueuedMessages=${state.clientQueuedSessionMessages[session.id] ?? []} .status=${state.status} .warningCount=${this.sessionWarningVisibility.warningCount} .warningsExpanded=${this.sessionWarningVisibility.warningCount > 0 && !this.sessionWarningVisibility.collapsed} .onToggleWarnings=${this.handleToggleWarnings} .activity=${state.activity} .canClearServerQueue=${this.canClearServerQueue()} .onClearServerQueue=${this.handleClearServerQueue} .canMessageActions=${this.canMessageActions() && session.archived !== true} .onEditFromHere=${this.handleEditFromHere} .onForkFromHere=${this.handleForkFromHere} .hostSpeechStatus=${localHostSpeech?.status} .activeHostSpeechMessageKey=${localHostSpeech?.active?.messageKey ?? ""} .hostSpeechError=${localHostSpeech?.error ?? ""} .onToggleHostSpeech=${localHostSpeech === undefined ? undefined : this.handleToggleHostSpeech} .onDismissWarning=${this.handleDismissWarning} .warningsVisible=${!this.sessionWarningVisibility.collapsed} .onLoadMore=${() => this.withChatPrependTransition(() => this.sessions.loadEarlierMessages())} .resolveFileLink=${resolveFileLink}></chat-view>
    `;
  }

  private renderContextBar() {
    if (this.appShell.isDesktopActivityRailLayout) return null;
    return html`
      <app-context-bar
        .machines=${this.state.machines}
        .machine=${this.state.selectedMachine}
        .project=${this.state.selectedProject}
        .workspace=${this.state.selectedWorkspace}
        .session=${this.state.selectedSession}
        .refreshControl=${this.appShell.shouldShowAppRefreshInContextBar() ? this.renderAppRefresh() : undefined}
        .onOpenSection=${(section: NavigationSection) => { this.openNavigationSection(section); }}
        .onShowActions=${() => { this.setState({ actionPaletteOpen: true }); }}
        .activityRailOpen=${this.compactRailOpen}
        .notificationPresentation=${this.notificationPresentation()}
        .notificationSessionTitle=${this.notificationSessionTitle()}
        .controlledSurface=${this.notificationSurfaceOpen ? this.notificationSurfaceSemanticElement() : this.compactRailDialog ?? this.notificationSurfaceSemanticElement()}
        .controlledSurfaceOpen=${this.notificationSurfaceOpen || this.compactRailOpen}
        .onToggleActivityRail=${this.toggleCompactActivityRail}
      ></app-context-bar>
    `;
  }

  private renderMobileMainTabs() {
    return html`
      <app-mobile-main-tabs
        .tabs=${this.mobileMainTabs()}
        .selectedView=${this.state.mainView}
        .onSelect=${(view: AppState["mainView"]) => { this.selectMainView(view); }}
      ></app-mobile-main-tabs>
    `;
  }

  private mobileMainTabs(): AppMobileMainTab[] {
    const unreadCount = unreadSessionCount(this.state.sessions, this.unreadSessionIds, {
      statuses: this.state.sessionStatuses,
      activities: this.state.sessionActivities,
      sending: this.state.sendingPrompts,
    });
    return [
      {
        id: "navigation",
        label: "Sessions",
        icon: "navigation",
        className: "navigation-tab",
        ...(unreadCount === 0 ? {} : { badge: unreadCount, badgeLabel: `${String(unreadCount)} unread`, badgeTone: "unread" }),
      },
      { id: "chat", label: "Chat", icon: "chat" },
      {
        id: "core:recent-projects",
        label: "Recent Projects",
        icon: renderBuiltinTabIcon("history"),
      },
      ...this.visibleWorkspacePanels().map((panel): AppMobileMainTab => {
        const icon = panel.icon ?? this.mobilePanelIcon(panel);
        return {
          id: panel.id,
          label: panel.title,
          ...(icon === undefined ? {} : { icon }),
          badge: this.mobilePanelBadge(panel),
        };
      }),
    ];
  }

  private renderAppRefresh() {
    return html`<app-refresh-control .onReload=${() => { this.hardReloadApp(); }}></app-refresh-control>`;
  }

  private renderTerminalModal() {
    const state = this.state;
    const machineId = selectedMachineId(state);
    const workTarget: ProjectWorkTarget | undefined = state.selectedWorkspace === undefined
      ? undefined
      : { machineId, projectId: state.selectedWorkspace.projectId };
    const recordWork = () => { this.recordProjectWork(workTarget); };
    return html`
      <div
        class="terminal-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Terminal"
        @click=${(event: MouseEvent) => { if (event.target === event.currentTarget) this.handleCloseTerminalModal(); }}
        @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); this.handleCloseTerminalModal(); } }}
      >
        <div
          class=${this.terminalModalMaximized
            ? "terminal-modal-frame terminal-modal-frame-maximized"
            : this.terminalModalBounds === undefined ? "terminal-modal-frame" : "terminal-modal-frame terminal-modal-frame-positioned"}
          style=${this.terminalModalFrameStyle()}
        >
          <header class="terminal-modal-header">
            <span
              class="terminal-modal-drag-handle"
              @pointerdown=${this.handleTerminalModalMovePointerDown}
              @pointermove=${this.handleTerminalModalPointerMove}
              @pointerup=${this.handleTerminalModalPointerUp}
              @pointercancel=${this.handleTerminalModalPointerCancel}
            >Terminal</span>
            <span class="terminal-modal-font-controls">
              <button type="button" class="terminal-modal-font-btn" @click=${() => { this.adjustTerminalFontSize(-1); }} aria-label="Decrease font size">−</button>
              <span class="terminal-modal-font-size">${this.terminalModalFontSize}px</span>
              <button type="button" class="terminal-modal-font-btn" @click=${() => { this.adjustTerminalFontSize(1); }} aria-label="Increase font size">+</button>
            </span>
            <span class="terminal-modal-font-controls">
              <button type="button" class="terminal-modal-font-btn" @click=${() => { this.adjustTerminalOpacity(-5); }} aria-label="Increase transparency">◐</button>
              <span class="terminal-modal-font-size">${this.terminalModalOpacity}%</span>
              <button type="button" class="terminal-modal-font-btn" @click=${() => { this.adjustTerminalOpacity(5); }} aria-label="Decrease transparency">●</button>
            </span>
            <span
              class="terminal-modal-drag-spacer"
              aria-hidden="true"
              @pointerdown=${this.handleTerminalModalMovePointerDown}
              @pointermove=${this.handleTerminalModalPointerMove}
              @pointerup=${this.handleTerminalModalPointerUp}
              @pointercancel=${this.handleTerminalModalPointerCancel}
            ></span>
            <button
              type="button"
              class="terminal-modal-maximize"
              @click=${this.toggleTerminalModalMaximized}
              aria-label=${this.terminalModalMaximized ? "Restore terminal window" : "Maximize terminal window"}
              title=${this.terminalModalMaximized ? "Restore terminal window" : "Maximize terminal window"}
            >
              <svg class="terminal-modal-maximize-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <rect class=${this.terminalModalMaximized ? "terminal-modal-maximize-icon-hidden" : ""} x="5" y="5" width="14" height="14" rx="1"></rect>
                <g class=${this.terminalModalMaximized ? "" : "terminal-modal-maximize-icon-hidden"}>
                  <rect x="8" y="4" width="12" height="12" rx="1"></rect>
                  <rect x="4" y="8" width="12" height="12" rx="1"></rect>
                </g>
              </svg>
            </button>
            <button type="button" class="terminal-modal-close" @click=${this.handleCloseTerminalModal} aria-label="Close terminal">×</button>
          </header>
          <div class="terminal-modal-body">
            <terminal-panel
              .workspace=${state.selectedWorkspace}
              .machineId=${machineId}
              .autoStart=${true}
              .fontSize=${this.terminalModalFontSize}
              .bgOpacity=${this.terminalModalOpacity}
              .onStarted=${recordWork}
              .onInput=${recordWork}
            ></terminal-panel>
          </div>
          <div
            class="terminal-modal-resize-handle"
            title="Drag to resize terminal"
            aria-hidden="true"
            @pointerdown=${this.handleTerminalModalResizePointerDown}
            @pointermove=${this.handleTerminalModalPointerMove}
            @pointerup=${this.handleTerminalModalPointerUp}
            @pointercancel=${this.handleTerminalModalPointerCancel}
          ></div>
        </div>
      </div>
    `;
  }

  private resetNotificationAnnouncementScope(): void {
    this.notificationAnnouncementScope = undefined;
    this.seenNotificationAnnouncementIds.clear();
    this.notificationAnnouncements = [];
  }

  private syncNotificationAnnouncements(): void {
    const inbox = this.state.selectedNotificationInbox;
    const scope = inbox === undefined ? "none" : JSON.stringify([notificationTargetKey(inbox), inbox.daemonInstanceId]);
    if (scope !== this.notificationAnnouncementScope) {
      this.notificationAnnouncementScope = scope;
      this.seenNotificationAnnouncementIds.clear();
      for (const announcement of inbox?.announcements ?? []) this.seenNotificationAnnouncementIds.add(announcement.id);
      this.notificationAnnouncements = [];
      return;
    }
    const announcements = inbox?.announcements ?? [];
    const next = announcements.filter((announcement) => !this.seenNotificationAnnouncementIds.has(announcement.id));
    this.seenNotificationAnnouncementIds.clear();
    for (const announcement of announcements) this.seenNotificationAnnouncementIds.add(announcement.id);
    if (next.length === 0) return;
    this.notificationAnnouncements = [...this.notificationAnnouncements, ...next].slice(-SESSION_NOTIFICATION_LIMIT);
  }

  private renderNotificationAnnouncements() {
    const current = this.notificationAnnouncements;
    return html`
      <div class="visually-hidden notification-live" aria-live="polite" aria-atomic="false">${repeat(current.filter((announcement) => announcement.severity !== "error"), (announcement) => announcement.id, (announcement) => html`<span data-announcement-id=${announcement.id}>${notificationAnnouncementLabel(announcement)}</span>`)}</div>
      <div class="visually-hidden notification-live" aria-live="assertive" aria-atomic="false">${repeat(current.filter((announcement) => announcement.severity === "error"), (announcement) => announcement.id, (announcement) => html`<span data-announcement-id=${announcement.id}>${notificationAnnouncementLabel(announcement)}</span>`)}</div>
    `;
  }

  override render() {
    const state = this.state;
    const showCompact = state.selectedSession !== undefined
      && state.selectedSession.archived !== true;
    const gitUpdateManagerWorkspace = this.gitUpdateManagerPanelOpen ? state.selectedWorkspace : undefined;
    const activeActivity = this.activeActivityRailItem();
    const activePolicy = this.activeModelPolicyInputs(state);
    return html`
      ${this.renderNotificationAnnouncements()}
      <div class=${this.panelCollapse.shellClass(state.mainView)} style=${this.panelResize.shellStyle({ navigation: this.resizablePanelConstraints("navigation"), workspace: this.resizablePanelConstraints("workspace") })}>
        <activity-rail
          .onOpenTerminal=${this.handleOpenTerminalFromRail}
          .onOpenGitUpdateManager=${this.handleOpenGitUpdateManagerFromRail}
          .onOpenTheme=${this.handleOpenThemeFromRail}
          .terminalCount=${this.state.activeTerminalCount}
          .gitUpdateManagerCount=${gitUpdateManagerChangeCount(state.gitStatus?.files ?? [])}
          .systemPromptEnabled=${this.state.selectedSession !== undefined && this.canViewSystemPrompt()}
          .onOpenSystemPrompt=${() => {
            this.closeCompactActivityRail();
            if (this.state.selectedSession !== undefined && this.canViewSystemPrompt()) this.systemPromptDialogOpen = true;
          }}
          .historyEnabled=${this.canOpenSessionHistory()}
          .onOpenHistory=${() => { this.closeCompactActivityRail(); this.openSessionHistory(); }}
          .onOpenInfo=${() => { this.closeCompactActivityRail(); this.openWorkspaceTool("core:workspace.info"); }}
          .onOpenSettings=${() => { this.closeCompactActivityRail(); this.openSettings(); }}
          .railOrder=${this.railOrder}
          .onRailOrderChange=${this.handleRailOrderChange}
          .showReload=${this.appShell.shouldShowAppRefreshInRail()}
          .onReload=${() => { this.hardReloadApp(); }}
          .pluginItems=${this.activityRailItems()}
          .onOpenPluginActivity=${(id: QualifiedContributionId, source: HTMLElement) => {
            this.openActivityRailItem(id, () => { this.restoreActivityRailFocus(source); });
          }}
          .notificationPresentation=${this.notificationPresentation()}
          .notificationSessionTitle=${this.notificationSessionTitle()}
          .notificationSurfaceOpen=${this.notificationSurfaceOpen}
          .notificationSurface=${this.notificationSurfaceSemanticElement()}
          .compactOpen=${this.compactRailOpen}
          .onToggleNotifications=${this.toggleNotificationsFromRail}
          .onCloseCompact=${this.closeCompactActivityRail}
          .onCompactDialogChange=${this.handleCompactRailDialogChange}
        ></activity-rail>
        <aside id="navigation-panel">
          ${this.appShell.isMobileNavigationLayout ? null : this.renderNavigationPanel()}
        </aside>
        ${this.renderNavigationPanelEdgeControl()}
        <main tabindex="-1" class=${mainViewClass(state.mainView)}>
          ${this.renderContextBar()}
          ${this.renderMobileMainTabs()}
          ${state.error ? html`<div class="error">${state.error}</div>` : null}
          ${this.renderStarterNotice()}
          <div class="mobile-navigation-panel">${this.appShell.isMobileNavigationLayout ? this.renderNavigationPanel() : null}</div>
          ${state.selectedSession ? html`
            ${this.renderChatView(state, state.selectedSession)}
            <prompt-editor .sessionId=${state.selectedSession.id} .cwd=${state.selectedWorkspace?.path} .machineId=${selectedMachineId(state)} .projectId=${state.selectedWorkspace?.projectId} .workspaceId=${state.selectedWorkspace?.id} .workspaceScopedFileSuggestions=${this.supportsWorkspaceFileSuggestions()} .speechInputSettings=${this.speechInputSettings} .disabled=${state.selectedSession.archived === true} .canSteer=${state.status?.isStreaming === true} .isCompacting=${state.status?.isCompacting === true} .canStop=${state.status?.isStreaming === true || state.status?.isBashRunning === true || state.status?.isCompacting === true || (state.status?.pendingMessageCount ?? 0) > 0} .status=${activePolicy === undefined ? statusWithoutModelPolicy(state.status) : activePolicy.editorStatus} .availableThinkingLevels=${state.availableThinkingLevels} .modelPolicyStatus=${activePolicy?.status} .modelTierCatalog=${activePolicy === undefined ? undefined : this.selectedMachineModelTierCatalog()} .policyThinkingOptions=${activePolicy?.thinkingOptions ?? []} .modelPolicyLoading=${activePolicy !== undefined && (state.isLoadingModelPolicy || this.modelTierCatalogLoading)} .modelPolicySaving=${activePolicy !== undefined && state.isSavingModelPolicy} .modelPolicyError=${activePolicy === undefined ? "" : activePolicy.error} .onSelectPolicyMode=${activePolicy === undefined ? undefined : this.handleSelectActivePolicyMode} .onSelectPolicyTier=${activePolicy === undefined ? undefined : this.handleSelectActivePolicyTier} .onSelectPolicyThinking=${activePolicy === undefined ? undefined : this.handleSelectActivePolicyThinking} .sending=${state.sendingPrompts[state.selectedSession.id] === true} .onSend=${this.handleSendPrompt} .onStop=${this.handleStopActiveWork} .onSelectModel=${this.handleSelectModel} .onSelectThinking=${this.handleSelectThinking} .onCompact=${showCompact ? this.handleCompact : undefined}></prompt-editor>
            ${state.commandDialog !== undefined ? html`<command-picker .title=${state.commandDialog.title} .options=${state.commandDialog.options} .onPick=${(value: string) => this.sessions.respondToCommand(state.commandDialog?.requestId ?? "", value)} .onCancel=${() => { this.sessions.cancelCommand(); }}></command-picker>` : null}
          ` : this.shouldShowSessionStartScreen(state)
            ? this.renderSessionStartScreen(state)
            : html`<div class="empty">${this.sessionEmptyMessage()}</div>`}
          ${state.modelDialog !== undefined ? html`<command-picker title=${state.modelDialog.title} .searchable=${true} .options=${state.modelDialog.options} .selectedValue=${state.modelDialog.selectedValue} .onPick=${(value: string) => { void (state.modelDialog?.source === "starter" ? this.pickStarterModel(value) : this.pickModel(value)); }} .onCancel=${() => { this.setState({ modelDialog: undefined }); }}></command-picker>` : null}
          ${state.thinkingDialog !== undefined ? html`<command-picker title=${state.thinkingDialog.title} .options=${state.thinkingDialog.options} .selectedValue=${state.thinkingDialog.selectedValue} .onPick=${(value: string) => { void (state.thinkingDialog?.source === "starter" ? this.pickStarterThinking(value) : this.pickThinking(value)); }} .onCancel=${() => { this.setState({ thinkingDialog: undefined }); }}></command-picker>` : null}
        </main>
        ${this.renderWorkspacePanelEdgeControl()}
        ${this.renderWorkspacePanel()}
        ${state.actionPaletteOpen ? html`<action-palette .actions=${this.getActions()} .onRun=${(action: AppAction) => { if (closesActionPaletteAfterRun(action)) this.setState({ actionPaletteOpen: false }); this.runAction(action); }} .onCancel=${() => { this.setState({ actionPaletteOpen: false }); }}></action-palette>` : null}
        ${this.renderSessionTreeNavigator(state)}
        ${this.projectBrowserOpen ? html`<project-browser-dialog
          .projects=${state.projects}
          .selected=${state.selectedProject}
          .activities=${state.workspaceActivities}
          .workspacesByProjectId=${state.workspacesByProjectId}
          .statisticsAvailable=${this.projectStatisticsAvailable}
          .onShowProjectStatistics=${(project: Project) => {
            this.closeProjectBrowser();
            return this.showProjectStatistics(project);
          }}
          .onSelect=${(project: Project) => { this.selectProjectFromBrowser(project); }}
          .onClose=${() => { this.closeProjectBrowser({ restoreFocus: true }); }}
          .onAdd=${() => { this.addProjectFromBrowser(); }}
          .onCloseProject=${(project: Project) => this.projects.closeProject(project.id)}
          .onCloseProjectTree=${(project: Project) => this.projects.closeProjectTree(project.id)}
          .onPinProject=${(project: Project) => this.projects.pinProject(project.id)}
          .onUnpinProject=${(project: Project) => this.projects.unpinProject(project.id)}
        ></project-browser-dialog>` : null}
        ${this.statisticsProject === undefined ? null : html`
          <project-statistics-dialog
            .project=${this.statisticsProject}
            .report=${this.statisticsReport}
            .loading=${this.statisticsLoading}
            .errorMessage=${this.statisticsError}
            .sessionCount=${this.statisticsLoading ? this.statisticsSessionCount : undefined}
            .onClose=${() => { this.closeProjectStatistics(); }}
          ></project-statistics-dialog>
        `}
        ${this.sessionBrowserOpen && state.selectedProject !== undefined ? html`<session-browser-dialog
          .projectName=${state.selectedProject.name}
          .sessions=${state.projectSessions}
          .statuses=${state.sessionStatuses}
          .activities=${state.sessionActivities}
          .sending=${state.sendingPrompts}
          .unreadSessionIds=${this.unreadSessionIds}
          .selected=${state.selectedSession}
          .onSelect=${(session: SessionInfo) => { this.selectSessionFromBrowser(session); }}
          .onPinSession=${(session: SessionInfo) => this.sessions.pinSession(session)}
          .onUnpinSession=${(session: SessionInfo) => this.sessions.unpinSession(session)}
          .onClose=${() => { this.closeSessionBrowser({ restoreFocus: true }); }}
        ></session-browser-dialog>` : null}
        ${this.historyWindow === undefined ? null : html`<session-history-window .machineId=${this.historyWindow.machineId} .session=${this.historyWindow.session} .onClose=${() => { this.historyWindow = undefined; }}></session-history-window>`}
        ${state.projectDialogOpen ? html`<project-dialog .machineId=${selectedMachineId(state)} .onSubmit=${(path: string, create: boolean) => this.projects.addProject(path, create)} .onCancel=${() => { this.setState({ projectDialogOpen: false }); }}></project-dialog>` : null}
        ${state.machineDialogOpen ? html`<machine-dialog
          .machine=${this.machineDialogTarget}
          .focusRequestTimeout=${this.machineDialogFocusRequestTimeout}
          .error=${state.error}
          .onSubmit=${(input: MachineDialogSubmit) => this.submitMachineDialog(input, this.machineDialogGeneration)}
          .onCancel=${() => { this.closeMachineDialog(); }}
        ></machine-dialog>` : null}
        ${this.sessionCleanupDialog !== undefined ? html`<session-cleanup-dialog .canCleanup=${this.canCleanupSessions()} .unavailableMessage=${this.sessionCleanupUnavailableMessage()} .preview=${this.sessionCleanupDialog.preview} .previewRequest=${this.sessionCleanupDialog.previewRequest} .result=${this.sessionCleanupDialog.result} .loading=${this.sessionCleanupDialog.loading === true} .running=${this.sessionCleanupDialog.running === true} .error=${this.sessionCleanupDialog.error ?? ""} .onPreview=${(request: SessionCleanupRequest) => { void this.previewSessionCleanup(request); }} .onRun=${(request: SessionCleanupRequest) => { void this.runSessionCleanup(request); }} .onForceCleanup=${() => { void this.runForceSessionCleanup(); }} .forceCleanupResult=${this.sessionCleanupDialog.forceCleanupResult} .runningForce=${this.sessionCleanupDialog.runningForce === true} .onClose=${() => { this.closeSessionCleanupDialog(); }}></session-cleanup-dialog>` : null}
        ${this.modelsConfigDialogOpen ? html`<models-config-dialog .machine=${state.selectedMachine} .onClose=${() => { this.modelsConfigDialogOpen = false; }} .onConfigureAuth=${() => { void this.auth.openLogin(); }} .onSaved=${() => { this.handleModelsConfigSaved(); }}></models-config-dialog>` : null}
        ${this.skillsConfigDialogOpen && state.selectedWorkspace !== undefined ? html`<skills-config-dialog .machine=${state.selectedMachine} .cwd=${state.selectedWorkspace.path} .onSkillsChanged=${() => this.projectManagerSkill?.refresh()} .onClose=${() => { this.skillsConfigDialogOpen = false; }}></skills-config-dialog>` : null}
        ${this.pluginsConfigDialogOpen && state.selectedWorkspace !== undefined ? html`<plugins-config-dialog .machine=${state.selectedMachine} .cwd=${state.selectedWorkspace.path} .session=${state.selectedSession} .onPackageMutationAcknowledged=${() => this.projectManagerSkill?.refresh()} .onClose=${() => { this.pluginsConfigDialogOpen = false; }} .onReloaded=${() => this.sessions.refreshSelectedSession(state.selectedSession?.id)}></plugins-config-dialog>` : null}
        ${this.systemPromptDialogOpen && state.selectedSession !== undefined ? html`<system-prompt-dialog .machine=${state.selectedMachine} .session=${state.selectedSession} .onClose=${() => { this.systemPromptDialogOpen = false; }}></system-prompt-dialog>` : null}
        ${state.themeDialog !== undefined ? html`<command-picker title=${state.themeDialog.title} .options=${state.themeDialog.options} .selectedValue=${state.themeDialog.selectedValue} .onPick=${(value: string) => { this.pickTheme(value); }} .onCancel=${() => { this.setState({ themeDialog: undefined }); }}></command-picker>` : null}
        ${state.authDialog !== undefined ? html`<auth-dialog .state=${state.authDialog} .onChooseMethod=${(authType: "oauth" | "api_key") => { void this.auth.chooseLoginMethod(authType); }} .onSelectProvider=${(providerId: string, authType: "oauth" | "api_key") => { void this.auth.selectLoginProvider(providerId, authType); }} .onApiKeyInput=${(value: string) => { this.auth.updateApiKey(value); }} .onSaveApiKey=${() => { void this.auth.saveApiKey(); }} .onLogoutProvider=${(providerId: string) => { void this.auth.logoutProvider(providerId); }} .onOAuthInput=${(value: string) => { this.auth.updateOAuthInput(value); }} .onOAuthRespond=${(value?: string) => { void this.auth.respondOAuth(value); }} .onOAuthCancel=${() => { void this.auth.cancelOAuth(); }} .onCancel=${() => { this.auth.closeDialog(); }}></auth-dialog>` : null}
        ${activeActivity === undefined ? null : keyed(activeActivity.generation, html`<plugin-activity-dialog .activity=${activeActivity.activity} .context=${activeActivity.context} .onClose=${() => { this.closeActivityRailItem(activeActivity.activity.id, activeActivity.generation); }} .onReportError=${this.reportActivityRailError}></plugin-activity-dialog>`)}
        ${gitUpdateManagerWorkspace === undefined ? null : html`<git-update-manager-panel .workspace=${gitUpdateManagerWorkspace} .machineId=${selectedMachineId(state)} .onStatusChange=${(gitStatus: GitStatusResponse) => { this.applyGitUpdateManagerStatus(gitUpdateManagerWorkspace, selectedMachineId(state), gitStatus); }} .onClose=${this.handleCloseGitUpdateManagerPanel}></git-update-manager-panel>`}
        ${this.terminalModalOpen ? this.renderTerminalModal() : null}
        ${keyed(this.recentProjectDialogGeneration, this.renderRecentProjectDialog())}
        ${this.settingsSection !== undefined ? html`<settings-dialog .section=${this.settingsSection} .machine=${state.selectedMachine} .cwd=${state.selectedWorkspace?.path} .machineRuntime=${this.selectedMachineRuntime()} .actions=${this.getDefaultActions()} .speechInputSettings=${this.speechInputSettings} .speechInputSettingsRequestSeq=${this.speechInputSettingsRequestSeq} .isSpeechInputSettingsRequestCurrent=${this.isSpeechInputSettingsRequestCurrent} .showHostSpeechSettings=${selectedMachineId(state) === "local"} .browserNotificationState=${this.browserNotifications?.snapshot} .onSetBrowserNotificationsEnabled=${(enabled: boolean) => this.browserNotifications?.setEnabled(enabled) ?? Promise.resolve()} .onTestBrowserNotification=${() => this.browserNotifications?.sendTestNotification() ?? Promise.resolve("blocked" as const)} .hostSpeechStatus=${selectedMachineId(state) === "local" ? this.hostSpeech.snapshot.status : undefined} .hostSpeechStatusLoading=${selectedMachineId(state) === "local" && this.hostSpeech.snapshot.loadingStatus} .onReloadHostSpeech=${selectedMachineId(state) === "local" ? () => this.hostSpeech.refreshStatus() : undefined} .onNavigate=${(section: SettingsSection) => { this.navigateSettings(section); }} .onClose=${() => { this.closeSettings(); }} .onConfigSaved=${(config: PiWebUiConfigValues) => { this.applyClientConfig(config); }} .onSpeechInputSettingsLoaded=${(response: SpeechInputSettingsResponse) => { this.handleSpeechInputSettingsLoaded(response); }} .onSpeechInputSettingsSaved=${(response: SpeechInputSettingsResponse) => { this.handleSpeechInputSettingsSaved(response); }} .onModelTiersSaved=${(machineId: string, response: ModelTierSettingsResponse) => { this.handleModelTiersSaved(machineId, response); }} .onPackageMutationAcknowledged=${() => this.projectManagerSkill?.refresh()} .onRefreshMachineRuntime=${async (machineId: string) => { await this.machines.refreshMachineRuntime(machineId); }}></settings-dialog>` : null}
      </div>
      <div
        class=${`notification-surface ${this.appShell.isDesktopActivityRailLayout ? "desktop" : "sheet"}`}
        ?hidden=${!this.notificationSurfaceOpen}
        data-open=${String(this.notificationSurfaceOpen)}
        role="group"
        aria-label=${`Notifications for ${this.notificationSessionTitle()}`}
        @pointerdown=${this.onNotificationSurfacePointerDown}
      >
        <session-notification-tray
          ?hidden=${!this.notificationSurfaceOpen}
          aria-hidden=${String(!this.notificationSurfaceOpen)}
          ?inert=${!this.notificationSurfaceOpen}
          .presentation=${this.notificationPresentation()}
          .sessionTitle=${this.notificationSessionTitle()}
          .mode=${this.appShell.isDesktopActivityRailLayout ? "flyout" : "sheet"}
          .open=${this.notificationSurfaceOpen}
          .focusIntent=${this.notificationFocusIntent}
          .errorMessage=${this.notificationEnvironmentError?.message ?? this.notifications.failureMessage}
          .onValidateFocusIntent=${this.validateNotificationFocus}
          .onDismiss=${this.dismissNotificationFromTray}
          .onDismissAll=${this.dismissAllNotificationsFromTray}
          .onRetry=${() => this.retryNotifications()}
          .onClose=${this.closeNotificationsFromTray}
        ></session-notification-tray>
      </div>
    `;
  }

  static override styles = appStyles;
}

function browserNotificationStorage(): BrowserNotificationStorage | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function browserNotificationApi(): BrowserNotificationApi | undefined {
  try {
    if (typeof Notification === "undefined") return undefined;
    const notification = Notification;
    return {
      permission: () => notification.permission,
      requestPermission: () => notification.requestPermission(),
      create: (title, options) => new notification(title, options),
    };
  } catch {
    return undefined;
  }
}

function browserNotificationDocument(): BrowserNotificationDocument {
  try {
    if (typeof document !== "undefined") return document;
  } catch {
    // Fall through to the inert document boundary.
  }
  return {
    visibilityState: "hidden",
    hasFocus: () => false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

function browserNotificationPageEvents(): BrowserNotificationPageEvents {
  try {
    if (typeof window !== "undefined") return window;
  } catch {
    // Fall through to the inert page boundary.
  }
  return {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

function browserNotificationClock(): BrowserNotificationClock {
  try {
    if (typeof window !== "undefined") {
      return {
        now: () => Date.now(),
        setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
        clearTimeout: (handle) => { window.clearTimeout(handle); },
      };
    }
  } catch {
    // Use the global timer boundary below when the window is unavailable.
  }
  return {
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => Number(globalThis.setTimeout(callback, delayMs)),
    clearTimeout: (handle) => { globalThis.clearTimeout(handle); },
  };
}

function browserNotificationOrigin(): string {
  try {
    return typeof window === "undefined" ? "" : window.location.origin;
  } catch {
    return "";
  }
}

function browserNotificationBroadcastChannel(name: string): BrowserNotificationBroadcastChannel | undefined {
  try {
    if (typeof BroadcastChannel === "undefined") return undefined;
    return new BroadcastChannel(name);
  } catch {
    return undefined;
  }
}

function browserNotificationQueryId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // Use the local fallback when the browser crypto boundary is unavailable.
  }
  return `${String(Date.now())}-${String(Math.random())}`;
}

function browserNotificationSecureContext(): boolean {
  try {
    return typeof window !== "undefined" && window.isSecureContext;
  } catch {
    return false;
  }
}

function browserNotificationIndexedDb(): Pick<IDBFactory, "open"> | undefined {
  try {
    if (typeof indexedDB === "undefined") return undefined;
    return indexedDB;
  } catch {
    return undefined;
  }
}

function createPluginRegistry(): PluginRegistry {
  const registry = new PluginRegistry();
  registry.register({ id: "core", plugin: corePlugin });
  registry.register({ id: "themes", plugin: themePackPlugin });
  return registry;
}

function pluginMachineFromState(state: Pick<AppState, "selectedMachine">): PluginMachine {
  const machine = state.selectedMachine;
  if (machine !== undefined) return { id: machine.id, name: machine.name, kind: machine.kind };
  return { id: "local", name: "local", kind: "local" };
}

function unreadChatIdentity(machineId: string, session: Pick<SessionInfo, "id" | "cwd">): string {
  return JSON.stringify([machineId, session.id, session.cwd]);
}

function selectedChatIdentity(state: Pick<AppState, "selectedMachine" | "selectedSession">): string | undefined {
  const session = state.selectedSession;
  return session === undefined ? undefined : unreadChatIdentity(selectedMachineId(state), session);
}

function hostSpeechSelection(state: Pick<AppState, "selectedMachine" | "selectedSession">): { machineId: string; sessionId: string } | undefined {
  const session = state.selectedSession;
  return session === undefined ? undefined : { machineId: selectedMachineId(state), sessionId: session.id };
}

function hostSpeechSelectionsEqual(
  left: ReturnType<typeof hostSpeechSelection>,
  right: ReturnType<typeof hostSpeechSelection>,
): boolean {
  return left?.machineId === right?.machineId && left?.sessionId === right?.sessionId;
}

function activeSessionModelPolicyScope(state: Pick<AppState, "selectedMachine" | "selectedSession">): string | undefined {
  const session = state.selectedSession;
  return session === undefined
    ? undefined
    : JSON.stringify([selectedMachineId(state), session.id, session.cwd]);
}

function starterModelPolicySelectionScope(
  state: Pick<AppState, "selectedMachine" | "selectedWorkspace" | "selectedSession">,
): string {
  return JSON.stringify([
    selectedMachineId(state),
    state.selectedWorkspace?.id,
    state.selectedWorkspace?.path,
    state.selectedSession?.id,
    state.selectedSession?.cwd,
  ]);
}

type ModelTierCatalogLoadGuard = "machine" | "machine-workspace";

function activePolicyComposerScope(state: AppState): string | undefined {
  if (selectedModelPolicyStatus(state) === undefined) return undefined;
  const machineId = selectedMachineId(state);
  if (!sessionModelPolicySupportedForState(state, machineId)) return undefined;
  return activeSessionModelPolicyScope(state);
}

function selectedModelPolicyStatus(state: Pick<AppState, "status">): ClientSessionModelPolicyStatus | undefined {
  return state.status?.modelPolicy;
}

function sessionModelPolicySupportedForState(state: Pick<AppState, "machineRuntimes">, machineId: string): boolean {
  if (machineId === "local") return true;
  const runtime = state.machineRuntimes[machineId];
  return runtime?.ok === true && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsModelPolicy);
}

function starterModelPolicySelectionSupportedForState(
  state: Pick<AppState, "machineRuntimes">,
  machineId: string,
): boolean {
  const runtime = state.machineRuntimes[machineId];
  return runtime?.ok === true
    && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsModelPolicyStarterSelection);
}

function lightweightModelPolicyFallbackSupportedForState(
  state: Pick<AppState, "machineRuntimes">,
  machineId: string,
): boolean {
  const runtime = state.machineRuntimes[machineId];
  return runtime?.ok === true
    && supportsPiWebUiCapability(runtime, PI_WEBUI_CAPABILITIES.sessionsModelPolicyLightweightFallback);
}

function isSessionDefaultsV2Response(
  defaults: SessionDefaultsResponse | SessionDefaultsV2Response | undefined,
): defaults is SessionDefaultsV2Response {
  return defaults !== undefined && "starterModelPolicyContractVersion" in defaults;
}

function sameStarterModelPolicyDraft(
  left: SessionModelPolicyDraft,
  right: SessionModelPolicyDraft,
): boolean {
  return left.mode === right.mode
    && left.tier === right.tier
    && sameExactSelection(left.exact, right.exact);
}

function isMemoryActivityRailItem(activity: QualifiedActivityRailContribution): boolean {
  return activity.id === MEMORY_ACTIVITY_RAIL_ID
    || (activity.sourcePluginId === MEMORY_ACTIVITY_RAIL_PLUGIN_ID && activity.localId === MEMORY_ACTIVITY_RAIL_LOCAL_ID);
}

function isLearnedSkillsActivityRailItem(activity: QualifiedActivityRailContribution): boolean {
  return activity.id === LEARNED_SKILLS_ACTIVITY_RAIL_ID
    || (activity.sourcePluginId === LEARNED_SKILLS_ACTIVITY_RAIL_PLUGIN_ID
      && activity.localId === LEARNED_SKILLS_ACTIVITY_RAIL_LOCAL_ID);
}

function isWorkspaceTasksPanelIdentity(identity: PluginContributionIdentity | undefined): boolean {
  return identity !== undefined
    && (identity.sourcePluginId ?? identity.pluginId) === WORKSPACE_TASKS_PLUGIN_ID
    && identity.localId === WORKSPACE_TASKS_LOCAL_ID;
}

function isWorkspaceTasksPanelContribution(
  contribution: Pick<PluginContributionIdentity, "pluginId" | "sourcePluginId" | "localId">,
): boolean {
  return (contribution.sourcePluginId ?? contribution.pluginId) === WORKSPACE_TASKS_PLUGIN_ID
    && contribution.localId === WORKSPACE_TASKS_LOCAL_ID;
}

function workspaceTasksSelectionFromState(
  state: Pick<AppState, "selectedMachine" | "selectedWorkspace">,
): WorkspaceTasksSelection | undefined {
  const workspace = state.selectedWorkspace;
  if (workspace === undefined) return undefined;
  return {
    machineId: selectedMachineId(state),
    projectId: workspace.projectId,
    workspaceId: workspace.id,
    workspacePath: workspace.path,
  };
}

function workspaceScopeChanged(previous: AppState, next: AppState): boolean {
  return selectedMachineId(previous) !== selectedMachineId(next)
    || previous.selectedProject?.id !== next.selectedProject?.id
    || previous.selectedWorkspace?.id !== next.selectedWorkspace?.id
    || previous.selectedWorkspace?.path !== next.selectedWorkspace?.path;
}

function machineUnreadInputsChanged(previous: AppState, next: AppState): boolean {
  return previous.machines !== next.machines || previous.machineRuntimes !== next.machineRuntimes;
}

function machineActivitySubscriptionInputsChanged(previous: AppState, next: AppState): boolean {
  return previous.machines !== next.machines
    || previous.machineStatuses !== next.machineStatuses
    || (previous.selectedMachine?.id ?? "local") !== (next.selectedMachine?.id ?? "local");
}

function shouldSubscribeToMachineActivity(machine: Machine, health: MachineHealth | undefined): boolean {
  return shouldRefreshMachineActivity(machine, health);
}

function shouldRefreshMachineActivity(machine: Machine, health: MachineHealth | undefined): boolean {
  if (machine.kind === "local") return true;
  const status = health?.status ?? machine.status;
  return status === undefined || status === "unknown" || status === "online";
}

function patchChangesState(state: AppState, patch: Partial<AppState>): boolean {
  return Object.entries(patch).some(([key, value]) => Reflect.get(state, key) !== value);
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function isActive(state: Pick<AppState, "status" | "activity">): boolean {
  return isSessionActive(state.status, state.activity);
}

function isTerminalEvent(event: BrowserRealtimeEvent): event is TerminalUiEvent {
  return event.type === "terminal.created" || event.type === "terminal.exited" || event.type === "terminal.closed";
}

function emptyWorkspaceRouteSurface(): WorkspaceRouteSurface {
  return {};
}

function machineScopedKey(machineId: string, value: string): string {
  return JSON.stringify([machineId, value]);
}

function remoteRouteRestoreRetryDelay(attempt: number): number {
  const index = Math.min(attempt, REMOTE_ROUTE_RESTORE_RETRY_DELAYS_MS.length - 1);
  return REMOTE_ROUTE_RESTORE_RETRY_DELAYS_MS[index] ?? 30_000;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The status to hand the active composer when policy support is withheld.
 *
 * PromptEditor falls back to `status.modelPolicy` when no separate policy status
 * prop is supplied, so leaving the projection on the status object would let the
 * control render with no callbacks — a panel whose Retry is wired to nothing.
 * That window is reachable between a session status arriving and the selected
 * machine's runtime health populating, so drop the projection at the boundary
 * that decided support is unavailable rather than relying on the component.
 */
function statusWithoutModelPolicy(status: SessionStatus | undefined): SessionStatus | undefined {
  if (status?.modelPolicy === undefined) return status;
  const rest: SessionStatus = { ...status };
  delete rest.modelPolicy;
  return rest;
}

function omitWorkspaceDeletionRun(runs: Record<string, TerminalCommandRun>, workspaceId: string): Record<string, TerminalCommandRun> {
  return Object.fromEntries(Object.entries(runs).filter(([candidate]) => candidate !== workspaceId));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => { resolve(); }));
}

function thinkingDescription(level: string): string | undefined {
  switch (level) {
    case "off": return "No reasoning";
    case "minimal": return "Very brief reasoning (~1k tokens)";
    case "low": return "Light reasoning (~2k tokens)";
    case "medium": return "Moderate reasoning (~8k tokens)";
    case "high": return "Deep reasoning (~16k tokens)";
    case "xhigh": return "Maximum reasoning (~32k tokens)";
    default: return undefined; // unknown level from a newer pi: no description
  }
}
