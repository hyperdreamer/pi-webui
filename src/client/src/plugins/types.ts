import type { TemplateResult } from "lit";
import type { AppAction } from "../actions";
import type { DeleteWorkspaceFileResponse, FileContentResponse, FileTreeEntry, GitDiffResponse, GitStatusResponse, Machine, MoveWorkspaceFileOptions, MoveWorkspaceFileResponse, RunTerminalCommandInput, TerminalCommandRun, TerminalCommandRunFilter, TerminalCommandRunHandle, WriteWorkspaceFileOptions, WriteWorkspaceFileResponse, Workspace } from "../api";
import type { AppState } from "../appState";
import type { WorkspaceTasksActions, WorkspaceTasksWorkspaceState } from "../controllers/workspaceTasksController";
import type { SettingsSection } from "../settingsRoute";
import type { LocalContributionId, PluginId, QualifiedContributionId } from "./ids";

export type { LocalContributionId, PluginId, QualifiedContributionId } from "./ids";
export type HtmlTemplateTag = (strings: TemplateStringsArray, ...values: unknown[]) => TemplateResult;
export type SvgTemplateTag = (strings: TemplateStringsArray, ...values: unknown[]) => TemplateResult;

export interface PluginHostCapabilities {
  activityRailItems?: true;
  sessionExtensionEntries?: true;
  /** Present and true when the host provides `PluginRuntimeContext.sessionLinks`. */
  sessionLinks?: true;
}

export interface PluginContributionIdentity {
  readonly pluginId: PluginId;
  readonly sourcePluginId?: PluginId;
  readonly localId: LocalContributionId;
  readonly machineId?: string;
}

export interface WorkspaceTasksPanelBridge {
  readonly state: WorkspaceTasksWorkspaceState;
  readonly actions: WorkspaceTasksActions;
}

export interface PiWebUiPluginRegistration {
  id: PluginId;
  plugin: PiWebUiPlugin;
  machineId?: string;
  sourcePluginId?: PluginId;
  machineSpecific?: boolean;
}

export interface PiWebUiPlugin {
  apiVersion: 1;
  name: string;
  activate: (context: PluginActivationContext) => PluginActivationResult;
}

export interface PluginActivationContext {
  apiVersion: 1;
  pluginId: PluginId;
  html: HtmlTemplateTag;
  svg: SvgTemplateTag;
  capabilities?: PluginHostCapabilities;
}

export interface PluginActivationResult {
  contributions: PluginContributions;
}

export interface PluginContributions {
  actions?: PluginAction[];
  workspacePanels?: WorkspacePanelContribution[];
  activityRailItems?: ActivityRailContribution[];
  workspaceLabels?: WorkspaceLabelContribution[];
  themes?: ThemeContribution[];
  themePairs?: ThemePairContribution[];
}

export interface PluginMachine {
  id: string;
  name: string;
  kind: Machine["kind"];
}

export interface WorkspaceFiles {
  readFile(path: string): Promise<FileContentResponse>;
  writeFile(path: string, content: string | Uint8Array, options?: WriteWorkspaceFileOptions): Promise<WriteWorkspaceFileResponse>;
  deleteFile(path: string): Promise<DeleteWorkspaceFileResponse>;
  moveFile(fromPath: string, toPath: string, options?: MoveWorkspaceFileOptions): Promise<MoveWorkspaceFileResponse>;
}

export interface WorkspaceHost {
  requestRender(): void;
}

export interface WorkspaceContext {
  machine: PluginMachine;
  workspace: Workspace;
  state: AppState;
  files: WorkspaceFiles;
  host: WorkspaceHost;
}

export type WorkspaceTerminalCommandInput = Omit<RunTerminalCommandInput, "workspace">;

export interface WorkspacePanelTerminal {
  open(options?: { terminalId?: string | undefined }): void;
  runCommand(input: WorkspaceTerminalCommandInput): Promise<TerminalCommandRunHandle>;
}

export interface PiWebUiUnstableRuntimeContext {
  terminalCommandRuns: TerminalCommandRunsInternalRuntime;
  openSettings?: (section?: SettingsSection) => void;
}

export interface TerminalCommandRunsInternalRuntime {
  runCommand(input: RunTerminalCommandInput): Promise<TerminalCommandRunHandle>;
  listCommandRuns(filter?: TerminalCommandRunFilter): Promise<TerminalCommandRun[]>;
  getCommandRun(runId: string): Promise<TerminalCommandRun | undefined>;
  open(options?: { terminalId?: string | undefined }): void;
}

