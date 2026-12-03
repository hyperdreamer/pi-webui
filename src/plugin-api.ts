import type { TemplateResult } from "lit";
import type { FileContentResponse, MachineKind, PiWebUiStatusResponse, SessionExtensionEntry, TerminalCommandRunHandle, WriteWorkspaceFileOptions, WriteWorkspaceFileResponse, DeleteWorkspaceFileResponse, MoveWorkspaceFileOptions, MoveWorkspaceFileResponse } from "./shared/apiTypes.js";

export type {
  FileContentMediaType,
  FileContentResponse,
  FileTreeEntry,
  FileTreeResponse,
  MachineKind,
  PiWebUiComponentStatus,
  PiWebUiDockerMode,
  PiWebUiInstallationInfo,
  PiWebUiInstallationKind,
  PiWebUiReleaseStatus,
  PiWebUiServiceComponent,
  PiWebUiStatusMessage,
  PiWebUiStatusResponse,
  PiWebUiStatusSeverity,
  PiWebUiVersionResponse,
  SessionExtensionEntry,
  SessionSkillResource,
  TerminalCommandRun,
  TerminalCommandRunFilter,
  TerminalCommandRunHandle,
  TerminalCommandRunStatus,
  WriteWorkspaceFileOptions,
  WriteWorkspaceFileResponse,
  DeleteWorkspaceFileResponse,
  MoveWorkspaceFileOptions,
  MoveWorkspaceFileResponse,
} from "./shared/apiTypes.js";

export type PluginId = string;
export type LocalContributionId = string;
export type QualifiedContributionId = string;
export type HtmlTemplateTag = (strings: TemplateStringsArray, ...values: unknown[]) => TemplateResult;
export type SvgTemplateTag = (strings: TemplateStringsArray, ...values: unknown[]) => TemplateResult;

export interface PluginHostCapabilities {
  activityRailItems?: true;
  /** Host forwards the selected session's extension entries to `PluginRuntimeState`. */
  sessionExtensionEntries?: true;
  /** Present and true when the host provides `PluginRuntimeContext.sessionLinks`. */
  sessionLinks?: true;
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
  kind: MachineKind;
}

export interface PluginRuntimeState {
  selectedWorkspace?: Workspace;
  selectedSession?: unknown;
  /**
   * Extension-owned entries for the selected session, oldest first, when the host advertises
   * `capabilities.sessionExtensionEntries`.
   *
   * Pi extensions persist their own state as `custom` session entries, and Pi deliberately keeps
   * those entries out of the model context. A plugin reads them by `customType` to render state
   * owned by an extension. PI WEBUI does not interpret `data`: its shape belongs to the
   * extension that wrote it. The list is bounded by the host, and an entry whose payload could
   * not be forwarded — too large, or not representable in JSON — carries `dataOmitted` instead of
   * `data`.
   */
  sessionExtensionEntries?: readonly SessionExtensionEntry[];
  projectManagerSkillInstalled?: boolean;
  workspaceTool?: string;
  mainView?: string;
  piWebUiStatus?: PiWebUiStatusResponse;
}

export interface PluginPromptEditor {
  /** Insert text at the current cursor position. Replaces any selection.
   *  If the editor is not focused, focuses it first.
   *  No-op if the editor is not mounted. */
  insertText(text: string): void;
  /** Get the current prompt text content. Returns "" if the editor is not mounted. */
  getText(): string;
  /** Get the current selection range, or null if no selection or editor not mounted. */
  getSelection(): { start: number; end: number; text: string } | null;
}

export interface PluginRuntimeContext {
  state: PluginRuntimeState;
  prompt: PluginPromptEditor;
  openActionPalette: () => void;
  focusPrompt: () => void;
  addProject: () => void | Promise<void>;
  configureAuth: () => void | Promise<void>;
  logoutAuth: () => void | Promise<void>;
  openThemePicker: () => void;
  selectMainView: (view: string) => void;
  selectWorkspaceTool: (tool: QualifiedContributionId) => void;
  openTerminal: (options?: { terminalId?: string | undefined }) => void;
  refreshFiles: () => void | Promise<void>;
  refreshGit: () => void | Promise<void>;
  refreshAppData: () => void | Promise<void>;
  /** Force a fresh PI WEBUI release check on the selected machine. Optional for compatibility with older hosts. */
  checkForPiWebUiUpdates?: () => void | Promise<void>;
  reloadPage: () => void;
  startSession: () => void | Promise<void>;
  archiveSession: () => void | Promise<void>;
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

export interface Workspace {
  id: string;
  projectId: string;
  path: string;
  label: string;
  branch?: string;
  isMain: boolean;
  isGitRepo: boolean;
  isGitWorktree: boolean;
}

export interface WorkspaceFiles {
  /** Read a file from the workspace. Works for local and federated machines. */
  readFile(path: string): Promise<FileContentResponse>;
  /** Write content to a workspace file. Creates intermediate directories by default.
   *  Works for local and federated machines. Auto-refreshes the file explorer after success. */
  writeFile(path: string, content: string | Uint8Array, options?: WriteWorkspaceFileOptions): Promise<WriteWorkspaceFileResponse>;
  /** Delete a file from the workspace. Idempotent — returns { existed: false } if file doesn't exist.
   *  Deletes the entry itself (for symlinks, removes the symlink not the target). */
  deleteFile(path: string): Promise<DeleteWorkspaceFileResponse>;
  /** Move or rename a file within the workspace. Unix mv semantics.
   *  Default overwrite: false (safer than writeFile). Auto-refreshes the file explorer after success. */
  moveFile(fromPath: string, toPath: string, options?: MoveWorkspaceFileOptions): Promise<MoveWorkspaceFileResponse>;
}

export type WorkspacePanelFiles = WorkspaceFiles;

export interface WorkspaceHost {
  requestRender(): void;
}

export type WorkspacePanelHost = WorkspaceHost;

export interface WorkspaceContext {
  machine: PluginMachine;
  workspace: Workspace;
  state?: PluginRuntimeState;
  files: WorkspaceFiles;
  host: WorkspaceHost;
}

export interface WorkspaceTerminalCommandInput {
  title: string;
  command: string;
  metadata?: Record<string, string>;
  open?: boolean;
}

export interface WorkspacePanelTerminal {
  open(options?: { terminalId?: string | undefined }): void;
  runCommand(input: WorkspaceTerminalCommandInput): Promise<TerminalCommandRunHandle>;
}

export interface WorkspacePanelContext extends WorkspaceContext {
  prompt: PluginPromptEditor;
  terminal: WorkspacePanelTerminal;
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

export interface WorkspaceLabelContext extends WorkspaceContext {
  machine: PluginMachine;
  workspace: Workspace;
  state?: PluginRuntimeState;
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
export type ThemeTokens = Record<string, string>;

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