export interface PluginPromptEditor {
  insertText(text: string): void;
  getText(): string;
  getSelection(): { start: number; end: number; text: string } | null;
}

export interface PluginRuntimeContext {
  state: AppState;
  prompt: PluginPromptEditor;
  piWebUiUnstable?: PiWebUiUnstableRuntimeContext;
  openActionPalette: () => void;
  focusPrompt: () => void;
  addProject: () => void | Promise<void>;
  addMachine: () => void | Promise<void>;
  refreshSelectedMachine: () => void | Promise<void>;
  removeSelectedMachine: () => void | Promise<void>;
  openSelectedMachine: () => void | Promise<void>;
  configureAuth: () => void | Promise<void>;
  logoutAuth: () => void | Promise<void>;
  openThemePicker: () => void;
  selectMainView: (view: AppState["mainView"]) => void;
  selectWorkspaceTool: (tool: QualifiedContributionId) => void;
  openTerminal: (options?: { terminalId?: string | undefined }) => void;
  refreshFiles: () => void | Promise<void>;
  refreshGit: () => void | Promise<void>;
  refreshAppData: () => void | Promise<void>;
  checkForPiWebUiUpdates?: () => void | Promise<void>;
  reloadPage: () => void;
  deleteWorkspace: (workspace?: Workspace) => void | Promise<void>;
  startSession: () => void | Promise<void>;
  archiveSession: () => void | Promise<void>;
  reloadSession: () => void | Promise<void>;
  deleteCachedNewSession: () => void | Promise<void>;
  stopActiveWork: () => void | Promise<void>;
  sessionLinks?: PluginSessionLinks;
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type SessionLinkOrdinal = {
  readonly message: number;
  readonly part: number;
  readonly match: number;
};

export interface PluginSessionLinkSnapshot {
  status: "idle" | "loading" | "ready" | "error" | "incomplete";
  machineId: string;
  sessionId: string;
  sessionCwd: string;
  messageCount: number;
  branchEpoch: number;
  revision: number;
  links: readonly PluginSessionLink[];
  truncated: boolean;
  incompleteReason?: "scan-budget" | "journal-overflow" | "probe-budget" | "read-budget";
  error?: string;
}

export interface PluginSessionLink {
  id: string;
  target: string;
  label?: string;
  kind: "file" | "url";
  occurrences: number;
  firstOrdinal: SessionLinkOrdinal;
  lastOrdinal: SessionLinkOrdinal;
  sessionId: string;
  branchEpoch: number;
  pending?: true;
  liveSeq?: number;
  source: { kind: "assistant" | "tool" | "bash" | "custom" | "system"; toolName?: string };
  verification?: {
    digest: string;
    fingerprint?: string;
    ordinal: SessionLinkOrdinal;
  };
}

export interface PluginSessionProbeOptions {
  readonly maxBytes?: number;
  readonly bypassCache?: boolean;
  readonly signal?: AbortSignal;
}

export interface PluginSessionProbeResult {
  ok: boolean;
  link: PluginSessionLink;
  text: string;
  bytes: number;
  truncated: boolean;
  mediaType?: string;
  error?: {
    code: PluginSessionArtifactErrorCode;
    message: string;
    status?: number;
  };
}

export type PluginSessionArtifactErrorCode =
  | "denied"
  | "not-found"
  | "unsupported"
  | "too-large"
  | "malformed"
  | "network"
  | "cors"
  | "status"
  | "stale"
  | "session-mismatch"
  | "unavailable";

export type PluginSessionArtifactResult =
  | {
      ok: true;
      link: PluginSessionLink;
      text: string;
      size: number;
      sha256: string;
      modifiedAt?: string;
      mediaType?: string;
      fetchedAt: string;
    }
  | {
      ok: false;
      link: PluginSessionLink;
      error: {
        code: PluginSessionArtifactErrorCode;
        message: string;
        status?: number;
      };
    };

export interface PluginSessionGraphResolution {
  status: "empty" | "ready" | "error" | "incomplete";
  link?: PluginSessionLink;
  text?: string;
  artifact?: PluginSessionArtifactResult & { ok: true };
  verified?: boolean;
  title?: "latest graph" | "latest readable graph";
  newerUnreadable?: { target: string; code: PluginSessionArtifactErrorCode };
  error?: { code: PluginSessionArtifactErrorCode; message: string; status?: number };
  incompleteReason?: "probe-budget" | "read-budget";
}

export interface PluginSessionGraphAvailability {
  status: "idle" | "loading" | "empty" | "ready" | "error" | "incomplete";
  resolution?: PluginSessionGraphResolution;
  snapshotRevision?: number;
  sourceSnapshot?: { status: "ready" | "incomplete"; incompleteReason?: "scan-budget" | "journal-overflow" };
}

export interface PluginSessionLinks {
  /** Returns the same frozen object identity until a new revision is published. */
  snapshot(): PluginSessionLinkSnapshot;
  /** Runs listeners after the new snapshot is stored. */
  subscribe(listener: () => void): () => void;
  /** Resolves only after the authoritative daemon response has been merged. */
  refresh(): Promise<void>;
  /** May return a truncated successful prefix. */
  probe(
    link: PluginSessionLink,
    options?: PluginSessionProbeOptions,
  ): Promise<PluginSessionProbeResult>;
  /** A link with a different session identity or branch epoch returns stale without reading its target. */
  /** Never returns a successful truncated artifact. */
  read(
    link: PluginSessionLink,
    options?: PluginSessionProbeOptions,
  ): Promise<PluginSessionArtifactResult>;
}

export interface PluginAction {
  id: LocalContributionId;
  title: string;
  description?: string;
  shortcut?: string;
  group?: string;
  enabled?: (context: PluginRuntimeContext) => boolean;
  /** Explain why a disabled action is visible but unavailable. */
  disabledReason?: (context: PluginRuntimeContext) => string | undefined;
  /** Close the action palette after this action runs. Defaults to keeping it open. */
  closesActionPalette?: boolean;
  run: (context: PluginRuntimeContext) => void | Promise<void>;
}

export interface QualifiedPluginAction extends AppAction {
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
}

export interface WorkspacePanelContext extends WorkspaceContext {
  prompt: PluginPromptEditor;
  terminal: WorkspacePanelTerminal;
  /**
   * @deprecated Runtime-only compatibility alias for pre-v2 plugins. Use `terminal.open()` instead.
   * This is intentionally not part of the public `@hyperdreamer/pi-webui/plugin-api` declarations.
   */
  openTerminal?: (options?: { terminalId?: string | undefined }) => void;
  piWebUiUnstable?: Pick<PiWebUiUnstableRuntimeContext, "terminalCommandRuns">;
  fileTree: FileTreeEntry[];
  expandedDirs: Record<string, FileTreeEntry[]>;
  selectedFilePath: string | undefined;
  selectedFileContent: FileContentResponse | undefined;
  selectedFileTopLine?: number | undefined;
  onFileTopLineChange?: (path: string, line: number) => void;
  fileTreeStale: boolean;
  gitStatus: GitStatusResponse | undefined;
  selectedDiffPath: string | undefined;
  selectedDiff: GitDiffResponse | undefined;
  selectedStagedDiff: GitDiffResponse | undefined;
  gitStale: boolean;
  activeTerminalCount: number;
  selectedTerminalId: string | undefined;
  terminalAutoStart: boolean;
  workspaceUploadDefaultFolder: string;
  onRefreshFiles: () => void;
  onCollapseAll?: () => void;
  onExpandDir: (path: string) => void;
  onSelectFile: (path: string) => void;
  onStartWorkspaceUpload: (files: readonly File[], options: { destinationFolder: string; createDirs?: boolean; overwrite?: boolean; selectUploadedFile?: boolean }) => { batchId: string; done: Promise<void> } | undefined;
  onCancelWorkspaceUpload: (batchId: string) => void;
  onClearWorkspaceUpload: (batchId: string) => void;
  onRefreshGit: () => void;
  onRefreshMemory: () => void;
  onSelectDiff: (path: string) => void;
  onSelectTerminal: (terminalId: string | undefined, options?: { replace?: boolean | undefined }) => void;
}

export type WorkspacePanelIcon = TemplateResult;

export interface WorkspacePanelContribution {
  id: LocalContributionId;
  title: string;
  icon?: WorkspacePanelIcon;
  order?: number;
  visible?: (context: WorkspacePanelContext) => boolean;
  badge?: (context: WorkspacePanelContext) => string | number | TemplateResult | undefined;
  render: (context: WorkspacePanelContext) => TemplateResult;
}

export interface QualifiedWorkspacePanelContribution extends WorkspacePanelContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
  sourcePluginId?: PluginId;
}

export interface ActivityRailHost {
  requestRender(): void;
  close(): void;
  refreshSessionGraph?: () => Promise<void>;
}

export interface ActivityRailWorkspaceScope {
  workspace: Workspace;
  files: WorkspaceFiles;
  terminal: WorkspacePanelTerminal;
}

export interface ActivityRailContext extends PluginRuntimeContext {
  machine: PluginMachine;
  workspaceScope?: ActivityRailWorkspaceScope;
  sessionGraphResolution?: PluginSessionGraphAvailability;
  host: ActivityRailHost;
}

export interface ActivityRailContribution {
  id: LocalContributionId;
  title: string;
  icon: TemplateResult;
  order?: number;
  badgeLabel?: string;
  visible?: (context: ActivityRailContext) => boolean;
  badge?: (context: ActivityRailContext) => string | number | TemplateResult | undefined;
  render: (context: ActivityRailContext) => TemplateResult;
}

export interface QualifiedActivityRailContribution extends ActivityRailContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
  sourcePluginId?: PluginId;
}

export interface WorkspaceLabelContext extends WorkspaceContext {
  machine: PluginMachine;
  workspace: Workspace;
  state: AppState;
  files: WorkspaceFiles;
  host: WorkspaceHost;
}

export type WorkspaceLabelItem = WorkspaceLabelTextItem | WorkspaceLabelLinkItem | WorkspaceLabelRenderItem;

export interface WorkspaceLabelTextItem {
  type: "text";
  text: string;
  title?: string;
}

export interface WorkspaceLabelLinkItem {
  type: "link";
  text: string;
  href: string;
  title?: string;
  target?: "_blank" | "_self";
}

export interface WorkspaceLabelRenderItem {
  type: "render";
  render: () => TemplateResult;
}

export interface WorkspaceLabelContribution {
  id: LocalContributionId;
  order?: number;
  visible?: (context: WorkspaceLabelContext) => boolean;
  items: (context: WorkspaceLabelContext) => WorkspaceLabelItem[];
}

export type ThemeColorScheme = "dark" | "light";

export type ThemeToken =
  | "--pi-bg"
  | "--pi-surface"
  | "--pi-surface-hover"
  | "--pi-terminal-bg"
  | "--pi-terminal-text"
  | "--pi-border"
  | "--pi-border-muted"
  | "--pi-hierarchy-border"
  | "--pi-text"
  | "--pi-text-secondary"
  | "--pi-text-bright"
  | "--pi-muted"
  | "--pi-dim"
  | "--pi-accent"
  | "--pi-accent-border"
  | "--pi-selection-bg"
  | "--pi-success"
  | "--pi-success-border"
  | "--pi-success-bg"
  | "--pi-success-surface"
  | "--pi-success-ring"
  | "--pi-warning"
  | "--pi-warning-border"
  | "--pi-warning-surface"
  | "--pi-danger"
  | "--pi-purple"
  | "--pi-purple-border"
  | "--pi-purple-surface"
  | "--pi-overlay"
  | "--pi-shadow-soft"
  | "--pi-shadow"
  | "--pi-shadow-strong"
  | "--pi-bg-overlay-soft"
  | "--pi-bg-overlay"
  | "--pi-success-bg-overlay"
  | "--pi-terminal-selection";

export type ThemeTokens = Record<ThemeToken, string>;

export interface ThemeContribution {
  id: LocalContributionId;
  name: string;
  description?: string;
  order?: number;
  colorScheme: ThemeColorScheme;
  tokens: ThemeTokens;
}

export interface ThemePairContribution {
  id: LocalContributionId;
  name: string;
  description?: string;
  order?: number;
  light: LocalContributionId;
  dark: LocalContributionId;
}

export interface QualifiedThemeContribution extends ThemeContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
}

export interface QualifiedThemePairContribution extends Omit<ThemePairContribution, "id" | "light" | "dark"> {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  light: QualifiedContributionId;
  dark: QualifiedContributionId;
}

export interface QualifiedWorkspaceLabelContribution extends WorkspaceLabelContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
}
