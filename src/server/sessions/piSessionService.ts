import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { loadPiWebUiConfig } from "../../config.js";
import { open, readFile, writeFile } from "node:fs/promises";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createEditToolDefinition,
  defineTool,
  readStoredCredential,
  loadSkills,
  SessionManager,
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type CreateAgentSessionRuntimeFactory,
  type EditToolDetails,
  type ExtensionUIContext,
  type ModelRuntime,
  type ResourceDiagnostic,
} from "@earendil-works/pi-coding-agent";
import type {
  ClientArchiveSessionsResponse,
  ClientCommand,
  ClientCommandResult,
  ClientMessagePage,
  ClientSession,
  ClientSessionCleanupExecuteResponse,
  ClientSessionCleanupPreviewResponse,
  ClientSessionModel,
  ClientSessionStatus,
  ClientSessionSystemPrompt,
  ClientSessionExtensionEntriesResponse,
  ClientSessionTreeNavigateRequest,
  ClientSessionTreeNavigateResult,
  ClientSessionMessageForkResult,
  ClientThinkingLevel,
  SessionStreamSnapshot,
  SessionUiEvent,
} from "../types.js";
import { projectBrowserMessage } from "../browserMessageProjection.js";
import { canonicalSessionLinkTarget, extractSessionLinks, projectVisibleParts } from "../../shared/sessionLinks.js";
import { pageMessagesAtSafeBoundary } from "./messagePaging.js";
import { sessionExtensionEntriesFromBranch, sessionExtensionEntry } from "./extensionEntries.js";
import { captureDurableForkCommit } from "./sessionForkCommit.js";
import { exportSessionHistoryHtml } from "./sessionHistoryExport.js";
import type { SessionEventHub } from "../realtime/sessionEventHub.js";
import { BUILTIN_COMMANDS } from "./builtinCommands.js";
import {
  SessionCommandService,
  clientSessionFromRuntime,
} from "./sessionCommandService.js";
import {
  projectSessionTree,
  type ProjectableSessionTreeNode,
} from "./sessionTreeProjection.js";
import {
  SessionArchiveStore,
  SessionArchiveMutationError,
  type ArchivedSessionRecord,
  type ArchiveSessionInput,
  type SessionArchiveDiagnostic,
} from "./sessionArchiveStore.js";
import type { ArchiveOrphanReclaimOutcome } from "./sessionArchiveOrphan.js";
import {
  guardSessionManagerWrites,
  type MetadataWriteResult,
  type MetadataWriteSuppressionReason,
  type SessionManagerWriteLifecycle,
} from "./sessionManagerWriteGuard.js";
import { SessionMetadataStore, SessionMetadataOrderConflictError, type SessionMetadata } from "./sessionMetadataStore.js";
import {
  findArchiveCandidateByIdOrPrefix,
  planSessionArchiveTree,
  type SessionArchiveTreeCandidate,
} from "./sessionArchiveTree.js";
import type { ActiveSession } from "./sessionRuntimeStore.js";
import {
  deterministicSessionName,
  fallbackSessionName,
  generateShortSessionName,
} from "./sessionNameGenerator.js";
import { computeEditPreview, type EditPreviewResult } from "./editPreview.js";
import {
  attachmentsToInlineImages,
  saveAttachmentsToWorkspace,
} from "./attachmentService.js";
import { parsePromptAttachments } from "../../shared/promptAttachments.js";
import { isKnownThinkingLevel } from "../../shared/thinkingLevels.js";
import {
  SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH,
  SESSION_UNREAD_LIMIT,
} from "../../shared/apiTypes.js";
import type {
  ClientSessionModelPolicyStatus,
  ExactModelSelection,
  SavedPromptAttachment,
  SessionBulkArchiveResponse,
  SessionBulkDeleteArchivedResponse,
  SessionBulkFailure,
  SessionBulkMutationRef,
  SessionNotificationCatalogSnapshot,
  SessionNotificationClearReason,
  SessionNotificationDismissAllRequest,
  SessionNotificationDismissRequest,
  SessionNotificationInboxSnapshot,
  SessionSkillResource,
  SessionSkillResourcesResponse,
  SessionCreationSource,
  SessionLinkOrdinal,
  SessionLinkRecord,
  SessionLinksResponse,
  SessionLocatorResponse,
  SessionModelPolicyResponse,
  SessionModelPolicy,
  SessionModelPolicyUpdate,
  SessionStartOptions,
  StarterModelPolicyPreference,
  SessionReorderRequest,
  SessionReorderResponse,
  SessionReorderScope,
  SessionUnreadAcknowledgeRequest,
  SessionUnreadCatalogSnapshot,
  SessionWarning,
  PiWebUiSessionNamingConfig,
} from "../../shared/apiTypes.js";
import {
  assertSubmittedSessionsCurrent,
  SessionReorderDomainError,
  validateSessionReorder,
} from "./sessionReorder.js";
import type {
  SessionRouteLookup,
  SessionRouteRef,
  SessionRouteService,
} from "./sessionService.js";

import { type AuthChange } from "./authService.js";
import { SessionIdentityMismatchError } from "./sessionService.js";
import { canonicalizeStoredCwd, cwdPathsEqual } from "../workingDirectory.js";
import type { WorkspaceActivityService } from "../activity/workspaceActivityService.js";
import {
  createSpawnSessionToolDefinition,
  type SpawnSessionInvocation,
  type SpawnSessionResult,
} from "./spawnSessionTool.js";
import {
  createSubsessionToolDefinitions,
  type SpawnSubsessionInvocation,
  type SpawnSubsessionResult,
  type SubsessionCheckResult,
  type SubsessionReadQuery,
  type SubsessionReadResult,
  type SubsessionStatus,
  type SubsessionSummary,
  type SubsessionToolDeps,
} from "./spawnSubsessionTool.js";
import {
  createModelPolicyToolDefinition,
  type ModelPolicyToolDeps,
} from "./modelPolicyTool.js";
import {
  buildModelPolicyCapability,
  type ModelPolicyCapabilityResult,
} from "./modelPolicyCapability.js";
import { buildTranscriptView } from "./subsessionTranscript.js";
import {
  planForceCleanup,
  planSessionCleanup,
  summarizeForceCleanupExecution,
  summarizeSessionCleanupExecution,
  type NormalizedSessionCleanupRequest,
  type SessionCleanupPlan,
} from "./sessionCleanup.js";
import type {
  SpawnTargetDecision,
  SpawnTargetResolver,
} from "./spawnTargetResolver.js";
import {
  SessionNotificationStore,
  type SessionNotificationGeneration,
  type SessionNotificationMutation,
} from "./sessionNotificationStore.js";
import { plainTextTheme } from "./plainTextTheme.js";
import {
  SessionUnreadStore,
  type SessionUnreadMutation,
} from "./sessionUnreadStore.js";
import {
  createModelTierRegistry,
  isModelTier,
  runtimeThinkingLevels,
  TierResolutionError,
  type LadderValidation,
  type ModelTierRegistry,
  type ModelTier,
} from "./modelTierRegistry.js";
import {
  createUtilityModelExtension,
  type UtilityModelExtensionRuntimeRefs,
} from "./utilityModelExtension.js";
import {
  createUtilityModelResolver,
  runWithUtilityModelFallback,
  type UtilityModelResolver,
} from "./utilityModelResolver.js";
import {
  inspectSessionModelPolicy,
  planSessionModelPolicyInitialization,
  planSessionModelPolicyUpdate,
  readPersistedSessionModelPolicy,
  serializeSessionModelPolicy,
  SessionModelPolicyResolutionError,
  SESSION_MODEL_POLICY_CUSTOM_TYPE,
  type SessionModelPolicyInspection,
  type SessionModelPolicyPlan,
} from "./sessionModelPolicy.js";
import {
  fallbackSessionModelPolicy,
  initialPolicyUnavailableError,
} from "./sessionModelPolicyFallback.js";
import {
  inspectSessionRuntimeSelection,
  planSessionRuntimeRestore,
  type SessionRuntimeBlockCause,
  type SessionRuntimeSelectionInspection,
} from "./sessionRuntimeRestore.js";
import {
  inspectSessionCreationRootEligibility,
  inspectSessionCreationSource,
  serializeSessionCreationSource,
  SESSION_CREATION_SOURCE_CUSTOM_TYPE,
  type SessionCreationRootEligibility,
} from "./sessionCreationSource.js";
import {
  RememberCurrentModelPolicyCommand,
  type ConfirmedPolicySnapshot,
} from "./rememberCurrentModelPolicy.js";
import { StarterModelPolicyPreferenceStore } from "./starterModelPolicyPreferenceStore.js";
import {
  captureModelPolicySettings,
  modelPolicySettingsPersistence,
  restoreModelPolicySettings,
  settleModelPolicySettings,
  type ModelPolicySettingsSnapshot,
} from "./modelPolicySettingsPersistence.js";
import { wrapModelStream } from "../rateLimits/modelRateLimitAdapters.js";
import { withModelHttpErrorStatusRuntime } from "./modelHttpErrorStream.js";
import type { ModelRateLimitOwner } from "../rateLimits/modelRateLimitOwner.js";

/**
 * Minimal structured-logging seam, shaped like Fastify's logger so sessiond can
 * pass `app.log` directly. Defaults to a no-op so the service stays usable
 * without booting a server (e.g. in tests).
 */
export interface PiSessionLogger {
  info(details: Record<string, unknown>, message: string): void;
  warn?(details: Record<string, unknown>, message: string): void;
}

const noopLogger: PiSessionLogger = {
  info() {
    /* no-op */
  },
};
const DEFAULT_UNREAD_PUBLICATION_RETRY_MS = 1_000;
const MAX_UNREAD_PUBLICATION_RETRY_MS = 30_000;
const MAX_PENDING_UNREAD_MUTATIONS = SESSION_UNREAD_LIMIT + 1;
const ESTIMATED_CHARS_PER_TOKEN = 4;
const MIN_GENERATION_RATE_ELAPSED_MS = 500;
const SESSION_LINK_ROW_LIMIT = 400;
const SESSION_LINK_PART_LIMIT = 1_000;
const SESSION_LINK_MATCH_LIMIT = 1_000;
const SESSION_LINK_MESSAGE_BYTE_LIMIT = 256 * 1024;
const SESSION_LINK_TOTAL_BYTE_LIMIT = 64 * 1024 * 1024;
const SESSION_LINK_SCAN_WALL_BUDGET_MS = 60_000;
const SESSION_LINK_SCAN_YIELD_WORK = 32;

function noop(): void {
  // Intentionally empty default unsubscribe callback.
}

function normalizeError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class SessionInitializationCleanupAggregateError extends AggregateError {
  readonly initializationError: Error;
  readonly cleanupFailures: readonly Error[];
  readonly completeInitialization: boolean;

  constructor(
    initializationError: Error,
    cleanupFailures: readonly Error[],
    completeInitialization: boolean
  ) {
    super(
      [initializationError, ...cleanupFailures],
      completeInitialization
        ? `Complete session initialization failed and rollback was incomplete: ${initializationError.message}`
        : `Session initialization failed and cleanup was incomplete: ${initializationError.message}`
    );
    this.initializationError = initializationError;
    this.cleanupFailures = [...cleanupFailures];
    this.completeInitialization = completeInitialization;
  }
}

function sessionInitializationCleanupFailure(
  error: unknown,
  cleanupFailures: readonly Error[],
  completeInitialization = false
): Error {
  if (error instanceof SessionInitializationCleanupAggregateError) {
    if (cleanupFailures.length === 0) return error;
    return new SessionInitializationCleanupAggregateError(
      error.initializationError,
      [...error.cleanupFailures, ...cleanupFailures],
      error.completeInitialization || completeInitialization
    );
  }
  const initializationError = normalizeError(error);
  if (cleanupFailures.length === 0) return initializationError;
  return new SessionInitializationCleanupAggregateError(
    initializationError,
    cleanupFailures,
    completeInitialization
  );
}

function completeInitializationFailure(
  error: unknown,
  rollbackFailures: readonly Error[]
): Error {
  return sessionInitializationCleanupFailure(error, rollbackFailures, true);
}

function spawnTargetError(
  decision: Extract<SpawnTargetDecision, { allowed: false }>
): Error {
  if (decision.reason === "not-registered")
    return new Error("Spawning session is not in a registered project");
  return new Error(
    `cwd must be a workspace of this project. Allowed: ${decision.allowedCwds.join(
      ", "
    )}`
  );
}

function authLossWarningKey(
  sessionId: string,
  provider: string,
  modelId: string
): string {
  return `${sessionId}:${provider}/${modelId}`;
}

function sessionIdFromLookup(ref: PiSessionLookup): string {
  return typeof ref === "string" ? ref : ref.id;
}

function isPiSessionRef(ref: PiSessionLookup): ref is PiSessionRef {
  return typeof ref !== "string";
}

function lookupMatchesActiveSession(
  ref: PiSessionLookup,
  active: ActiveSession<PiSessionRuntime>
): boolean {
  return !isPiSessionRef(ref) || cwdPathsEqual(active.runtime.cwd, ref.cwd);
}

type QueuedPromptKind = "steer" | "followUp";

interface QueuedPrompt {
  kind: QueuedPromptKind;
  text: string;
  images?: ImageContent[];
  echoUserMessage?: boolean;
}

interface DeferredSubsessionNotification {
  parentId: string;
  childId: string;
  text: string;
}

/** In-memory timing for a currently active assistant response's live output metric. */
interface GenerationMetrics {
  startedAt: number;
  outputTokens: number;
  /** True when Pi Web-style streamed-content estimation supplied the count. */
  estimated: boolean;
}

interface TreeExclusiveOperationTarget {
  sessionId: string;
  session?: PiAgentSession;
  runtime?: PiSessionRuntime;
}

type PiTreeNavigationOptions =
  | { summarize: false }
  | { summarize: true; customInstructions?: string };

function sessionTreeNavigationOptions(
  request: ClientSessionTreeNavigateRequest
): PiTreeNavigationOptions {
  switch (request.summary.mode) {
    case "none":
      return { summarize: false };
    case "default":
      return { summarize: true };
    case "custom": {
      const customInstructions = request.summary.instructions.trim();
      if (customInstructions === "")
        throw new Error("Custom branch-summary instructions are required");
      if (
        customInstructions.length > SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH
      ) {
        throw new Error(
          `Custom branch-summary instructions must be at most ${String(
            SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH
          )} characters`
        );
      }
      return { summarize: true, customInstructions };
    }
  }
}

function decrementWeakCount<Key extends object>(
  counts: WeakMap<Key, number>,
  key: Key
): void {
  const remaining = (counts.get(key) ?? 1) - 1;
  if (remaining <= 0) counts.delete(key);
  else counts.set(key, remaining);
}

function decrementMapCount<Key>(counts: Map<Key, number>, key: Key): void {
  const remaining = (counts.get(key) ?? 1) - 1;
  if (remaining <= 0) counts.delete(key);
  else counts.set(key, remaining);
}

interface TrackedSubsessionLink {
  parentSessionId: string;
  childSessionId: string;
  childSessionFile?: string;
  parentSessionFile?: string;
  cwd?: string;
}

interface PersistedParentSubsessionLink {
  spawnedBySessionId: string;
  spawnedSessionId: string;
  spawnedSessionFile?: string;
  cwd?: string;
}

interface PersistedChildSubsessionLink {
  spawnedBySessionId: string;
  spawnedSessionId: string;
}

type SessionCreationProvenance = "tracked-subsession";

interface StartSessionOptions {
  parentSession?: string;
  initialModel?: AgentModel;
  initialThinkingLevel?: ClientThinkingLevel;
}

type SessionModelPolicyInitializer =
  | { kind: "runtime-default" }
  | { kind: "legacy-update"; update: SessionModelPolicyUpdate }
  | { kind: "complete-policy"; policy: SessionModelPolicy };

interface InternalStartSessionOptions extends StartSessionOptions {
  creationProvenance?: SessionCreationProvenance;
  creationSource?: SessionCreationSource;
  /**
   * Browser-root policy initializer. The tag keeps a complete Exact policy
   * distinct from a legacy Exact update. Tool-created sessions omit it.
   */
  initializeModelPolicy?: SessionModelPolicyInitializer;
}

interface CompleteModelPolicyInitialization {
  previousSelection: ExactModelSelection;
  previousSettings: ModelPolicySettingsSnapshot;
}

function requirePromptText(value: unknown): string {
  if (typeof value !== "string") throw new Error("Prompt text is required");
  return value;
}

function leadingTierEcho(prompt: string): ModelTier | undefined {
  const match =
    /^(?:\uFEFF)?Model tier: ([^\s\r\n]+)(?:[ \t]*(?:\r?\n|$))/u.exec(prompt);
  if (match === null) return undefined;
  const value = match[1];
  if (value === undefined || !isModelTier(value))
    throw new Error(`Unknown leading model tier label: ${value ?? ""}`);
  return value;
}

function parsePromptStreamingBehavior(
  value: unknown
): QueuedPromptKind | undefined {
  if (value === undefined) return undefined;
  if (value === "steer" || value === "followUp") return value;
  throw new Error('Prompt streamingBehavior must be "steer" or "followUp"');
}

type SessionArchiveRepository = Pick<
  SessionArchiveStore,
  "list" | "get" | "archive" | "restore" | "isArchived"
> & {
  archiveMany?: (
    sessions: readonly ArchiveSessionInput[]
  ) => Promise<ArchivedSessionRecord[]>;
  deleteArchived?: (sessionId: string) => Promise<void>;
  deleteArchivedMany?: (sessionIds: readonly string[]) => Promise<string[]>;
  reclaimOrphan?: (
    sessionId: string
  ) => Promise<ArchiveOrphanReclaimOutcome>;
};

export type PiSessionRef = SessionRouteRef;
type PiSessionLookup = SessionRouteLookup;

export interface PiSessionListEntry {
  id: string;
  path: string;
  cwd: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
  allMessagesText: string;
  name?: string;
  parentSessionPath?: string;
  creationSource?: SessionCreationSource;
}

interface WorkspaceArchiveCandidate extends SessionArchiveTreeCandidate {
  cwd: string;
  listEntry?: PiSessionListEntry;
  activeSession?: PiAgentSession;
}

interface BulkSessionLookupContext {
  sessionsByCwd: Map<string, PiSessionListEntry[]>;
  allSessions?: readonly PiSessionListEntry[];
}

interface BulkArchivePlanItem {
  input: ArchiveSessionInput;
}

interface BulkDeletePlanItem {
  record: ArchivedSessionRecord;
}

type AgentModel = NonNullable<SpawnSessionInvocation["model"]>;

export interface PiSessionManager {
  getCwd(): string;
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getBranch(): unknown[];
  getEntries?(): readonly unknown[];
  getTree?(): readonly ProjectableSessionTreeNode[];
  getLeafId(): string | null;
  getHeader?(): {
    id?: string;
    parentSession?: string;
  } | null | undefined;
  setSessionFile?(sessionFile: string): void;
  appendCustomEntry?(customType: string, data?: unknown): string;
}

export interface PiSessionManagerGateway {
  list(cwd: string): Promise<PiSessionListEntry[]>;
  create(cwd: string, options?: { parentSession?: string }): PiSessionManager;
  /**
   * Legacy id-only lookup surface for older clients. This intentionally searches
   * only Pi's default session store, because custom session directories require
   * a cwd-scoped lookup.
   */
  listAll?(): Promise<PiSessionListEntry[]>;
  open(path: string): PiSessionManager;
  /** Open a transcript from raw bytes without SDK migration or persistence side effects. */
  openReadOnly?(path: string, cwd?: string): PiSessionManager;
  /** Materialize a new manager's header and initial entries before any assistant turn. */
  commitInitialEntries?(manager: PiSessionManager): Promise<void>;
  /** Remove a file owned by `commitInitialEntries` when unpublished creation aborts. */
  discardInitialEntries?(manager: PiSessionManager): Promise<void>;
}

interface PiExtensionError {
  extensionPath: string;
  event: string;
  error: string;
  stack?: string;
}

interface PiExtensionBindings {
  uiContext?: ExtensionUIContext;
  mode?: "rpc";
  onError?: (error: PiExtensionError) => void;
}

export interface PiAgentSession {
  modelRuntime: ModelRuntime;
  /**
   * Narrow read/write of the SDK `SettingsManager`, exposing only the warning
   * suppression flags consumed here (e.g. `anthropicExtraUsage`). Used to gate
   * the Anthropic subscription-auth billing warning the same way the TUI does,
   * and to durably suppress it when the user dismisses the warning.
   */
  settingsManager: {
    getWarnings(): { anthropicExtraUsage?: boolean };
    setWarnings(warnings: { anthropicExtraUsage?: boolean }): void;
  };
  sessionManager: PiSessionManager;
  scopedModels: readonly {
    model: AgentModel;
    thinkingLevel?: ClientThinkingLevel;
  }[];
  sessionId: string;
  sessionFile: string | undefined;
  sessionName: string | undefined;
  messages: readonly unknown[];
  /**
   * Narrow read of the SDK `AgentState`. `state.streamingMessage` is the
   * current streamed assistant message (an `AssistantMessage`) while a turn is
   * mid-stream, and `undefined` otherwise. `state.systemPrompt` is the
   * resolved prompt when the runtime has loaded one; its absence remains
   * distinct from an intentionally empty prompt. These values are exposed by
   * the stream-snapshot and system-prompt read-only routes respectively.
   */
  readonly state: {
    readonly streamingMessage?: unknown;
    readonly systemPrompt?: string;
  };
  model: AgentModel | undefined;
  thinkingLevel: ClientThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  isBashRunning: boolean;
  pendingMessageCount: number;
  extensionRunner: {
    getRegisteredCommands(): readonly {
      invocationName: string;
      description?: string;
    }[];
    getUIContext(): ExtensionUIContext;
    setUIContext(uiContext?: ExtensionUIContext, mode?: "rpc"): void;
  };
  promptTemplates: readonly { name: string; description?: string }[];
  resourceLoader: {
    getSkills(): {
      skills: readonly {
        name: string;
        description?: string;
        filePath?: string;
        sourceInfo?: { source?: string; scope?: string };
      }[];
    };
  };
  subscribe(listener: (event: unknown) => void): () => void;
  bindExtensions(bindings: PiExtensionBindings): Promise<void>;
  compact(
    instructions?: string
  ): Promise<{ summary: string; tokensBefore: number }>;
  getUserMessagesForForking(): readonly { entryId: string; text: string }[];
  getSessionStats(): {
    sessionId: string;
    totalMessages: number;
    userMessages: number;
    assistantMessages: number;
    toolCalls: number;
    tokens: ClientSessionStatus["tokens"];
    cost: number;
  };
  reload(options?: {
    beforeSessionStart?: () => void | Promise<void>;
  }): Promise<void>;
  getContextUsage(): ClientSessionStatus["contextUsage"] | undefined;
  prompt(
    text: string,
    options?: {
      streamingBehavior?: "steer" | "followUp";
      images?: ImageContent[];
    }
  ): Promise<void>;
  sendCustomMessage(
    message: {
      customType: string;
      content: string;
      display: boolean;
      details?: unknown;
    },
    options?: {
      triggerTurn?: boolean;
      deliverAs?: "steer" | "followUp" | "nextTurn";
    }
  ): Promise<void>;
  executeBash(
    command: string,
    onChunk?: (chunk: string) => void,
    options?: { excludeFromContext?: boolean }
  ): Promise<{
    output: string;
    exitCode: number | undefined;
    cancelled: boolean;
    truncated: boolean;
    fullOutputPath?: string;
  }>;
  navigateTree?(
    targetId: string,
    options?: { summarize?: boolean; customInstructions?: string }
  ): Promise<{
    editorText?: string;
    cancelled: boolean;
    aborted?: boolean;
    summaryEntry?: unknown;
  }>;
  abortCompaction(): void;
  abortBranchSummary?(): void;
  abort(): Promise<void>;
  clearQueue(): { steering: string[]; followUp: string[] };
  getSteeringMessages(): readonly string[];
  getFollowUpMessages(): readonly string[];
  setModel(model: AgentModel): Promise<void>;
  cycleModel(
    direction?: "forward" | "backward"
  ): Promise<{ model: AgentModel } | undefined>;
  getAvailableThinkingLevels(): ClientThinkingLevel[];
  setThinkingLevel(level: ClientThinkingLevel): void;
  cycleThinkingLevel(): ClientThinkingLevel | undefined;
  setSessionName(name: string): void;
  /**
   * Narrow re-expression of `AgentSession.agent` (an `@earendil-works/pi-agent-core`
   * `Agent`), exposing only `streamFunction` — the resolved-auth/headers/retry "call this
   * model" function pi's own compaction/branch-summarization code uses internally.
   * Lets callers (e.g. session title generation) issue one-off model calls without
   * depending on pi-ai's deprecated `/compat` provider registry or leaking the full
   * `Agent`/`AgentSession` surface.
   */
  agent: { streamFunction: StreamFn };
}

export interface PiSessionRuntime {
  readonly cwd: string;
  readonly session: PiAgentSession;
  /**
   * Live, runtime-scoped diagnostics/services used to compute session warnings.
   *
   * These mirror the SDK runtime and are recomputed whenever the runtime is
   * (re)built. `undefined` on lightweight/test runtimes that do not carry SDK
   * services; callers must treat missing sources as "no warnings".
   */
  readonly diagnostics?: readonly AgentSessionRuntimeDiagnostic[];
  readonly services?: AgentSessionServices;
  setRebindSession(
    rebindSession?: (session: PiAgentSession) => Promise<void>
  ): void;
  setBeforeSessionInvalidate?(beforeSessionInvalidate?: () => void): void;
  fork(
    entryId: string,
    options?: { position?: "before" | "at" }
  ): Promise<{ cancelled: boolean; selectedText?: string }>;
  dispose(): Promise<void>;
}

interface PendingSessionOpen {
  sessionId: string;
  promise: Promise<ActiveSession<PiSessionRuntime>>;
}

interface SessionOpenAdmission {
  readonly admittedBeforeDisposal: true;
}

interface CreateSessionRuntimeOptions
  extends Pick<
    InternalStartSessionOptions,
    | "initialModel"
    | "initialThinkingLevel"
    | "creationProvenance"
    | "creationSource"
    | "initializeModelPolicy"
  > {
  notificationGeneration?: SessionNotificationGeneration;
  notifications?: "enabled" | "disabled";
}

type NotificationClosePolicy =
  | { kind: "clear"; reason: SessionNotificationClearReason }
  | { kind: "defer" };

const CLEAR_RUNTIME_NOTIFICATIONS: NotificationClosePolicy = {
  kind: "clear",
  reason: "runtime-close",
};
const DEFER_RUNTIME_NOTIFICATIONS: NotificationClosePolicy = { kind: "defer" };

function resourceDiagnosticToWarning(
  diagnostic: ResourceDiagnostic,
  source: string
): SessionWarning {
  return {
    severity: diagnostic.type === "error" ? "error" : "warning",
    message: diagnostic.message,
    source,
    ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }),
  };
}

function runtimeDiagnosticToWarning(
  diagnostic: AgentSessionRuntimeDiagnostic
): SessionWarning {
  return {
    severity: diagnostic.type,
    message: diagnostic.message,
    source: "runtime",
  };
}

/**
 * Minimal structural view of a runtime's warning sources: the runtime setup
 * diagnostics plus the resource loader's per-collection diagnostics and
 * extension load errors. Narrowed to just what {@link collectRuntimeWarnings}
 * reads so the real SDK runtime and lightweight test doubles both satisfy it.
 */
export interface RuntimeWarningSources {
  readonly diagnostics?: readonly AgentSessionRuntimeDiagnostic[];
  readonly services?: {
    resourceLoader: {
      getSkills(): { diagnostics: readonly ResourceDiagnostic[] };
      getPrompts(): { diagnostics: readonly ResourceDiagnostic[] };
      getThemes(): { diagnostics: readonly ResourceDiagnostic[] };
      getExtensions(): { errors: readonly { path: string; error: string }[] };
    };
  };
}

/**
 * Compute the live warnings for a runtime by re-reading its current resource
 * loader diagnostics, extension load errors, and runtime setup diagnostics.
 *
 * This mimics the TUI recomputing warnings on every (re)bind: it reads the
 * runtime's current state rather than a cached snapshot, so a rebuilt runtime
 * yields fresh warnings. Runtimes without SDK services (e.g. test fakes)
 * contribute no warnings.
 */
export function collectRuntimeWarnings(
  runtime: RuntimeWarningSources
): SessionWarning[] {
  const warnings: SessionWarning[] = [];
  for (const diagnostic of runtime.diagnostics ?? [])
    warnings.push(runtimeDiagnosticToWarning(diagnostic));
  const resourceLoader = runtime.services?.resourceLoader;
  if (resourceLoader !== undefined) {
    for (const diagnostic of resourceLoader.getSkills().diagnostics)
      warnings.push(resourceDiagnosticToWarning(diagnostic, "skill"));
    for (const diagnostic of resourceLoader.getPrompts().diagnostics)
      warnings.push(resourceDiagnosticToWarning(diagnostic, "prompt"));
    for (const diagnostic of resourceLoader.getThemes().diagnostics)
      warnings.push(resourceDiagnosticToWarning(diagnostic, "theme"));
    for (const error of resourceLoader.getExtensions().errors) {
      warnings.push({
        severity: "error",
        message: `${error.path}: ${error.error}`,
        source: "extension",
        path: error.path,
      });
    }
  }
  return warnings;
}

/**
 * Verbatim TUI wording for the Anthropic subscription-auth billing notice. Kept
 * character-for-character in sync with `ANTHROPIC_SUBSCRIPTION_AUTH_WARNING` in
 * the SDK's interactive mode so the browser shows the same message the TUI does.
 */
const ANTHROPIC_SUBSCRIPTION_AUTH_WARNING =
  "Anthropic subscription auth is active. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage.";

/** Mirror of the SDK TUI `isAnthropicSubscriptionAuthKey` (subscription API keys start with `sk-ant-oat`). */
function isAnthropicSubscriptionAuthKey(apiKey: string | undefined): boolean {
  return typeof apiKey === "string" && apiKey.startsWith("sk-ant-oat");
}

/**
 * Dismiss id for the Anthropic subscription-auth billing notice. This is `pi`'s
 * own `WarningSettings` key verbatim (`anthropicExtraUsage`): we carry the
 * coupling `pi` already defines rather than inventing a parallel vocabulary, and
 * {@link dismissSessionWarning} maps it back to `setWarnings`.
 */
const ANTHROPIC_EXTRA_USAGE_DISMISS_ID = "anthropicExtraUsage";

/**
 * Port of the TUI `maybeWarnAboutAnthropicSubscriptionAuth` gate/trigger, computed
 * live from the session's current model, stored Anthropic credential, and warning
 * settings. Returns the billing warning when the active provider is `anthropic`
 * and auth is a subscription credential (stored `oauth`, or an `sk-ant-oat` API
 * key), unless suppressed via `getWarnings().anthropicExtraUsage === false`.
 *
 * The stored credential is read synchronously (matching the TUI's `oauth` branch
 * and the documented `sk-ant-oat` key trigger) so warnings stay part of the
 * synchronous live status computation.
 */
export function anthropicSubscriptionWarning(
  session: Pick<PiAgentSession, "model" | "settingsManager">,
  authPath?: string
): SessionWarning | undefined {
  if (session.settingsManager.getWarnings().anthropicExtraUsage === false)
    return undefined;
  if (session.model?.provider !== "anthropic") return undefined;
  const credential = readStoredCredential("anthropic", authPath);
  if (credential === undefined) return undefined;
  const isSubscriptionAuth =
    credential.type === "oauth"
      ? true
      : isAnthropicSubscriptionAuthKey(credential.key);
  if (!isSubscriptionAuth) return undefined;
  return {
    severity: "warning",
    message: ANTHROPIC_SUBSCRIPTION_AUTH_WARNING,
    source: "anthropic",
    dismiss: { id: ANTHROPIC_EXTRA_USAGE_DISMISS_ID },
  };
}

/**
 * Durably suppress a dismissable session warning by mapping its opaque dismiss
 * id back to the concrete `pi` suppression it represents. Only known ids are
 * honored; unknown ids throw so a stale/forged client cannot silently no-op.
 *
 * This is the single place provider-specific suppression lives: the wire type,
 * parser, and UI stay agnostic. Adding a future dismissable warning is a
 * server-only change here plus a `dismiss` id on its producer.
 */
export function dismissSessionWarning(
  session: Pick<PiAgentSession, "settingsManager">,
  dismissId: string
): void {
  if (dismissId !== ANTHROPIC_EXTRA_USAGE_DISMISS_ID) {
    throw new Error(`Unknown session warning dismiss id: ${dismissId}`);
  }
  session.settingsManager.setWarnings({
    ...session.settingsManager.getWarnings(),
    anthropicExtraUsage: false,
  });
}

interface CreateAgentRuntimeOptions {
  cwd: string;
  agentDir: string;
  sessionManager: PiSessionManager;
  delegationToolsEnabled: boolean;
  initialModel?: AgentModel;
  initialThinkingLevel?: ClientThinkingLevel;
  sessionWriteLifecycle: SessionManagerWriteLifecycle;
}

type PiWebUiRuntimeFactoryOptions =
  Parameters<CreateAgentSessionRuntimeFactory>[0] & {
    delegationToolsEnabled?: boolean;
    initialModel?: AgentModel;
    initialThinkingLevel?: ClientThinkingLevel;
  };

export interface SessionRuntimeRestore {
  prepare(input: {
    sessionId: string;
    sessionManager: PiSessionManager;
    modelRuntime: ModelRuntime;
    explicitModel?: AgentModel;
    explicitThinkingLevel?: ClientThinkingLevel;
  }): Promise<{ model?: AgentModel; thinkingLevel?: ClientThinkingLevel }>;
}

type PiWebUiCreateAgentSessionRuntimeFactory = (
  options: PiWebUiRuntimeFactoryOptions
) => ReturnType<CreateAgentSessionRuntimeFactory>;

type CreateAgentRuntime = (
  createRuntime: PiWebUiCreateAgentSessionRuntimeFactory,
  options: CreateAgentRuntimeOptions
) => Promise<PiSessionRuntime>;

function defaultCreateAgentRuntime(
  createRuntime: PiWebUiCreateAgentSessionRuntimeFactory,
  options: CreateAgentRuntimeOptions
): Promise<PiSessionRuntime> {
  if (!(options.sessionManager instanceof SessionManager))
    throw new Error("Default runtime creation requires an SDK SessionManager");
  const runtimeFactory = createRuntimeWithOneShotSessionOptions(
    createRuntime,
    options.initialModel,
    options.initialThinkingLevel,
    options.delegationToolsEnabled,
    options.sessionWriteLifecycle
  );
  return createAgentSessionRuntime(runtimeFactory, {
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager: options.sessionManager,
  });
}

function createRuntimeWithOneShotSessionOptions(
  createRuntime: PiWebUiCreateAgentSessionRuntimeFactory,
  initialModel: AgentModel | undefined,
  initialThinkingLevel: ClientThinkingLevel | undefined,
  delegationToolsEnabled: boolean,
  sessionWriteLifecycle: SessionManagerWriteLifecycle
): CreateAgentSessionRuntimeFactory {
  // These inputs belong only to the session being opened. A later runtime
  // replacement resolves its own model and delegation capability.
  let pendingInitialModel = initialModel;
  let pendingInitialThinkingLevel = initialThinkingLevel;
  let pendingDelegationToolsEnabled: boolean | undefined =
    delegationToolsEnabled;
  return async (options) => {
    const model = pendingInitialModel;
    const thinkingLevel = pendingInitialThinkingLevel;
    const toolsEnabled = pendingDelegationToolsEnabled;
    pendingInitialModel = undefined;
    pendingInitialThinkingLevel = undefined;
    pendingDelegationToolsEnabled = undefined;
    sessionWriteLifecycle.decorate(options.sessionManager);
    const result = await createRuntime({
      ...options,
      ...(model === undefined ? {} : { initialModel: model }),
      ...(thinkingLevel === undefined
        ? {}
        : { initialThinkingLevel: thinkingLevel }),
      ...(toolsEnabled === undefined
        ? {}
        : { delegationToolsEnabled: toolsEnabled }),
    });
    sessionWriteLifecycle.register(result.session);
    return result;
  };
}

type SpawnSessionFn = (
  input: SpawnSessionInvocation
) => Promise<SpawnSessionResult>;

export function createPiWebUiCustomToolDefinitions(
  cwd: string,
  delegationEnabled: boolean,
  spawn?: SpawnSessionFn,
  subsessions?: SubsessionToolDeps,
  modelPolicy?: ModelPolicyToolDeps
) {
  return [
    createPiWebUiEditToolDefinition(cwd),
    ...(delegationEnabled && spawn !== undefined
      ? [createSpawnSessionToolDefinition(cwd, { spawn })]
      : []),
    ...(delegationEnabled && subsessions !== undefined
      ? createSubsessionToolDefinitions(cwd, subsessions)
      : []),
    // Paired with the subsession tools: the policy view exists so a dispatching
    // agent can verify tier dispatch before using it, so it is pointless without
    // the dispatch capability and misleading if advertised separately.
    ...(delegationEnabled &&
    subsessions !== undefined &&
    modelPolicy !== undefined
      ? [createModelPolicyToolDefinition(modelPolicy)]
      : []),
  ];
}

interface PiWebUiAgentSessionSdk {
  createServices: typeof createAgentSessionServices;
  createFromServices: typeof createAgentSessionFromServices;
}

export function createDefaultRuntimeFactory(
  modelRuntime: ModelRuntime,
  sessionManagers: Pick<PiSessionManagerGateway, "open">,
  utilityModelResolver: UtilityModelResolver<AgentModel>,
  logger: PiSessionLogger,
  spawn?: SpawnSessionFn,
  subsessions?: SubsessionToolDeps,
  modelPolicy?: ModelPolicyToolDeps,
  modelRateLimitOwner?: ModelRateLimitOwner,
  restore?: SessionRuntimeRestore,
  sdk: PiWebUiAgentSessionSdk = {
    createServices: createAgentSessionServices,
    createFromServices: createAgentSessionFromServices,
  }
): PiWebUiCreateAgentSessionRuntimeFactory {
  return async ({
    cwd,
    agentDir,
    sessionManager,
    sessionStartEvent,
    initialModel,
    initialThinkingLevel,
    delegationToolsEnabled,
  }) => {
    const statusModelRuntime = withModelHttpErrorStatusRuntime(modelRuntime);
    const runtimeRefs: UtilityModelExtensionRuntimeRefs = {};
    const services = await sdk.createServices({
      cwd,
      agentDir,
      modelRuntime: statusModelRuntime,
      resourceLoaderOptions: {
        extensionFactories: [
          createUtilityModelExtension({
            // Pi's ExtensionContext exposes Model<any>; production candidates still come from ModelRuntime's Model<Api> snapshot.
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            resolver: utilityModelResolver,
            modelRuntime: statusModelRuntime,
            refs: runtimeRefs,
            logger,
          }),
        ],
      },
    });
    runtimeRefs.settingsManager = services.settingsManager;
    const resolvedDelegationToolsEnabled =
      delegationToolsEnabled ??
      (await sessionAllowsDelegationTools(sessionManager, sessionManagers));
    const customTools = createPiWebUiCustomToolDefinitions(
      cwd,
      resolvedDelegationToolsEnabled,
      spawn,
      subsessions,
      modelPolicy
    );
    const derived =
      restore === undefined
        ? undefined
        : await restore.prepare({
            sessionId: sessionManager.getSessionId(),
            sessionManager,
            modelRuntime,
            ...(initialModel === undefined ? {} : { explicitModel: initialModel }),
            ...(initialThinkingLevel === undefined
              ? {}
              : { explicitThinkingLevel: initialThinkingLevel }),
          });
    const model = initialModel ?? derived?.model;
    const thinkingLevel = initialThinkingLevel ?? derived?.thinkingLevel;
    const result = await sdk.createFromServices({
      services,
      sessionManager,
      customTools,
      ...(sessionStartEvent === undefined ? {} : { sessionStartEvent }),
      ...(model === undefined ? {} : { model }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    });
    const delegateStreamFunction = result.session.agent.streamFunction;
    const limitedStreamFunction = modelRateLimitOwner === undefined
      ? delegateStreamFunction
      : wrapModelStream(modelRateLimitOwner, delegateStreamFunction);
    result.session.agent.streamFunction = limitedStreamFunction;
    runtimeRefs.streamFunction = limitedStreamFunction;
    return { ...result, services, diagnostics: services.diagnostics };
  };
}

type PiWebUiEditToolDetails =
  | EditToolDetails
  | { preview: EditPreviewResult }
  | undefined;

function createPiWebUiEditToolDefinition(cwd: string) {
  const editTool = createEditToolDefinition(cwd);
  return defineTool<typeof editTool.parameters, PiWebUiEditToolDetails>({
    name: editTool.name,
    label: editTool.label,
    description: editTool.description,
    ...(editTool.promptSnippet === undefined
      ? {}
      : { promptSnippet: editTool.promptSnippet }),
    ...(editTool.promptGuidelines === undefined
      ? {}
      : { promptGuidelines: editTool.promptGuidelines }),
    parameters: editTool.parameters,
    ...(editTool.renderShell === undefined
      ? {}
      : { renderShell: editTool.renderShell }),
    ...(editTool.prepareArguments === undefined
      ? {}
      : { prepareArguments: editTool.prepareArguments }),
    ...(editTool.executionMode === undefined
      ? {}
      : { executionMode: editTool.executionMode }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const preview = await computeEditPreview(params.path, params.edits, cwd);
      if (signal?.aborted !== true) {
        onUpdate?.({
          content: [{ type: "text", text: "Edit preview computed." }],
          details: { preview },
        });
      }
      return editTool.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  });
}

export interface PiSessionServiceDependencies {
  agentDir: string;
  sessionManager: PiSessionManagerGateway;
  archiveStore?: SessionArchiveRepository;
  createRuntime?: PiWebUiCreateAgentSessionRuntimeFactory;
  createAgentRuntime?: CreateAgentRuntime;
  modelRuntime: ModelRuntime;
  /** Injectable typed tier resolver; production resolves the global config at dispatch time. */
  modelTierRegistry?: ModelTierRegistry<AgentModel>;
  /** Injectable utility resolver; production resolves global config for each operation. */
  utilityModelResolver?: UtilityModelResolver<AgentModel>;
  /**
   * Injectable automatic-title settings reader; production reads the global
   * config for each new session so a saved change applies without a restart.
   */
  sessionNaming?: () => PiWebUiSessionNamingConfig | undefined;
  /** Daemon-owned limiter applied to every session stream call. */
  modelRateLimitOwner?: ModelRateLimitOwner;
  heartbeatIntervalMs?: number;
  workspaceActivity?: Pick<
    WorkspaceActivityService,
    | "applySessionStatus"
    | "applySessionActivity"
    | "removeSession"
    | "reconcileSessionActivity"
  >;
  /**
   * When provided, `spawn_session` is available to sessions whose creation
   * provenance permits delegation, scoped to the project's workspaces.
   * Omit to keep the capability disabled.
   */
  spawnTargets?: SpawnTargetResolver;
  /**
   * When true (and `spawnTargets` is provided), the tracked-subsession tools
   * and the paired `get_model_policy` tool are available to sessions whose
   * creation provenance permits delegation. Omit to keep the capability
   * disabled.
   */
  subsessionsEnabled?: boolean;
  /** Structured logger for notable runtime events (e.g. spawns). */
  logger?: PiSessionLogger;
  /** Clock seam for cleanup planning tests. */
  now?: () => Date;
  /** Daemon-lifetime notification state, injected by sessiond in production. */
  notificationStore?: SessionNotificationStore;
  /** Durable daemon-owned unread state; defaults to an in-memory store in tests. */
  unreadStore?: SessionUnreadStore;
  /** Initial retry delay for durable unread publication failures. */
  unreadPublicationRetryDelayMs?: number;
  /** Durable session metadata store for pinned state and future metadata. */
  metadataStore?: SessionMetadataStore;
  /** Workspace starter-policy persistence shared with session defaults in production. */
  starterModelPolicyPreferenceStore?: Pick<StarterModelPolicyPreferenceStore, "replace">;
  clearParentSession?: (sessionFile: string) => Promise<void>;
}

export interface SessionResourceReadiness {
  readonly generation: number;
  readonly ready: boolean;
}

type SessionSkill = ReturnType<PiAgentSession["resourceLoader"]["getSkills"]>["skills"][number];

export function canPublishSkillResources(input: {
  requestedSessionId: string;
  requestedCwd: string;
  activeSession: ActiveSession<PiSessionRuntime> | undefined;
  capturedSession: PiAgentSession | undefined;
  capturedGeneration: number;
  currentGeneration: number;
  capturedReady: boolean;
  currentReady: boolean;
}): boolean {
  const { activeSession, capturedSession } = input;
  return (
    activeSession !== undefined &&
    capturedSession !== undefined &&
    activeSession.runtime.session === capturedSession &&
    capturedSession.sessionId === input.requestedSessionId &&
    cwdPathsEqual(activeSession.runtime.cwd, input.requestedCwd) &&
    input.capturedGeneration > 0 &&
    input.capturedGeneration === input.currentGeneration &&
    input.capturedReady &&
    input.currentReady
  );
}

function skillResourceFromCurrentMetadata(
  skill: SessionSkill
): SessionSkillResource | undefined {
  if (
    skill.name.trim() === "" ||
    skill.filePath === undefined ||
    skill.filePath.trim() === "" ||
    skill.sourceInfo === undefined
  )
    return undefined;
  const { source, scope } = skill.sourceInfo;
  if (source?.trim() === "" || scope?.trim() === "") return undefined;
  return {
    name: skill.name,
    filePath: skill.filePath,
    sourceInfo: {
      ...(source === undefined ? {} : { source }),
      ...(scope === undefined ? {} : { scope }),
    },
  };
}

async function verifyCurrentSkillResource(
  skill: SessionSkill,
  cwd: string,
  agentDir: string
): Promise<SessionSkillResource | undefined> {
  const metadata = skillResourceFromCurrentMetadata(skill);
  if (metadata === undefined || basename(metadata.filePath) !== "SKILL.md")
    return undefined;
  try {
    // Confirm the current file is readable before validating its identity with Pi.
    await readFile(metadata.filePath, "utf8");
    const parsedSkill = loadSkills({
      cwd,
      agentDir,
      skillPaths: [metadata.filePath],
      includeDefaults: false,
    }).skills.find((candidate) => candidate.filePath === metadata.filePath);
    if (parsedSkill?.name !== metadata.name) return undefined;
    return { ...metadata, name: parsedSkill.name, filePath: parsedSkill.filePath };
  } catch {
    return undefined;
  }
}

interface ModelPolicyRuntimeBlock {
  cause: SessionRuntimeBlockCause;
  reason: string;
}

export class PiSessionService implements SessionRouteService {
  private readonly active = new Map<string, ActiveSession<PiSessionRuntime>>();
  private readonly retiredSessions = new WeakSet<PiAgentSession>();
  private readonly archivingSessionIds = new Map<string, number>();
  private readonly closingSessionIds = new Map<string, number>();
  private readonly resourceReadinessBySession = new WeakMap<
    PiAgentSession,
    SessionResourceReadiness
  >();
  private readonly highestResourceGenerationBySessionId = new Map<string, number>();
  private readonly registeredSessionsById = new Map<string, Set<PiAgentSession>>();
  private serviceDisposing = false;
  private readonly archivedSessionManagers = new WeakSet<PiSessionManager>();
  private readonly sessionManagerOwners = new WeakMap<
    PiSessionManager,
    PiAgentSession
  >();
  private readonly sessionManagerWriteLifecycle: SessionManagerWriteLifecycle;
  // SDK starts may remain memory-only until the first message. Keep only
  // published creates visible in authoritative lists, not in-progress runtimes.
  private readonly transientCreatedSessions = new Map<string, ClientSession>();
  /**
   * Read ordering for extension entries, monotonic for this service lifetime.
   *
   * It is deliberately not per runtime: a runtime can be stopped and cold opened again while the
   * browser keeps the same event socket, so a per-runtime counter would restart and a client would
   * reject the new runtime's reads as superseded. A client only needs this to increase within one
   * session, which a shared counter provides without keeping per-session state.
   */
  private extensionReadRevision = 0;
  private sessionLinksReadRevision = 0;
  private readonly pendingSessionOpens = new Map<string, PendingSessionOpen>();
  private pendingSessionOpenValidationSequence = 0;
  private readonly activities = new Map<
    string,
    {
      phase: "active" | "idle" | "error";
      label: string;
      detail?: string;
      at: string;
    }
  >();
  private readonly generationMetrics = new WeakMap<
    PiAgentSession,
    GenerationMetrics
  >();
  private readonly modelPolicyInspections = new WeakMap<
    PiAgentSession,
    SessionModelPolicyInspection
  >();
  private readonly modelPolicyLadderValidations = new WeakMap<
    PiAgentSession,
    LadderValidation
  >();
  /**
   * Reason the newest persisted policy entry is unusable. Recomputed on every
   * inspection refresh, so repairing the entry clears it.
   */
  private readonly modelPolicyEntryReasons = new WeakMap<
    PiAgentSession,
    string
  >();
  /**
   * `MODEL_POLICY_BLOCKED` runtime state from an application whose restoration
   * could not be proven. Deliberately *not* cleared by inspection refresh: only
   * an explicit successful policy application clears it, because the runtime
   * tuple — not the persisted entry — is what became ambiguous.
   *
   * Keyed by session *id* rather than by the runtime session object so the block
   * is daemon-owned: it survives a runtime rebind, a reload, and a close/reopen
   * of the same session, none of which prove anything about the ambiguous tuple.
   */
  private readonly modelPolicyRuntimeBlocks = new Map<
    string,
    ModelPolicyRuntimeBlock
  >();
  /**
   * Sessions inside the apply-and-persist window of a policy transition. During
   * that window the runtime tuple is transient (model set, thinking not yet, or
   * persistence not yet confirmed), so no prompt may reach Pi.
   */
  private readonly modelPolicyMutationCounts = new Map<string, number>();
  /**
   * Tuple last *confirmed* by the policy runtime adapter, captured when the
   * outermost policy mutation opens and dropped when it closes.
   *
   * A status may be published from inside the transition window (the runtime
   * subscription and the heartbeat both reach `publishStatus`), where the live
   * runtime tuple is mid-apply: the model is set but the thinking level is not,
   * so reading it would report a pair that was never requested and never
   * persisted. `ClientSessionModelPolicyStatus.resolved` promises the last
   * confirmed tuple, so the window reports this instead of live state. Keyed by
   * session id to match the mutation counter it is scoped by.
   */
  private readonly modelPolicyConfirmedSelections = new Map<
    string,
    ExactModelSelection
  >();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly commandService: SessionCommandService<PiAgentSession>;
  private readonly rememberCurrentModelPolicyCommand: RememberCurrentModelPolicyCommand;
  /** Runtime-identity gate held while Pi may await abandoned-branch summarization. */
  private readonly treeNavigations = new WeakSet<PiAgentSession>();
  /** Counts async operations that may append an entry before they settle. */
  private readonly sessionEntryMutationCounts = new WeakMap<
    PiAgentSession,
    number
  >();
  /** Runtime/session-identity reservations for operations that must not overlap tree navigation. */
  private readonly treeExclusiveRuntimeOperationCounts = new WeakMap<
    PiSessionRuntime,
    number
  >();
  private readonly treeExclusiveSessionOperationCounts = new Map<
    string,
    number
  >();
  private readonly deferredSubsessionNotifications = new WeakMap<
    PiAgentSession,
    DeferredSubsessionNotification[]
  >();
  private readonly deferredGeneratedSessionNames = new WeakMap<
    PiAgentSession,
    string
  >();
  private readonly compactionPromptQueues = new Map<string, QueuedPrompt[]>();
  private readonly compactionDrainTimers = new Map<string, NodeJS.Timeout>();
  private readonly authLossWarnings = new Set<string>();
  /** Tracked subsession id -> the parent session id that spawned it. */
  private readonly subsessionParents = new Map<string, string>();
  /** Parent session id -> the set of tracked subsession ids it spawned. */
  private readonly subsessionChildren = new Map<string, Set<string>>();
  /** Tracked subsession id -> persisted recovery details for the child. */
  private readonly subsessionLinks = new Map<string, TrackedSubsessionLink>();
  /** Parent id/file identities whose persisted links have already been loaded. */
  private readonly subsessionHydratedParents = new Set<string>();
  /**
   * Tracked subsession id -> whether a completion notification is armed.
   * Armed when the child starts working; firing on completion disarms it so a
   * child that works again (and stops again) notifies the parent each time.
   */
  private readonly subsessionNotifyArmed = new Map<string, boolean>();
  private readonly archiveStore: SessionArchiveRepository;
  private readonly metadataStore: SessionMetadataStore;
  private readonly clearParentSessionFile: (sessionFile: string) => Promise<void>;
  private readonly agentDir: string;
  private readonly sessionManager: PiSessionManagerGateway;
  private readonly createRuntime: PiWebUiCreateAgentSessionRuntimeFactory;
  private readonly createAgentRuntime: CreateAgentRuntime;
  private readonly modelRuntime: ModelRuntime;
  private readonly modelTierRegistry: ModelTierRegistry<AgentModel>;
  private readonly utilityModelResolver: UtilityModelResolver<AgentModel>;
  private readonly sessionNaming: () => PiWebUiSessionNamingConfig | undefined;
  /** Keeps a broken naming config from logging on every new session. */
  private sessionNamingConfigLogged = false;
  private readonly workspaceActivity:
    | Pick<
        WorkspaceActivityService,
        | "applySessionStatus"
        | "applySessionActivity"
        | "removeSession"
        | "reconcileSessionActivity"
      >
    | undefined;
  private readonly spawnTargets: SpawnTargetResolver | undefined;
  private readonly logger: PiSessionLogger;
  private readonly now: () => Date;
  private readonly notificationStore: SessionNotificationStore;
  private readonly notificationGenerationBySession = new WeakMap<
    PiAgentSession,
    SessionNotificationGeneration
  >();
  private readonly unreadStore: SessionUnreadStore;
  private readonly unreadPublicationRetryInitialMs: number;
  private readonly pendingUnreadMutations: SessionUnreadMutation[] = [];
  private unreadPublication: Promise<void> | undefined;
  private unreadPublicationFailure: unknown;
  private unreadPublicationFlushRequested = false;
  private unreadPublicationRetryTimer: NodeJS.Timeout | undefined;
  private unreadPublicationRetryDelayMs: number;
  private unreadPublicationStopped = false;
  /**
   * Serializes reorder against every other mutation that can change sibling
   * membership, pin state, or current/archive membership (pin, unpin,
   * detach-parent, archive, archiveMany, archiveTree, restore, and cleanup),
   * so no such mutation can interleave with a reorder's before/after catalog
   * reads and its atomic metadata write.
   */
  private sessionOrderMutationQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly events: SessionEventHub,
    deps: PiSessionServiceDependencies
  ) {
    this.logger = deps.logger ?? noopLogger;
    this.sessionManagerWriteLifecycle = {
      decorate: (manager) => {
        guardSessionManagerWrites(
          manager,
          () => {
            const owner = this.sessionManagerOwners.get(manager);
            if (owner !== undefined) {
              const reason = this.metadataWriteSuppressionReason(owner);
              if (reason !== undefined) return reason;
            }
            if (this.archivedSessionManagers.has(manager)) return "archiving";
            if (owner !== undefined) return undefined;
            const sessionId = manager.getSessionId();
            if (this.archivingSessionIds.has(sessionId)) return "archiving";
            if (this.closingSessionIds.has(sessionId) || this.serviceDisposing)
              return "retired";
            return undefined;
          },
          this.logger
        );
      },
      register: (session) => {
        this.sessionManagerOwners.set(session.sessionManager, session);
        const sessions = this.registeredSessionsById.get(session.sessionId) ?? new Set();
        sessions.add(session);
        this.registeredSessionsById.set(session.sessionId, sessions);
        if (
          this.serviceDisposing ||
          this.closingSessionIds.has(session.sessionId) ||
          this.archivingSessionIds.has(session.sessionId)
        ) {
          this.retireSession(session);
        }
      },
    };
    this.archiveStore =
      deps.archiveStore ??
      new SessionArchiveStore(undefined, undefined, {
        onDiagnostic: (diagnostic) => { this.reportArchiveDiagnostic(diagnostic); },
      });
    this.metadataStore = deps.metadataStore ?? new SessionMetadataStore();
    this.clearParentSessionFile = deps.clearParentSession ?? clearParentSession;
    this.agentDir = deps.agentDir;
    this.sessionManager = deps.sessionManager;
    this.modelRuntime = deps.modelRuntime;
    this.spawnTargets = deps.spawnTargets;
    this.utilityModelResolver =
      deps.utilityModelResolver ??
      createUtilityModelResolver({
        loadConfig: () => {
          const loaded = loadPiWebUiConfig();
          return {
            ...(loaded.config.utilityModels === undefined
              ? {}
              : { utilityModels: loaded.config.utilityModels }),
            ...(loaded.utilityModelsError === undefined
              ? {}
              : { utilityModelsError: loaded.utilityModelsError }),
          };
        },
        modelRuntime: this.modelRuntime,
        thinkingLevelsForModel: runtimeThinkingLevels,
        logger: this.logger,
      });
    this.sessionNaming =
      deps.sessionNaming ??
      (() => {
        // Config loading is lenient for this subtree, so an invalid value leaves
        // the rest of the config usable and naming falls back to the built-in
        // instruction. A broken file still throws, and must not break prompting.
        try {
          const loaded = loadPiWebUiConfig();
          this.reportSessionNamingConfigProblem(loaded.sessionNamingError);
          return loaded.config.sessionNaming;
        } catch (error: unknown) {
          this.reportSessionNamingConfigProblem(
            error instanceof Error ? error.message : String(error)
          );
          return undefined;
        }
      });
    this.now = deps.now ?? (() => new Date());
    this.notificationStore =
      deps.notificationStore ?? new SessionNotificationStore();
    this.unreadStore = deps.unreadStore ?? new SessionUnreadStore();
    this.unreadPublicationRetryInitialMs = Math.max(
      0,
      deps.unreadPublicationRetryDelayMs ?? DEFAULT_UNREAD_PUBLICATION_RETRY_MS
    );
    this.unreadPublicationRetryDelayMs = this.unreadPublicationRetryInitialMs;
    // Subsessions have their own flag and also require the spawn capability
    // (they share its project-scope resolver).
    const subsessionsActive =
      this.spawnTargets !== undefined && deps.subsessionsEnabled === true;
    this.createRuntime =
      deps.createRuntime ??
      createDefaultRuntimeFactory(
        this.modelRuntime,
        this.sessionManager,
        this.utilityModelResolver,
        this.logger,
        this.spawnTargets === undefined
          ? undefined
          : (input) => this.spawnSession(input),
        !subsessionsActive
          ? undefined
          : {
              spawn: (input) => this.spawnSubsession(input),
              list: (parentSessionId, parentSessionFile) =>
                this.listSubsessions(parentSessionId, parentSessionFile),
              check: (parentSessionId, sessionId, parentSessionFile) =>
                this.checkSubsession(
                  parentSessionId,
                  sessionId,
                  parentSessionFile
                ),
              read: (parentSessionId, sessionId, query, parentSessionFile) =>
                this.readSubsession(
                  parentSessionId,
                  sessionId,
                  query,
                  parentSessionFile
                ),
            },
        !subsessionsActive
          ? undefined
          : {
              inspect: (sessionId) => this.modelPolicyCapability(sessionId),
            },
        deps.modelRateLimitOwner,
        { prepare: (input) => this.prepareSessionRuntimeRestore(input) }
      );
    this.createAgentRuntime =
      deps.createAgentRuntime ?? defaultCreateAgentRuntime;
    this.modelTierRegistry =
      deps.modelTierRegistry ??
      createModelTierRegistry({
        loadConfig: () => {
          const loaded = loadPiWebUiConfig();
          return {
            ...(loaded.config.modelTiers === undefined
              ? {}
              : { modelTiers: loaded.config.modelTiers }),
            ...(loaded.modelTiersError === undefined
              ? {}
              : { modelTiersError: loaded.modelTiersError }),
          };
        },
        models: () => this.modelRuntime.getAvailableSnapshot(),
        supportedThinkingLevels: runtimeThinkingLevels,
      });
    this.workspaceActivity = deps.workspaceActivity;
    this.rememberCurrentModelPolicyCommand = new RememberCurrentModelPolicyCommand({
      loadSnapshot: (session) => this.confirmedPolicySnapshot(session),
      preferenceStore:
        deps.starterModelPolicyPreferenceStore ??
        new StarterModelPolicyPreferenceStore(),
    });
    this.heartbeat = setInterval(() => {
      this.publishHeartbeats();
    }, deps.heartbeatIntervalMs ?? 2000);
    this.commandService = new SessionCommandService(
      (sessionId) => this.getActive(sessionId),
      (sessionId, text) =>
        this.prompt(sessionId, text, undefined, undefined, {
          echoUserMessage: false,
        }),
      events,
      {
        onCompactionStart: (session) => {
          this.beginSessionEntryMutation(session, "compact the session");
          this.publishActivity(session, "compacting", "active");
          this.publishStatus(session);
        },
        onCompactionEnd: (session, result, detail) => {
          this.endSessionEntryMutation(session);
          const activity = result === "success"
            ? { label: "compaction complete", phase: "idle" as const }
            : result === "cancelled"
              ? { label: "compaction cancelled", phase: "idle" as const }
              : { label: "compaction failed", phase: "error" as const };
          this.publishActivity(session, activity.label, activity.phase, detail);
          this.publishStatus(session);
        },
        reloadSession: (session) => this.reloadSessionRuntime(session),
        getSessionTree: (session) => {
          if (
            typeof session.sessionManager.getTree !== "function" ||
            typeof session.navigateTree !== "function"
          )
            return undefined;
          return projectSessionTree(
            session.sessionManager.getTree(),
            session.sessionManager.getLeafId()
          );
        },
        hasActiveWork: (session) => this.hasActiveWork(session),
        isTreeNavigationActive: (session) => this.treeNavigations.has(session),
        runSessionReplacement: (session, operation) =>
          this.runTreeExclusiveOperation(
            [{ sessionId: session.sessionId, session }],
            "Stop current session activity before replacing the session",
            () => this.runSessionFork(session, operation)
          ),
      },
      {
        listSessionNames: (cwd) => this.listSessionNames(cwd),
        writeSessionName: (session, name, description) =>
          this.writeSessionName(session, name, description),
      }
    );
  }

  activeCount(): number {
    return this.active.size;
  }

  private beginArchive(sessionId: string): void {
    this.archivingSessionIds.set(
      sessionId,
      (this.archivingSessionIds.get(sessionId) ?? 0) + 1
    );
  }

  private endArchive(sessionId: string): void {
    const count = this.archivingSessionIds.get(sessionId);
    if (count === undefined)
      throw new Error(`No archive marker is active for session ${sessionId}`);
    if (count <= 1) this.archivingSessionIds.delete(sessionId);
    else this.archivingSessionIds.set(sessionId, count - 1);
  }

  private async withArchiveMarkers<T>(
    sessionIds: readonly string[],
    operation: () => Promise<T>
  ): Promise<T> {
    const uniqueIds = [...new Set(sessionIds)];
    for (const sessionId of uniqueIds) this.beginArchive(sessionId);
    try {
      return await operation();
    } finally {
      for (const sessionId of uniqueIds) this.endArchive(sessionId);
    }
  }

  private beginClosing(sessionId: string): void {
    this.closingSessionIds.set(
      sessionId,
      (this.closingSessionIds.get(sessionId) ?? 0) + 1
    );
  }

  private endClosing(sessionId: string): void {
    decrementMapCount(this.closingSessionIds, sessionId);
  }

  private retireResourceGeneration(session: PiAgentSession): void {
    const readiness = this.resourceReadinessBySession.get(session);
    if (readiness !== undefined)
      this.resourceReadinessBySession.set(session, {
        generation: readiness.generation,
        ready: false,
      });
  }

  private retireSession(session: PiAgentSession): void {
    this.retiredSessions.add(session);
    this.retireResourceGeneration(session);
    const registered = this.registeredSessionsById.get(session.sessionId);
    registered?.delete(session);
    if (registered?.size === 0) this.registeredSessionsById.delete(session.sessionId);
  }

  private metadataWriteSuppressionReason(
    session: PiAgentSession
  ): MetadataWriteSuppressionReason | undefined {
    if (this.retiredSessions.has(session)) return "retired";
    return this.archivingSessionIds.has(session.sessionId) ? "archiving" : undefined;
  }

  private sessionWritable(session: PiAgentSession): boolean {
    return this.metadataWriteSuppressionReason(session) === undefined;
  }

  private assertServiceAcceptingOpen(
    admission?: SessionOpenAdmission
  ): void {
    if (
      this.serviceDisposing &&
      admission?.admittedBeforeDisposal !== true
    )
      throw new Error("Session service is disposing");
  }

  private beginSessionOpenAdmission(): SessionOpenAdmission {
    this.assertServiceAcceptingOpen();
    return { admittedBeforeDisposal: true };
  }

  private assertSessionManagerWritable(
    manager: PiSessionManager,
    admission?: SessionOpenAdmission
  ): void {
    this.assertArchiveInactive(manager.getSessionId());
    this.assertServiceAcceptingOpen(admission);
  }

  private assertSessionCreationAllowed(
    session: PiAgentSession,
    admission?: SessionOpenAdmission
  ): void {
    this.assertArchiveInactive(session.sessionId);
    const reason = this.metadataWriteSuppressionReason(session);
    if (reason === "retired") {
      throw new Error("Session runtime is retired. Open the session again to continue.");
    }
    this.assertServiceAcceptingOpen(admission);
  }

  private assertSessionWritable(session: PiAgentSession): void {
    const reason = this.metadataWriteSuppressionReason(session);
    if (reason === "retired")
      throw new Error("Session runtime is retired. Open the session again to continue.");
    if (reason === "archiving")
      throw new Error("Session archive or restore is in progress. Try again when it finishes.");
  }

  private async getWritableActive(
    ref: PiSessionLookup
  ): Promise<ActiveSession<PiSessionRuntime>> {
    await this.assertWritable(ref);
    const active = await this.getActive(ref);
    await this.assertWritable(ref);
    return active;
  }

  private writeSessionMetadata(
    session: PiAgentSession,
    description: string,
    write: () => void
  ): MetadataWriteResult {
    const reason = this.metadataWriteSuppressionReason(session);
    if (reason !== undefined) {
      this.logger.info(
        { sessionId: session.sessionId, reason, description },
        "suppressed session metadata write"
      );
      return { status: "suppressed", reason };
    }
    write();
    return { status: "written" };
  }

  private writeSessionName(
    session: PiAgentSession,
    name: string,
    description: "command session name" | "related session name"
  ): MetadataWriteResult {
    return this.writeSessionMetadata(session, description, () => {
      session.setSessionName(name);
    });
  }

  private reportArchiveDiagnostic(diagnostic: SessionArchiveDiagnostic): void {
    if (diagnostic.code === "orphan-quarantined") {
      this.logger.info(
        {
          sessionId: diagnostic.sessionId,
          originalPath: diagnostic.originalPath,
          quarantinePath: diagnostic.quarantinePath,
          byteLength: diagnostic.byteLength,
          sha256: diagnostic.sha256,
        },
        "quarantined archived session metadata orphan"
      );
      return;
    }
    if (diagnostic.code === "orphan-preserved") {
      const details = {
        sessionId: diagnostic.sessionId,
        ...(diagnostic.originalPath === undefined ? {} : { originalPath: diagnostic.originalPath }),
        reason: diagnostic.reason,
        ...(diagnostic.error === undefined ? {} : { err: diagnostic.error }),
      };
      if (this.logger.warn !== undefined)
        this.logger.warn(details, "preserved file blocking archived session restore");
      else this.logger.info(details, "preserved file blocking archived session restore");
      return;
    }
    if (diagnostic.code === "orphan-reclaim-failed") {
      const details = {
        sessionId: diagnostic.sessionId,
        ...(diagnostic.originalPath === undefined ? {} : { originalPath: diagnostic.originalPath }),
        ...(diagnostic.quarantinePath === undefined ? {} : { quarantinePath: diagnostic.quarantinePath }),
        err: diagnostic.error,
      };
      if (this.logger.warn !== undefined)
        this.logger.warn(details, "could not reclaim archived session metadata orphan");
      else this.logger.info(details, "could not reclaim archived session metadata orphan");
      return;
    }
    const details = {
      sessionId: diagnostic.sessionId,
      originalPath: diagnostic.originalPath,
      archivePath: diagnostic.archivePath,
      err: diagnostic.error,
    };
    if (this.logger.warn !== undefined)
      this.logger.warn(details, "restored session left an unreferenced archive file");
    else this.logger.info(details, "restored session left an unreferenced archive file");
  }

  private async sweepArchivedSessionOrphan(
    record: ArchivedSessionRecord
  ): Promise<void> {
    if (this.archiveStore.reclaimOrphan === undefined) return;
    try {
      await this.archiveStore.reclaimOrphan(record.sessionId);
    } catch (error: unknown) {
      this.reportArchiveDiagnostic({
        code: "orphan-reclaim-failed",
        sessionId: record.sessionId,
        ...(record.originalPath === undefined ? {} : { originalPath: record.originalPath }),
        error,
      });
    }
  }

  notificationCatalog(): SessionNotificationCatalogSnapshot {
    return this.notificationStore.catalogSnapshot();
  }

  async unreadCatalog(): Promise<SessionUnreadCatalogSnapshot> {
    await this.publishUnreadMutations([]);
    return this.unreadStore.durableCatalogSnapshot();
  }

  async acknowledgeUnread(
    sessionId: string,
    request: SessionUnreadAcknowledgeRequest
  ): Promise<SessionUnreadCatalogSnapshot> {
    const result = this.unreadStore.acknowledge(sessionId, {
      ...request,
      cwd: canonicalizeStoredCwd(request.cwd),
    });
    await this.publishUnreadMutations(result.mutations);
    return this.unreadStore.durableCatalogSnapshot();
  }

  notificationInbox(ref: PiSessionRef): SessionNotificationInboxSnapshot {
    return this.notificationStore.inboxSnapshot(
      ref.id,
      canonicalizeStoredCwd(ref.cwd)
    );
  }

  dismissNotification(
    ref: PiSessionRef,
    request: Omit<SessionNotificationDismissRequest, "cwd">
  ): SessionNotificationInboxSnapshot {
    const result = this.notificationStore.dismissNotification(
      ref.id,
      canonicalizeStoredCwd(ref.cwd),
      request.daemonInstanceId,
      request.notificationId
    );
    this.publishNotificationMutations(result.mutations);
    return result.snapshot;
  }

  dismissAllNotifications(
    ref: PiSessionRef,
    request: Omit<SessionNotificationDismissAllRequest, "cwd">
  ): SessionNotificationInboxSnapshot {
    const result = this.notificationStore.dismissAll(
      ref.id,
      canonicalizeStoredCwd(ref.cwd),
      request.daemonInstanceId,
      request.throughOrder,
      request.throughOverflowWatermark
    );
    this.publishNotificationMutations(result.mutations);
    return result.snapshot;
  }

  async cleanupPreview(
    request: NormalizedSessionCleanupRequest
  ): Promise<ClientSessionCleanupPreviewResponse> {
    return previewResponseFromPlan(await this.cleanupPlan(request));
  }

  async cleanup(
    request: NormalizedSessionCleanupRequest
  ): Promise<ClientSessionCleanupExecuteResponse> {
    return await this.runSessionOrderMutation(async () => {
      const plan = await this.cleanupPlan(request);
      if (
        plan.deleteRecords.length > 0 &&
        this.archiveStore.deleteArchived === undefined &&
        this.archiveStore.deleteArchivedMany === undefined
      )
        throw new Error("Archive store does not support deletion");

      const archiveInputs: ArchiveSessionInput[] = [];
      const readyArchiveInputs: ArchiveSessionInput[] = [];
      const deleteRecords: ArchivedSessionRecord[] = [];
      const readyDeleteRecords: ArchivedSessionRecord[] = [];
      const skippedBusySessionIds = new Set(plan.skippedBusySessionIds);
      const archiveCandidates = plan.archiveInputs.filter((input) => {
        const busy = this.activeSessionHasWork(input.sessionId);
        if (busy) skippedBusySessionIds.add(input.sessionId);
        return !busy;
      });
      const deleteCandidates = plan.deleteRecords.filter((record) => {
        const busy = this.activeSessionHasWork(record.sessionId);
        if (busy) skippedBusySessionIds.add(record.sessionId);
        return !busy;
      });

      await this.withArchiveMarkers(
        [
          ...archiveCandidates.map((input) => input.sessionId),
          ...deleteCandidates.map((record) => record.sessionId),
        ],
        async () => {
          for (const input of archiveCandidates) {
            const session = this.active.get(input.sessionId)?.runtime.session;
            if (session !== undefined && this.hasArchiveBlockingWork(session)) {
              skippedBusySessionIds.add(input.sessionId);
              continue;
            }
            await this.closeActive(input.sessionId, {
              kind: "clear",
              reason: "archive",
            });
            readyArchiveInputs.push(input);
          }
          await this.archiveStoreArchiveMany(readyArchiveInputs);
          archiveInputs.push(...readyArchiveInputs);
          await this.forgetUnreadSessions(readyArchiveInputs);

          for (const record of deleteCandidates) {
            const session = this.active.get(record.sessionId)?.runtime.session;
            if (session !== undefined && this.hasArchiveBlockingWork(session)) {
              skippedBusySessionIds.add(record.sessionId);
              continue;
            }
            await this.closeActive(record.sessionId, {
              kind: "clear",
              reason: "delete",
            });
            readyDeleteRecords.push(record);
          }
          await this.ensureArchivedRecordsMoved(readyDeleteRecords);
          const deletedSessionIds = new Set(
            await this.archiveStoreDeleteArchivedMany(readyDeleteRecords)
          );
          deleteRecords.push(
            ...readyDeleteRecords.filter((record) =>
              deletedSessionIds.has(record.sessionId)
            )
          );
          await this.forgetUnreadSessions(deleteRecords);
        }
      );

      return summarizeSessionCleanupExecution({
        archiveInputs,
        deleteRecords,
        thresholds: plan.thresholds,
        generatedAt: plan.generatedAt,
        skippedBusySessionIds: [...skippedBusySessionIds],
      });
    });
  }

  async forceCleanup(): Promise<ClientSessionCleanupExecuteResponse> {
    if (
      this.archiveStore.deleteArchived === undefined &&
      this.archiveStore.deleteArchivedMany === undefined
    )
      throw new Error("Archive store does not support deletion");

    const archivedRecords = await this.archiveStore.list();
    const plan = planForceCleanup({
      archivedRecords,
      activeSessions: this.cleanupActiveSessionStatuses(),
      now: this.now(),
    });

    const readyDeleteRecords: ArchivedSessionRecord[] = [];
    const deleteRecords: ArchivedSessionRecord[] = [];
    const skippedBusySessionIds = new Set(plan.skippedBusySessionIds);
    const deleteCandidates = plan.deleteRecords.filter((record) => {
      const busy = this.activeSessionHasWork(record.sessionId);
      if (busy) skippedBusySessionIds.add(record.sessionId);
      return !busy;
    });

    await this.withArchiveMarkers(
      deleteCandidates.map((record) => record.sessionId),
      async () => {
        for (const record of deleteCandidates) {
          const session = this.active.get(record.sessionId)?.runtime.session;
          if (session !== undefined && this.hasArchiveBlockingWork(session)) {
            skippedBusySessionIds.add(record.sessionId);
            continue;
          }
          await this.closeActive(record.sessionId, {
            kind: "clear",
            reason: "delete",
          });
          readyDeleteRecords.push(record);
        }

        await this.ensureArchivedRecordsMoved(readyDeleteRecords);
        const deletedSessionIds = new Set(
          await this.archiveStoreDeleteArchivedMany(readyDeleteRecords)
        );
        deleteRecords.push(
          ...readyDeleteRecords.filter((record) =>
            deletedSessionIds.has(record.sessionId)
          )
        );
        await this.forgetUnreadSessions(deleteRecords);
      }
    );

    return summarizeForceCleanupExecution({
      deleteRecords,
      generatedAt: plan.generatedAt,
      skippedBusySessionIds: [...skippedBusySessionIds],
    });
  }

  async dispose(): Promise<void> {
    this.unreadPublicationStopped = true;
    this.serviceDisposing = true;
    this.clearUnreadPublicationRetry();
    clearInterval(this.heartbeat);
    this.clearCompactionDrainTimers();
    const pendingOpens = this.pendingSessionOpenPromises();
    for (const sessions of this.registeredSessionsById.values())
      for (const session of sessions) this.retireSession(session);
    for (const active of new Set(this.active.values()))
      this.retireSession(active.runtime.session);
    if (pendingOpens.length > 0) await Promise.allSettled(pendingOpens);
    const activeSessions = Array.from(new Set(this.active.values()));
    for (const active of activeSessions)
      this.retireSession(active.runtime.session);
    for (const active of activeSessions)
      this.forgetUnreadActivity(active.runtime.session);
    this.active.clear();
    this.transientCreatedSessions.clear();
    this.pendingSessionOpens.clear();
    this.activities.clear();
    this.compactionPromptQueues.clear();
    this.modelPolicyRuntimeBlocks.clear();
    this.modelPolicyMutationCounts.clear();
    this.modelPolicyConfirmedSelections.clear();
    this.authLossWarnings.clear();
    this.subsessionParents.clear();
    this.subsessionChildren.clear();
    this.subsessionLinks.clear();
    this.subsessionHydratedParents.clear();
    this.subsessionNotifyArmed.clear();
    this.notificationStore.clearAll("service-dispose");
    await Promise.all(
      activeSessions.map(async (active) => {
        active.unsubscribe();
        active.runtime.setRebindSession(undefined);
        this.workspaceActivity?.removeSession(
          active.runtime.session.sessionId,
          active.runtime.session.sessionManager.getCwd()
        );
        try {
          await this.abortSessionOperations(active.runtime.session);
        } finally {
          await active.runtime.dispose();
        }
      })
    );
    await this.publishUnreadMutations([]);
  }

  async list(cwd: string): Promise<ClientSession[]> {
    const [sessions, archivedRecords, metadata] = await Promise.all([
      this.sessionManager.list(cwd),
      this.archiveStore.list(),
      this.metadataStore.snapshot(),
    ]);
    return this.listFromSnapshots(cwd, sessions, archivedRecords, metadata);
  }

  /**
   * Run `operation` inside the exclusive ordering queue shared by every
   * mutation that can change sibling membership, pin state, or
   * current/archive membership, so reorder's before/after catalog reads
   * never interleave with a concurrent pin, detach, archive, or restore.
   */
  private async runSessionOrderMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionOrderMutationQueue;
    let release = (): void => undefined;
    this.sessionOrderMutationQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async reorder(ref: SessionRouteRef, request: SessionReorderRequest): Promise<SessionReorderResponse> {
    return await this.runSessionOrderMutation(async () => {
      const target = { id: ref.id, cwd: canonicalizeStoredCwd(ref.cwd) };
      const before = await this.listReorderCatalog(request.catalogCwds);
      const validated = validateSessionReorder(target, request, uniqueSessionsByIdentity(before));
      try {
        await this.metadataStore.replaceOrder(validated.sessionPaths, request.scope, request.pinned);
      } catch (error: unknown) {
        if (error instanceof SessionMetadataOrderConflictError) {
          throw new SessionReorderDomainError("conflict", error.message);
        }
        throw error;
      }
      const after = await this.listReorderCatalog(request.catalogCwds);
      assertSubmittedSessionsCurrent(target, request, uniqueSessionsByIdentity(after));
      return validated.response;
    });
  }

  /**
   * Read one coherent metadata/archive view across every requested CWD.
   * Gateway session-list reads run in parallel per CWD, but the metadata and
   * archive snapshots are each taken exactly once for the whole call, so the
   * result is one atomic before/after catalog rather than one per CWD.
   */
  private async listReorderCatalog(cwds: readonly string[]): Promise<ClientSession[]> {
    const metadataPromise = this.metadataStore.snapshot();
    const archivePromise = this.archiveStore.list();
    const sessionListsPromise = Promise.all(cwds.map((cwd) => this.sessionManager.list(cwd)));
    const [metadata, archivedRecords, sessionLists] = await Promise.all([
      metadataPromise,
      archivePromise,
      sessionListsPromise,
    ]);
    return (await Promise.all(cwds.map((cwd, index) => this.listFromSnapshots(
      cwd,
      sessionLists[index] ?? [],
      archivedRecords,
      metadata,
    )))).flat();
  }

  private async listFromSnapshots(
    cwd: string,
    sessions: readonly PiSessionListEntry[],
    archivedRecords: readonly ArchivedSessionRecord[],
    metadata: Readonly<Record<string, SessionMetadata>>
  ): Promise<ClientSession[]> {
    const sessionsById = new Map(
      sessions.map((session) => [session.id, session])
    );
    const archivedForCwd = await Promise.all(
      archivedRecords
        .filter((record) => record.cwd === cwd)
        .map((record) =>
          this.ensureArchivedSessionMoved(
            record,
            sessionsById.get(record.sessionId)
          )
        )
    );
    const archivedById = new Map(
      archivedForCwd.map((record) => [record.sessionId, record])
    );
    for (const record of archivedForCwd) {
      this.publishNotificationMutations(
        this.notificationStore.clearSession(
          record.sessionId,
          "archive-reconcile"
        )
      );
    }
    const unarchivedSessions = sessions
      .filter((session) => !archivedById.has(session.id))
      .map((entry) =>
        mergeSessionMetadata(clientSessionFromListEntry(entry), metadata)
      );
    for (const [id, created] of this.transientCreatedSessions) {
      const active = this.active.get(id);
      if (active === undefined || sessionsById.has(id)) {
        this.transientCreatedSessions.delete(id);
        continue;
      }
      if (canonicalizeStoredCwd(created.cwd) !== canonicalizeStoredCwd(cwd) || archivedById.has(id)) continue;
      const session = active.runtime.session;
      unarchivedSessions.push(mergeSessionMetadata({
        ...created,
        persisted: sessionFileExists(session.sessionFile),
        messageCount: session.messages.length,
        ...(session.sessionName === undefined ? {} : { name: session.sessionName }),
      }, metadata));
    }
    const reconcilableSessionIds = this.reconcilableSessionIds(
      cwd,
      unarchivedSessions.map((session) => session.id),
      archivedById
    );
    this.workspaceActivity?.reconcileSessionActivity(
      cwd,
      reconcilableSessionIds
    );
    await this.publishUnreadMutations(
      this.unreadStore.reconcileCwd(
        canonicalizeStoredCwd(cwd),
        reconcilableSessionIds
      )
    );
    const archivedSessions = archivedForCwd
      .sort(compareArchivedRecords)
      .map((record) =>
        clientSessionFromArchivedRecord(
          record,
          sessionsById.get(record.sessionId)
        )
      )
      .filter(isDefined)
      .map((session) => mergeSessionMetadata(session, metadata));
    return [...unarchivedSessions, ...archivedSessions];
  }

  async start(
    cwd: string,
    options?: SessionStartOptions
  ): Promise<ClientSession> {
    const creationSource = options?.creationSource;
    const initialModelPolicy = options?.initialModelPolicy;
    if (creationSource !== undefined || initialModelPolicy !== undefined) {
      if (creationSource === undefined)
        throw new Error(
          "A complete initial model policy requires a session creation source"
        );
      if (initialModelPolicy === undefined)
        throw new Error(
          "A session creation source requires a complete initial model policy"
        );
      return this.startSession(cwd, {
        creationSource,
        initializeModelPolicy: {
          kind: "complete-policy",
          policy: initialModelPolicy,
        },
      });
    }

    const modelPolicy = options?.modelPolicy;
    return this.startSession(cwd, {
      initializeModelPolicy:
        modelPolicy === undefined
          ? { kind: "runtime-default" }
          : { kind: "legacy-update", update: modelPolicy },
    });
  }

  private async startSession(
    cwd: string,
    options: InternalStartSessionOptions
  ): Promise<ClientSession> {
    this.assertServiceAcceptingOpen();
    const active = await this.create(
      this.sessionManager.create(
        cwd,
        options.parentSession === undefined
          ? undefined
          : { parentSession: options.parentSession }
      ),
      cwd,
      {
        ...(options.initialModel === undefined
          ? {}
          : { initialModel: options.initialModel }),
        ...(options.initialThinkingLevel === undefined
          ? {}
          : { initialThinkingLevel: options.initialThinkingLevel }),
        ...(options.creationProvenance === undefined
          ? {}
          : { creationProvenance: options.creationProvenance }),
        ...(options.creationSource === undefined
          ? {}
          : { creationSource: options.creationSource }),
        ...(options.initializeModelPolicy === undefined
          ? {}
          : { initializeModelPolicy: options.initializeModelPolicy }),
      }
    );
    const { session } = active.runtime;
    const creationSource = validSessionCreationSource(session.sessionManager);
    const created: ClientSession = {
      id: session.sessionId,
      path: session.sessionFile ?? "",
      cwd,
      persisted: sessionFileExists(session.sessionFile),
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount: session.messages.length,
      firstMessage: "",
      // Include the parent so listeners can nest the new session in the tree
      // immediately, instead of showing it flat until the next reload.
      ...(options.parentSession === undefined
        ? {}
        : { parentSessionPath: options.parentSession }),
      ...(creationSource === undefined ? {} : { creationSource }),
    };
    // The SDK's disk catalog omits starts without a first message. They are
    // nevertheless valid published sessions, including for non-creator clients.
    this.rememberPublishedSession(created);
    // Broadcast so other clients (and the spawning agent's UI) can add the new
    // session to their list without a manual reload.
    this.events.publishGlobal({ type: "session.created", session: created });
    this.publishSessionsChanged([created.cwd]);
    return created;
  }

  /**
   * Start a new session on behalf of a LLM and deliver an initial prompt to it.
   * The target cwd is constrained to a workspace of the same registered project
   * as the spawning session so the new session is visible in the web UI.
   */
  async spawnSession(
    input: SpawnSessionInvocation
  ): Promise<SpawnSessionResult> {
    if (this.spawnTargets === undefined)
      throw new Error("Spawning sessions is disabled");
    const decision = await this.spawnTargets.resolveSpawnTarget(
      input.spawningCwd,
      input.cwd
    );
    if (!decision.allowed) throw spawnTargetError(decision);
    const created = await this.startSession(
      decision.cwd,
      input.model === undefined ? {} : { initialModel: input.model }
    );
    await this.prompt(created.id, input.prompt);
    this.logger.info(
      {
        spawningCwd: input.spawningCwd,
        sessionId: created.id,
        cwd: decision.cwd,
        promptLength: input.prompt.length,
      },
      "spawn_session started a new session"
    );
    return { sessionId: created.id, cwd: decision.cwd };
  }

  /**
   * Start a *tracked* child session on behalf of a LLM. Identical to
   * {@link spawnSession} in how the target cwd is resolved, but the child
   * records its parent (so it shows in the session tree) and is registered so
   * the parent is notified when it stops working and can inspect it later.
   */
  async spawnSubsession(
    input: SpawnSubsessionInvocation
  ): Promise<SpawnSubsessionResult> {
    if (this.spawnTargets === undefined)
      throw new Error("Spawning sessions is disabled");
    const decision = await this.spawnTargets.resolveSpawnTarget(
      input.spawningCwd,
      input.cwd
    );
    if (!decision.allowed) throw spawnTargetError(decision);

    let initialModel = input.model;
    let initialThinkingLevel: ClientThinkingLevel | undefined;
    if (input.tier !== undefined) {
      const echoedTier = leadingTierEcho(input.prompt);
      if (echoedTier !== undefined && echoedTier !== input.tier) {
        throw new Error(
          `Leading Model tier: ${echoedTier} label disagrees with typed tier ${input.tier}`
        );
      }
      const resolved = this.modelTierRegistry.resolve(input.tier);
      if (!isKnownThinkingLevel(resolved.thinkingLevel)) {
        throw new Error(
          `tier ${input.tier} resolved to unknown thinking level ${resolved.thinkingLevel}`
        );
      }
      initialModel = resolved.model;
      initialThinkingLevel = resolved.thinkingLevel;
    }

    const created = await this.startSession(decision.cwd, {
      ...(input.parentSessionFile === undefined
        ? {}
        : { parentSession: input.parentSessionFile }),
      ...(initialModel === undefined ? {} : { initialModel }),
      ...(initialThinkingLevel === undefined ? {} : { initialThinkingLevel }),
      creationProvenance: "tracked-subsession",
    });
    const parentSessionFile = nonEmptyString(input.parentSessionFile);
    const link: TrackedSubsessionLink = {
      parentSessionId: input.parentSessionId,
      childSessionId: created.id,
      ...(created.path === "" ? {} : { childSessionFile: created.path }),
      ...(parentSessionFile === undefined ? {} : { parentSessionFile }),
      cwd: decision.cwd,
    };
    await this.registerVerifiedSubsession(link);
    this.persistSubsessionLink(link);
    this.persistSubsessionChildMarker(input.parentSessionId, created.id);
    await this.prompt(created.id, input.prompt);
    this.logger.info(
      {
        parentSessionId: input.parentSessionId,
        sessionId: created.id,
        cwd: decision.cwd,
        promptLength: input.prompt.length,
      },
      "spawn_subsession started a tracked child session"
    );
    return { sessionId: created.id, cwd: decision.cwd };
  }

  /** Summaries of the tracked subsessions spawned by `parentSessionId`. */
  async listSubsessions(
    parentSessionId: string,
    parentSessionFile?: string
  ): Promise<SubsessionSummary[]> {
    const parentFile = nonEmptyString(parentSessionFile);
    await this.hydrateSubsessionsForParent(parentSessionId, parentFile);
    const childIds = this.subsessionChildren.get(parentSessionId);
    if (childIds === undefined) return [];
    const authorizedChildIds = [...childIds].filter((childId) =>
      this.subsessionLinkBelongsToParent(parentSessionId, parentFile, childId)
    );
    return Promise.all(
      authorizedChildIds.map(async (childId) => ({
        sessionId: childId,
        ...(await this.subsessionSummaryFields(childId)),
      }))
    );
  }

  /** Status and final result of a subsession, scoped to the caller's children. */
  async checkSubsession(
    parentSessionId: string,
    sessionId: string,
    parentSessionFile?: string
  ): Promise<SubsessionCheckResult> {
    const session = await this.openSubsession(
      parentSessionId,
      sessionId,
      parentSessionFile
    );
    const messages = historyMessages(session);
    return {
      sessionId,
      cwd: session.sessionManager.getCwd(),
      status: this.subsessionStatus(session),
      finalText: finalAssistantText(messages),
      messageCount: messages.length,
    };
  }

  /** Filtered, paginated transcript of a subsession, scoped to the caller's children. */
  async readSubsession(
    parentSessionId: string,
    sessionId: string,
    query: SubsessionReadQuery,
    parentSessionFile?: string
  ): Promise<SubsessionReadResult> {
    const session = await this.openSubsession(
      parentSessionId,
      sessionId,
      parentSessionFile
    );
    const view = buildTranscriptView(historyMessages(session), query);
    return {
      sessionId,
      cwd: session.sessionManager.getCwd(),
      status: this.subsessionStatus(session),
      ...view,
    };
  }

  /** Open a session after verifying it is one of the caller's tracked children. */
  private async openSubsession(
    parentSessionId: string,
    sessionId: string,
    parentSessionFile?: string
  ): Promise<PiAgentSession> {
    const parentFile = nonEmptyString(parentSessionFile);
    await this.hydrateSubsessionsForParent(parentSessionId, parentFile);
    if (
      this.subsessionParents.get(sessionId) !== parentSessionId ||
      !this.subsessionLinkBelongsToParent(
        parentSessionId,
        parentFile,
        sessionId
      )
    ) {
      throw new Error(`Session ${sessionId} is not one of your subsessions`);
    }
    return this.getOrOpenTrackedSubsession(sessionId);
  }

  private subsessionLinkBelongsToParent(
    parentSessionId: string,
    parentSessionFile: string | undefined,
    childSessionId: string
  ): boolean {
    const link = this.subsessionLinks.get(childSessionId);
    if (link?.parentSessionId !== parentSessionId) return false;
    return (
      parentSessionFile === undefined ||
      trackedLinkParentFileMatches(link, parentSessionFile)
    );
  }

  private activeChildForSubsessionLink(
    link: TrackedSubsessionLink
  ): ActiveSession<PiSessionRuntime> | undefined {
    const active = this.active.get(link.childSessionId);
    if (active === undefined) return undefined;
    return activeSessionFileMatches(active, link.childSessionFile)
      ? active
      : undefined;
  }

  private activeParentForSubsessionLink(
    link: TrackedSubsessionLink
  ): ActiveSession<PiSessionRuntime> | undefined {
    const active = this.active.get(link.parentSessionId);
    if (active === undefined) return undefined;
    return activeSessionFileMatches(active, link.parentSessionFile)
      ? active
      : undefined;
  }

  private subsessionLinkForActiveChild(
    session: PiAgentSession
  ): TrackedSubsessionLink | undefined {
    const childId = session.sessionId;
    const parentId = this.subsessionParents.get(childId);
    const link = this.subsessionLinks.get(childId);
    if (parentId === undefined || link?.parentSessionId !== parentId)
      return undefined;
    return sessionFileMatches(session, link.childSessionFile)
      ? link
      : undefined;
  }

  private async registerVerifiedSubsession(
    link: TrackedSubsessionLink
  ): Promise<void> {
    const { childSessionId, parentSessionId } = link;
    const previousParentId = this.subsessionParents.get(childSessionId);
    if (
      previousParentId !== undefined &&
      previousParentId !== parentSessionId
    ) {
      const previousChildren = this.subsessionChildren.get(previousParentId);
      previousChildren?.delete(childSessionId);
      if (previousChildren?.size === 0)
        this.subsessionChildren.delete(previousParentId);
    }

    this.subsessionParents.set(childSessionId, parentSessionId);
    const children =
      this.subsessionChildren.get(parentSessionId) ?? new Set<string>();
    children.add(childSessionId);
    this.subsessionChildren.set(parentSessionId, children);

    this.subsessionLinks.set(childSessionId, link);
    if (!this.subsessionNotifyArmed.has(childSessionId))
      this.subsessionNotifyArmed.set(childSessionId, false);

    const cwd = this.cwdForVerifiedSubsession(link);
    await this.publishUnreadMutations(
      this.unreadStore.excludeSession(childSessionId, cwd)
    );
  }

  private cwdForVerifiedSubsession(link: TrackedSubsessionLink): string {
    const activeCwd =
      this.activeChildForSubsessionLink(
        link
      )?.runtime.session.sessionManager.getCwd();
    const linkedCwd = nonEmptyString(activeCwd) ?? nonEmptyString(link.cwd);
    if (linkedCwd !== undefined) return canonicalizeStoredCwd(linkedCwd);

    const childSessionFile = link.childSessionFile;
    if (childSessionFile !== undefined) {
      try {
        return canonicalizeStoredCwd(
          this.sessionManager.open(childSessionFile).getCwd()
        );
      } catch (error: unknown) {
        throw new Error(
          "Could not resolve cwd for verified tracked sub-session",
          { cause: error }
        );
      }
    }
    throw new Error("Could not resolve cwd for verified tracked sub-session");
  }

  private unregisterSubsession(childSessionId: string): void {
    const parentSessionId = this.subsessionParents.get(childSessionId);
    this.subsessionParents.delete(childSessionId);
    this.subsessionLinks.delete(childSessionId);
    this.subsessionNotifyArmed.delete(childSessionId);
    if (parentSessionId === undefined) return;
    const children = this.subsessionChildren.get(parentSessionId);
    children?.delete(childSessionId);
    if (children?.size === 0) this.subsessionChildren.delete(parentSessionId);
  }

  private persistSubsessionLink(link: TrackedSubsessionLink): void {
    const parent = this.activeParentForSubsessionLink(link)?.runtime.session;
    if (parent === undefined) return;
    if (parent.sessionManager.appendCustomEntry === undefined) return;
    try {
      this.writeSessionMetadata(parent, "subsession parent link", () => {
        parent.sessionManager.appendCustomEntry?.(
          SUBSESSION_LINK_CUSTOM_TYPE,
          persistedParentSubsessionLinkData(link)
        );
      });
    } catch (error: unknown) {
      this.logger.info(
        {
          parentSessionId: link.parentSessionId,
          sessionId: link.childSessionId,
          error: error instanceof Error ? error.message : String(error),
        },
        "failed to persist subsession link"
      );
    }
  }

  private persistSubsessionChildMarker(
    parentSessionId: string,
    childSessionId: string
  ): void {
    const child = this.active.get(childSessionId)?.runtime.session;
    if (child === undefined) return;
    if (child.sessionManager.appendCustomEntry === undefined) return;
    try {
      this.writeSessionMetadata(child, "subsession child marker", () => {
        child.sessionManager.appendCustomEntry?.(
          SUBSESSION_CHILD_LINK_CUSTOM_TYPE,
          persistedChildSubsessionLinkData(parentSessionId, childSessionId)
        );
      });
    } catch (error: unknown) {
      this.logger.info(
        {
          parentSessionId,
          sessionId: childSessionId,
          error: error instanceof Error ? error.message : String(error),
        },
        "failed to persist subsession child marker"
      );
    }
  }

  private async hydrateSubsessionsForParent(
    parentSessionId: string,
    parentSessionFile?: string
  ): Promise<void> {
    const hydrationKey = subsessionHydratedParentKey(
      parentSessionId,
      parentSessionFile
    );
    if (this.subsessionHydratedParents.has(hydrationKey)) return;

    const activeParent = this.active.get(parentSessionId);
    if (
      activeParent !== undefined &&
      (parentSessionFile === undefined ||
        activeSessionFileMatches(activeParent, parentSessionFile))
    ) {
      const activeParentFile = nonEmptyString(
        activeParent.runtime.session.sessionFile
      );
      const complete = await this.registerPersistedSubsessionLinks(
        parentSessionId,
        activeParent.runtime.session.sessionManager,
        activeParentFile
      );
      if (complete) this.subsessionHydratedParents.add(hydrationKey);
      return;
    }

    if (parentSessionFile === undefined) return;
    if (
      (await readSessionHeaderSummary(parentSessionFile))?.id !==
      parentSessionId
    )
      return;

    let parentManager: PiSessionManager;
    try {
      parentManager = this.sessionManager.open(parentSessionFile);
    } catch {
      return;
    }
    const complete = await this.registerPersistedSubsessionLinks(
      parentSessionId,
      parentManager,
      parentSessionFile
    );
    if (complete) this.subsessionHydratedParents.add(hydrationKey);
  }

  private async registerPersistedSubsessionLinks(
    parentSessionId: string,
    parentManager: PiSessionManager,
    parentSessionFile: string | undefined
  ): Promise<boolean> {
    // Parent custom links are the authoritative recovery record: verify the
    // exact live child file/header before tracking. Do not negatively cache a
    // scan while a candidate child is temporarily unavailable.
    const entries = parentManager.getEntries?.() ?? parentManager.getBranch();
    let complete = true;
    for (const entry of entries) {
      const link = parsePersistedParentSubsessionLink(entry);
      if (link?.spawnedBySessionId !== parentSessionId) continue;
      const verified = await this.verifiedSubsessionLinkFromParentLink(
        parentSessionId,
        parentSessionFile,
        link
      );
      if (verified === undefined) {
        complete = false;
        continue;
      }
      await this.registerVerifiedSubsession(verified);
    }
    return complete;
  }

  private async verifiedSubsessionLinkFromParentLink(
    parentSessionId: string,
    parentSessionFile: string | undefined,
    link: PersistedParentSubsessionLink
  ): Promise<TrackedSubsessionLink | undefined> {
    if (parentSessionFile === undefined) return undefined;
    if (link.spawnedBySessionId !== parentSessionId) return undefined;
    if (!(await this.parentLinkHasValidChildTarget(parentSessionFile, link)))
      return undefined;
    return trackedSubsessionLinkFromParentLink(
      parentSessionId,
      link,
      parentSessionFile
    );
  }

  private async parentLinkHasValidChildTarget(
    parentSessionFile: string,
    link: PersistedParentSubsessionLink
  ): Promise<boolean> {
    return (
      link.spawnedSessionFile !== undefined &&
      (await sessionFileHeaderMatches(link.spawnedSessionFile, {
        sessionId: link.spawnedSessionId,
        parentSessionFile,
      }))
    );
  }

  private async recoverSubsessionTrackingForOpenedSession(
    session: PiAgentSession
  ): Promise<void> {
    const link = await this.verifiedSubsessionLinkFromOpenedChild(session);
    if (link === undefined) return;
    await this.registerVerifiedSubsession(link);
  }

  private verifiedSubsessionLinkFromOpenedChild(
    session: PiAgentSession
  ): Promise<TrackedSubsessionLink | undefined> {
    return verifiedTrackedSubsessionLink(this.sessionManager, {
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
      sessionManager: session.sessionManager,
      cwd: session.sessionManager.getCwd(),
    });
  }

  private async getOrOpenTrackedSubsession(
    sessionId: string
  ): Promise<PiAgentSession> {
    this.assertServiceAcceptingOpen();
    this.assertArchiveInactive(sessionId);
    const link = this.subsessionLinks.get(sessionId);
    if (link === undefined) throw new Error("Session not found");

    const active = this.activeChildForSubsessionLink(link);
    if (active !== undefined) return active.runtime.session;

    const childSessionFile = link.childSessionFile;
    if (childSessionFile === undefined) throw new Error("Session not found");
    const ref = link.cwd === undefined ? sessionId : { id: sessionId, cwd: link.cwd };
    const lookupKey = this.sessionOpenReservationKey(ref, "lookup");
    const shared = this.pendingSessionOpens.get(lookupKey);
    if (shared !== undefined) {
      const opened = await this.reserveSessionOpenValidation(sessionId, () =>
        this.validateTrackedSessionOpen(
          link,
          sessionId,
          childSessionFile,
          shared.promise
        )
      );
      return opened.runtime.session;
    }
    const opened = await this.reserveSessionOpen(ref, "lookup", async (admission) => {
      const header = await readSessionHeaderSummary(childSessionFile);
      this.assertArchiveInactive(sessionId);
      if (
        header?.id !== sessionId ||
        (link.parentSessionFile !== undefined &&
          (header.parentSession === undefined ||
            !sessionPathsEqual(header.parentSession, link.parentSessionFile)))
      )
        throw new Error("Session not found");
      const listed = link.cwd === undefined
        ? (await this.sessionManager.listAll?.()) ?? []
        : await this.sessionManager.list(link.cwd);
      this.assertArchiveInactive(sessionId);
      const match = listed.find((session) =>
        session.id === sessionId && sessionPathsEqual(session.path, childSessionFile)
      );
      const cwd = link.cwd ?? match?.cwd ?? header.cwd;
      if (cwd === undefined) throw new Error("Session not found");
      return this.openVerifiedSession(sessionId, cwd, childSessionFile, admission);
    });
    return opened.runtime.session;
  }

  private async subsessionSummaryFields(
    childSessionId: string
  ): Promise<{ cwd: string; status: SubsessionStatus }> {
    const link = this.subsessionLinks.get(childSessionId);
    const active =
      link === undefined ? undefined : this.activeChildForSubsessionLink(link);
    if (active !== undefined) {
      return {
        cwd: active.runtime.cwd,
        status: this.subsessionStatus(active.runtime.session),
      };
    }
    if (
      link?.childSessionFile !== undefined &&
      (await sessionFileHeaderMatches(link.childSessionFile, {
        sessionId: childSessionId,
        parentSessionFile: link.parentSessionFile,
      }))
    ) {
      return { cwd: link.cwd ?? "", status: "idle" };
    }
    if (link?.cwd !== undefined) return { cwd: link.cwd, status: "unknown" };
    return { cwd: "", status: "unknown" };
  }

  private subsessionStatus(session: PiAgentSession): SubsessionStatus {
    if (this.hasActiveWork(session)) return "working";
    if (this.activities.get(session.sessionId)?.phase === "error")
      return "error";
    return "idle";
  }

  private workingSubsessionIds(parentSessionId: string): string[] {
    const childIds = this.subsessionChildren.get(parentSessionId);
    if (childIds === undefined) return [];
    return [...childIds].filter((childId) => {
      const link = this.subsessionLinks.get(childId);
      const active =
        link === undefined
          ? undefined
          : this.activeChildForSubsessionLink(link);
      return active !== undefined && this.hasActiveWork(active.runtime.session);
    });
  }

  /**
   * Drive parent notifications from a tracked child's status. Arms a pending
   * notification while the child is working, and when it stops fires a single
   * follow-up message to the parent via {@link prompt} (which queues if the
   * parent is busy and delivers immediately when it is idle).
   */
  private updateSubsessionTracking(session: PiAgentSession): void {
    const link = this.subsessionLinkForActiveChild(session);
    if (link === undefined) return;
    const childId = link.childSessionId;
    if (this.hasActiveWork(session)) {
      this.subsessionNotifyArmed.set(childId, true);
      return;
    }
    if (this.subsessionNotifyArmed.get(childId) !== true) return;
    this.subsessionNotifyArmed.set(childId, false);
    const status: SubsessionStatus =
      this.activities.get(childId)?.phase === "error" ? "error" : "idle";
    const finalText = finalAssistantText(historyMessages(session));
    const outputSection = formatSubsessionNotificationOutput(
      childId,
      finalText
    );
    const workingIds = this.workingSubsessionIds(link.parentSessionId);
    const next =
      workingIds.length === 0
        ? "No other tracked subsessions are working."
        : `Still working: ${workingIds.join(
            ", "
          )}. Continue working, or call yield_to_subsessions alone and last at the next join point. Further completion notices arrive automatically; do not poll.`;
    const text = `Subsession ${childId} stopped working (${status}).\n${next}\n\n${outputSection}`;
    void this.notifyParentOfSubsession(link.parentSessionId, childId, text);
  }

  private async getOrOpenParentForSubsession(
    parentSessionId: string,
    childSessionId: string
  ): Promise<PiAgentSession> {
    this.assertServiceAcceptingOpen();
    this.assertArchiveInactive(parentSessionId);
    const link = this.subsessionLinks.get(childSessionId);
    if (link?.parentSessionId !== parentSessionId)
      throw new Error(
        `Parent session ${parentSessionId} is not available for subsession notification`
      );

    const active = this.activeParentForSubsessionLink(link);
    if (active !== undefined) return active.runtime.session;

    const parentSessionFile = link.parentSessionFile;
    if (parentSessionFile === undefined)
      throw new Error(
        `Parent session ${parentSessionId} is not available for subsession notification`
      );
    const lookupKey = this.sessionOpenReservationKey(parentSessionId, "lookup");
    const shared = this.pendingSessionOpens.get(lookupKey);
    if (shared !== undefined) {
      const opened = await this.reserveSessionOpenValidation(parentSessionId, () =>
        this.validateParentSessionOpen(parentSessionId, parentSessionFile, shared.promise)
      );
      return opened.runtime.session;
    }
    const opened = await this.reserveSessionOpen(parentSessionId, "lookup", async (admission) => {
      const header = await readSessionHeaderSummary(parentSessionFile);
      this.assertArchiveInactive(parentSessionId);
      if (header?.id !== parentSessionId)
        throw new Error(
          `Parent session ${parentSessionId} is not available for subsession notification`
        );
      const listed = (await this.sessionManager.listAll?.()) ?? [];
      this.assertArchiveInactive(parentSessionId);
      const match = listed.find((session) =>
        session.id === parentSessionId && sessionPathsEqual(session.path, parentSessionFile)
      );
      const cwd = match?.cwd ?? header.cwd;
      if (cwd === undefined)
        throw new Error(
          `Parent session ${parentSessionId} is not available for subsession notification`
        );
      return this.openVerifiedSession(parentSessionId, cwd, parentSessionFile, admission);
    });
    return opened.runtime.session;
  }

  /**
   * Deliver a subsession-completion notice to the parent as a system-authored
   * custom message rather than a user message, so it is not attributed to the
   * human in the transcript. It still wakes an idle parent (`triggerTurn`) and
   * queues behind in-flight work (`deliverAs: "followUp"`), preserving the
   * established "queue if busy, send and act if idle" behavior.
   */
  private async notifyParentOfSubsession(
    parentId: string,
    childId: string,
    text: string
  ): Promise<void> {
    try {
      const session = await this.getOrOpenParentForSubsession(
        parentId,
        childId
      );
      if (this.treeNavigations.has(session)) {
        const pending = this.deferredSubsessionNotifications.get(session) ?? [];
        pending.push({ parentId, childId, text });
        this.deferredSubsessionNotifications.set(session, pending);
        return;
      }
      await this.deliverSubsessionNotification(session, {
        parentId,
        childId,
        text,
      });
    } catch (error: unknown) {
      this.logSubsessionNotificationFailure(parentId, childId, error);
    }
  }

  private async deliverSubsessionNotification(
    session: PiAgentSession,
    notification: DeferredSubsessionNotification
  ): Promise<void> {
    await this.runSessionEntryMutation(
      session,
      "deliver a subsession notification",
      () => {
        const blocked =
          this.modelPolicyBlockedReason(session) !== undefined ||
          this.isModelPolicyMutationActive(session);
        return session.sendCustomMessage(
          {
            customType: SUBSESSION_NOTIFICATION_CUSTOM_TYPE,
            content: notification.text,
            display: true,
            details: { sessionId: notification.childId },
          },
          { triggerTurn: !blocked, deliverAs: "followUp" }
        );
      }
    );
    this.publishStatus(session);
  }

  private logSubsessionNotificationFailure(
    parentId: string,
    childId: string,
    error: unknown
  ): void {
    this.logger.info(
      {
        parentSessionId: parentId,
        sessionId: childId,
        error: error instanceof Error ? error.message : String(error),
      },
      "failed to notify parent of subsession completion"
    );
  }

  async exportHistory(ref: PiSessionLookup): Promise<string> {
    return exportSessionHistoryHtml(await this.sessionFileForHistory(ref));
  }

  async messages(
    ref: PiSessionLookup,
    page?: { before?: number; limit?: number }
  ): Promise<unknown[] | ClientMessagePage> {
    const session = await this.getOrOpen(ref);
    return pageMessagesAtSafeBoundary(historyMessages(session), page);
  }

  async status(ref: PiSessionLookup): Promise<ClientSessionStatus> {
    return this.statusFromSession(await this.getOrOpen(ref));
  }

  async modelPolicy(ref: PiSessionLookup): Promise<SessionModelPolicyResponse> {
    const session = await this.getOrOpen(ref);
    const inspection = this.inspectAndCacheSessionModelPolicy(session);
    return {
      contractVersion: 1,
      ...(inspection.kind === "invalid" ? {} : { policy: inspection.policy }),
      session: this.statusFromSession(session),
    };
  }

  async rememberCurrentModelPolicy(
    ref: PiSessionLookup
  ): Promise<StarterModelPolicyPreference> {
    return this.rememberCurrentModelPolicyCommand.remember(ref);
  }

  /**
   * The only interface that changes a session's Exact/Tiered policy. Applies one
   * complete transition atomically and publishes a single confirmed status; a
   * corrupt newest entry is repaired only by the explicit update supplied here,
   * never executed as a silent fallback. A transition that fails after the plan
   * is resolved publishes one error/blocked status before the route error, so
   * other clients learn the session refused the change.
   */
  async setModelPolicy(
    ref: PiSessionLookup,
    update: SessionModelPolicyUpdate
  ): Promise<SessionModelPolicyResponse> {
    const action = "change the session model policy";
    const session = (await this.getWritableActive(ref)).runtime.session;
    this.assertModelPolicyMutationIdle(session, action);
    const inspection = this.inspectAndCacheSessionModelPolicy(session);
    // A malformed newest entry contributes only a starting exact branch for the
    // new explicit entry; it is never treated as an executable current policy.
    const current =
      inspection.kind === "invalid" ? inspection.fallback : inspection.policy;
    const policy = await this.applySessionModelPolicy(
      session,
      current,
      update,
      {
        action,
        onTransitionFailure: (reason) => {
          this.publishModelPolicyTransitionFailure(session, reason);
        },
      }
    );
    if (policy === undefined) return this.modelPolicyResponseFromSession(session);
    const resolved = this.exactSelectionFromSession(session);
    this.publishActivity(
      session,
      `model policy: ${policy.mode}`,
      "idle",
      policy.mode === "tiered" ? policy.tier : resolved.model.id
    );
    this.publishStatus(session);
    return this.modelPolicy(ref);
  }

  private modelPolicyResponseFromSession(
    session: PiAgentSession
  ): SessionModelPolicyResponse {
    const inspection = this.modelPolicyInspections.get(session);
    return {
      contractVersion: 1,
      ...(inspection === undefined || inspection.kind === "invalid"
        ? {}
        : { policy: inspection.policy }),
      session: this.statusFromSession(session),
    };
  }

  async systemPrompt(ref: PiSessionLookup): Promise<ClientSessionSystemPrompt> {
    const systemPrompt = (await this.getOrOpen(ref)).state.systemPrompt;
    return systemPrompt === undefined ? {} : { systemPrompt };
  }

  /**
   * Extension-owned entries for one session, oldest first.
   *
   * These are Pi `custom` entries: state written by an extension and deliberately excluded from
   * the model context. They are read from the session branch rather than from the conversation
   * projection, because the projection is chat content and these entries are not chat content.
   */
  async extensionEntries(ref: PiSessionLookup): Promise<ClientSessionExtensionEntriesResponse> {
    const session = await this.getOrOpen(ref);
    // Single consistent tick, like `streamSnapshot`: the watermark is read before the branch so
    // an entry appended after it is published with a higher seq and is replayed by the client,
    // while an entry already in the branch can only be replayed into an idempotent replacement.
    const seq = this.events.currentSeq(session.sessionId);
    // Ordering between reads is a separate fact from the event watermark: the branch can change
    // without publishing an event, so two reads can share a `seq`. This counter keeps increasing
    // for the service lifetime, so reopening a stopped session cannot hand a client a read that
    // looks older than what it already applied.
    this.extensionReadRevision += 1;
    const readRevision = this.extensionReadRevision;
    return { entries: sessionExtensionEntriesFromBranch(session.sessionManager.getBranch()), seq, readRevision };
  }

  async sessionLocator(ref: PiSessionLookup): Promise<SessionLocatorResponse> {
    const session = await this.getOrOpen(ref);
    if (session.sessionId !== sessionIdFromLookup(ref)) throw new SessionIdentityMismatchError();
    return {
      contractVersion: 1,
      sessionId: session.sessionId,
      cwd: session.sessionManager.getCwd(),
    };
  }

  async sessionLinks(ref: PiSessionLookup, signal?: AbortSignal): Promise<SessionLinksResponse> {
    const session = await this.getOrOpen(ref);
    if (session.sessionId !== sessionIdFromLookup(ref)) throw new SessionIdentityMismatchError();
    const seq = this.events.currentSeq(session.sessionId);
    this.sessionLinksReadRevision += 1;
    const readRevision = this.sessionLinksReadRevision;
    const messages = historyMessages(session);
    const messageCount = messages.length;

    throwIfSessionLinkScanAborted(signal);
    const deadline = this.now().getTime() + SESSION_LINK_SCAN_WALL_BUDGET_MS;
    const encoder = new TextEncoder();
    const linksByIdentity = new Map<string, SessionLinkRecord>();
    let totalBytes = 0;
    let truncated = false;
    let oldestScannedIndex = -1;
    let scanStopped = false;
    let workSinceYield = 0;

    for (let messageIndex = messageCount - 1; messageIndex >= 0; messageIndex -= 1) {
      oldestScannedIndex = messageIndex;
      if (sessionLinkScanExpired(this.now, deadline)) {
        truncated = true;
        break;
      }
      throwIfSessionLinkScanAborted(signal);

      const parts = projectVisibleParts(messages[messageIndex]);
      let messageBytes = 0;
      let messageStopped = false;
      const partLimit = Math.min(parts.length, SESSION_LINK_PART_LIMIT);
      const assistantTextParts: string[] = [];
      let assistantTextLength = 0;
      const evidenceCandidates: SessionLinkEvidenceCandidate[] = [];

      for (let partIndex = 0; partIndex < partLimit; partIndex += 1) {
        if (sessionLinkScanExpired(this.now, deadline)) {
          truncated = true;
          scanStopped = true;
          break;
        }
        throwIfSessionLinkScanAborted(signal);

        const part = parts[partIndex];
        if (part === undefined) continue;
        const remainingMessageBytes = SESSION_LINK_MESSAGE_BYTE_LIMIT - messageBytes;
        const remainingTotalBytes = SESSION_LINK_TOTAL_BYTE_LIMIT - totalBytes;
        if (remainingMessageBytes <= 0) {
          truncated = true;
          break;
        }
        if (remainingTotalBytes <= 0) {
          truncated = true;
          scanStopped = true;
          break;
        }

        const byteAllowance = Math.min(remainingMessageBytes, remainingTotalBytes);
        const limited = limitSessionLinkText(part.text, byteAllowance, encoder);
        const text = limited.text;
        const textBytes = encoder.encode(text).byteLength;
        messageBytes += textBytes;
        totalBytes += textBytes;
        const assistantTextOffset = assistantTextParts.length === 0 ? 0 : assistantTextLength + 1;
        if (part.source.kind === "assistant") {
          assistantTextParts.push(text);
          assistantTextLength = assistantTextOffset + text.length;
        }
        const matches = extractSessionLinks(text);
        const matchLimit = Math.min(matches.length, SESSION_LINK_MATCH_LIMIT);

        for (let matchIndex = 0; matchIndex < matchLimit; matchIndex += 1) {
          workSinceYield += 1;
          if (workSinceYield >= SESSION_LINK_SCAN_YIELD_WORK) {
            workSinceYield = 0;
            await yieldSessionLinkScan(signal);
          }
          const match = matches[matchIndex];
          if (match === undefined) continue;
          const canonical = canonicalSessionLinkTarget(match.target);
          if (canonical === undefined) continue;

          const ordinal = { message: messageIndex, part: partIndex, match: matchIndex };
          const existing = linksByIdentity.get(canonical.identity);
          if (existing === undefined) {
            if (linksByIdentity.size >= SESSION_LINK_ROW_LIMIT) {
              truncated = true;
              scanStopped = true;
              break;
            }
            const record: SessionLinkRecord = {
              id: createHash("sha256").update(canonical.identity).digest("hex"),
              target: canonical.target,
              kind: canonical.kind,
              occurrences: 1,
              firstOrdinal: ordinal,
              lastOrdinal: ordinal,
              sessionId: session.sessionId,
              source: sessionLinkSource(part.source, part.toolName),
              ...(match.label === undefined ? {} : { label: match.label }),
            };
            linksByIdentity.set(canonical.identity, record);
          } else {
            existing.occurrences += 1;
            if (compareSessionLinkOrdinal(ordinal, existing.firstOrdinal) < 0) existing.firstOrdinal = ordinal;
            if (compareSessionLinkOrdinal(ordinal, existing.lastOrdinal) > 0) {
              existing.lastOrdinal = ordinal;
              existing.target = canonical.target;
              existing.kind = canonical.kind;
              existing.source = sessionLinkSource(part.source, part.toolName);
              if (match.label === undefined) delete existing.label;
              else existing.label = match.label;
            }
          }

          if (part.source.kind === "assistant") {
            evidenceCandidates.push({
              identity: canonical.identity,
              path: canonical.path,
              matchStart: assistantTextOffset + match.start,
              ordinal,
            });
          }
        }

        if (scanStopped) break;
        const lastMatch = matches.at(-1);
        const sourceTruncatedMatches = matches.length === SESSION_LINK_MATCH_LIMIT
          && lastMatch !== undefined
          && extractSessionLinks(text.slice(lastMatch.end)).length > 0;
        if (sourceTruncatedMatches) truncated = true;
        if (limited.truncated) {
          truncated = true;
          if (remainingTotalBytes <= remainingMessageBytes) scanStopped = true;
          else messageStopped = true;
        }
        if (sourceTruncatedMatches) {
          workSinceYield += 1;
          if (workSinceYield >= SESSION_LINK_SCAN_YIELD_WORK) {
            workSinceYield = 0;
            await yieldSessionLinkScan(signal);
          }
        }
        if (scanStopped || messageStopped) break;

        workSinceYield += 1;
        if (workSinceYield >= SESSION_LINK_SCAN_YIELD_WORK) {
          workSinceYield = 0;
          await yieldSessionLinkScan(signal);
        }
      }

      if (parts.length > SESSION_LINK_PART_LIMIT) truncated = true;
      const assistantText = assistantTextParts.join("\n");
      for (const candidate of evidenceCandidates) {
        const verification = sessionLinkVerification(candidate.path, assistantText, candidate.matchStart, candidate.ordinal);
        if (verification === undefined) continue;
        const record = linksByIdentity.get(candidate.identity);
        if (record !== undefined && (record.verification === undefined || compareSessionLinkOrdinal(verification.ordinal, record.verification.ordinal) > 0)) {
          record.verification = verification;
        }
      }

      if (scanStopped) break;
      await yieldSessionLinkScan(signal);
    }

    throwIfSessionLinkScanAborted(signal);
    const links = [...linksByIdentity.values()].sort((left, right) =>
      compareSessionLinkOrdinal(left.lastOrdinal, right.lastOrdinal)
      || left.id.localeCompare(right.id),
    );
    return {
      contractVersion: 1,
      sessionId: session.sessionId,
      cwd: session.sessionManager.getCwd(),
      seq,
      readRevision,
      messageCount,
      links,
      truncated,
      oldestScannedIndex,
    };
  }

  /**
   * Join-time snapshot of the in-flight assistant stream. The `seq` watermark and
   * the partial are read together in one synchronous tick (no await between the
   * `currentSeq` read and the `state.streamingMessage` read) so a joining client
   * can seed the partial and then apply only buffered live events with
   * `seq > snapshot.seq`. The partial is browser-projected to strip thinking
   * signatures; it is `null` when no assistant message is mid-stream.
   */
  async streamSnapshot(ref: PiSessionLookup): Promise<SessionStreamSnapshot> {
    const session = await this.getOrOpen(ref);
    // Single consistent tick: capture the watermark and the partial together so
    // the seq matches the partial the client seeds against.
    const seq = this.events.currentSeq(session.sessionId);
    const streamingMessage = session.state.streamingMessage;
    const partial =
      streamingMessage === undefined || streamingMessage === null
        ? null
        : projectBrowserMessage(streamingMessage);
    return { seq, partial };
  }

  async availableModels(ref: PiSessionLookup): Promise<ClientSessionModel[]> {
    const session = await this.getOrOpen(ref);
    await session.modelRuntime.refresh({ allowNetwork: false });
    const models =
      session.scopedModels.length > 0
        ? session.scopedModels.map((scoped) => scoped.model)
        : session.modelRuntime.getAvailableSnapshot();
    return models.map(modelToClientModel);
  }

  async setModel(
    ref: PiSessionLookup,
    provider: string,
    modelId: string
  ): Promise<ClientSessionStatus> {
    const session = (await this.getWritableActive(ref)).runtime.session;
    const currentPolicy = this.assertExactModelPolicyMutationAllowed(
      session,
      "change models"
    );
    await session.modelRuntime.refresh({ allowNetwork: false });
    this.assertModelPolicyMutationIdle(session, "change models");
    const candidates =
      session.scopedModels.length > 0
        ? session.scopedModels.map((scoped) => scoped.model)
        : session.modelRuntime.getAvailableSnapshot();
    const model =
      candidates.find(
        (candidate) =>
          candidate.provider === provider && candidate.id === modelId
      ) ?? session.modelRuntime.getModel(provider, modelId);
    if (model === undefined)
      throw new Error(`Model not found: ${provider}/${modelId}`);
    const changed = await this.runExactModelPolicyMutation(
      session,
      "change models",
      currentPolicy,
      () => session.setModel(model).then(() => true)
    );
    if (changed === undefined) return this.statusFromSession(session);
    this.publishActivity(session, `model: ${model.id}`, "idle", model.provider);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async cycleModel(
    ref: PiSessionLookup,
    direction: "forward" | "backward"
  ): Promise<ClientSessionStatus> {
    const session = (await this.getWritableActive(ref)).runtime.session;
    const currentPolicy = this.assertExactModelPolicyMutationAllowed(
      session,
      "change models"
    );
    const result = await this.runExactModelPolicyMutation(
      session,
      "change models",
      currentPolicy,
      async () => {
        const cycled = await session.cycleModel(direction);
        if (cycled === undefined) {
          throw new Error(
            session.scopedModels.length > 0
              ? "Only one model in scope"
              : "Only one model available"
          );
        }
        return cycled;
      }
    );
    if (result === undefined) return this.statusFromSession(session);
    this.publishActivity(
      session,
      `model: ${result.model.id}`,
      "idle",
      result.model.provider
    );
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async availableThinkingLevels(
    ref: PiSessionLookup
  ): Promise<ClientThinkingLevel[]> {
    const session = await this.getOrOpen(ref);
    return session.getAvailableThinkingLevels();
  }

  async setThinkingLevel(
    ref: PiSessionLookup,
    level: string
  ): Promise<ClientSessionStatus> {
    const session = (await this.getWritableActive(ref)).runtime.session;
    const currentPolicy = this.assertExactModelPolicyMutationAllowed(
      session,
      "change the thinking level"
    );
    // pi owns the valid set; validate against the session's live levels rather
    // than a hardcoded union so this stays correct if pi changes the set.
    const available = session.getAvailableThinkingLevels();
    const match = available.find((candidate) => candidate === level);
    if (match === undefined)
      throw new Error(`Invalid thinking level: ${level}`);
    const changed = await this.runExactModelPolicyMutation(
      session,
      "change the thinking level",
      currentPolicy,
      () => {
        session.setThinkingLevel(match);
        return Promise.resolve(true);
      }
    );
    if (changed === undefined) return this.statusFromSession(session);
    this.publishActivity(session, `thinking: ${session.thinkingLevel}`, "idle");
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async cycleThinkingLevel(ref: PiSessionLookup): Promise<ClientSessionStatus> {
    const session = (await this.getWritableActive(ref)).runtime.session;
    const currentPolicy = this.assertExactModelPolicyMutationAllowed(
      session,
      "change the thinking level"
    );
    const level = await this.runExactModelPolicyMutation(
      session,
      "change the thinking level",
      currentPolicy,
      () => {
        const cycled = session.cycleThinkingLevel();
        if (cycled === undefined)
          throw new Error("Current model does not support thinking");
        return Promise.resolve(cycled);
      }
    );
    if (level === undefined) return this.statusFromSession(session);
    this.publishActivity(session, `thinking: ${level}`, "idle");
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async commands(ref: PiSessionLookup): Promise<ClientCommand[]> {
    const session = await this.getOrOpen(ref);
    const commands: ClientCommand[] = [...BUILTIN_COMMANDS];
    for (const command of session.extensionRunner.getRegisteredCommands()) {
      commands.push({
        name: command.invocationName,
        ...(command.description === undefined
          ? {}
          : { description: command.description }),
        source: "extension",
      });
    }
    for (const template of session.promptTemplates) {
      commands.push({
        name: template.name,
        ...(template.description === undefined
          ? {}
          : { description: template.description }),
        source: "prompt",
      });
    }
    for (const skill of session.resourceLoader.getSkills().skills) {
      const skillResource = skillResourceFromCurrentMetadata(skill);
      commands.push({
        name: `skill:${skill.name}`,
        ...(skill.description === undefined
          ? {}
          : { description: skill.description }),
        source: "skill",
        ...(skillResource === undefined ? {} : { skillResource }),
      });
    }
    return commands.sort((a, b) => a.name.localeCompare(b.name));
  }

  async prompt(
    ref: PiSessionLookup,
    text: unknown,
    streamingBehavior?: unknown,
    attachments?: unknown,
    options?: { echoUserMessage?: boolean }
  ): Promise<void> {
    const promptText = requirePromptText(text);
    // Command-forwarded prompts (e.g. /skill:*) are expanded by the agent, which
    // streams the canonical message back. The client doesn't render the raw
    // command text, so the server must not echo it either, or it would show up
    // as a transient line that vanishes on reload.
    const echoUserMessage = options?.echoUserMessage !== false;
    const requestedBehavior = parsePromptStreamingBehavior(streamingBehavior);
    const parsedAttachments = parsePromptAttachments(attachments, {
      enforceInlineSizeLimit: false,
    });
    const images = (await attachmentsToInlineImages(parsedAttachments)).map(
      (entry) => entry.image
    );
    const session = (await this.getWritableActive(ref)).runtime.session;
    this.assertTreeNavigationInactive(session, "send a prompt");
    this.assertPromptModelPolicyAllowed(session);
    this.maybeGenerateSessionName(session, promptText);
    const isQueued = session.isStreaming || session.isCompacting;
    const behavior = isQueued ? requestedBehavior ?? "followUp" : undefined;
    if (
      isQueued &&
      images.length === 0 &&
      this.hasQueuedMessageText(session, promptText)
    ) {
      this.publishActivity(
        session,
        "duplicate queued message ignored",
        "active"
      );
      this.publishStatus(session);
      return;
    }
    if (session.isCompacting) {
      this.enqueuePromptDuringCompaction(
        session,
        promptText,
        behavior ?? "followUp",
        images,
        echoUserMessage
      );
      return;
    }
    if (this.isModelPolicyMutationActive(session)) {
      this.retainPromptDuringModelPolicyMutation(
        session,
        promptText,
        behavior ?? "followUp",
        images,
        echoUserMessage
      );
      return;
    }
    void this.submitPrompt(
      session,
      promptText,
      behavior,
      images,
      echoUserMessage
    );
  }

  private submitPrompt(
    session: PiAgentSession,
    text: string,
    behavior: QueuedPromptKind | undefined,
    images: ImageContent[] = [],
    echoUserMessage = true
  ): Promise<void> {
    // A policy transition may have opened while this prompt waited in the
    // compaction queue. The runtime tuple is transient until the transition
    // persists, so retain the input instead of reaching Pi with a partial pair.
    if (this.isModelPolicyMutationActive(session)) {
      this.retainPromptDuringModelPolicyMutation(
        session,
        text,
        behavior ?? "followUp",
        images,
        echoUserMessage,
        "front"
      );
      return Promise.resolve();
    }
    // Re-check before any activity publication or provider call: a prompt held
    // in the compaction queue may have waited while the policy entry changed.
    try {
      this.assertPromptModelPolicyAllowed(session);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.publishActivity(session, "error", "error", message);
      this.events.publish(session.sessionId, {
        type: "session.error",
        message,
      });
      return Promise.resolve();
    }
    this.publishActivity(
      session,
      behavior === "steer"
        ? "steering queued"
        : behavior === "followUp"
        ? "message queued"
        : "prompt accepted",
      "active"
    );
    if (behavior === undefined && echoUserMessage)
      this.events.publish(session.sessionId, {
        type: "message.append",
        message: userMessage(text, images),
      });
    const promptOptions = buildPromptOptions(behavior, images);
    const promptPromise = this.runSessionEntryMutation(
      session,
      "send a prompt",
      () => session.prompt(text, promptOptions)
    ).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.publishActivity(session, "error", "error", message);
      this.events.publish(session.sessionId, {
        type: "session.error",
        message,
      });
    });
    void promptPromise;
    return promptPromise;
  }

  private enqueuePromptDuringCompaction(
    session: PiAgentSession,
    text: string,
    kind: QueuedPromptKind,
    images: ImageContent[] = [],
    echoUserMessage = true
  ): void {
    const queue = this.compactionPromptQueues.get(session.sessionId) ?? [];
    queue.push({
      kind,
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(echoUserMessage ? {} : { echoUserMessage: false }),
    });
    this.compactionPromptQueues.set(session.sessionId, queue);
    this.publishActivity(session, "message queued during compaction", "active");
    this.publishStatus(session);
  }

  /**
   * Hold prompt input for the duration of a policy transition, reusing the
   * existing queue so the post-mutation drain submits it once the confirmed
   * model/thinking pair is persisted. A prompt taken back out of the queue is
   * re-retained at the front so relative order is preserved.
   */
  private retainPromptDuringModelPolicyMutation(
    session: PiAgentSession,
    text: string,
    kind: QueuedPromptKind,
    images: ImageContent[] = [],
    echoUserMessage = true,
    position: "front" | "back" = "back"
  ): void {
    const queue = this.compactionPromptQueues.get(session.sessionId) ?? [];
    const queued: QueuedPrompt = {
      kind,
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(echoUserMessage ? {} : { echoUserMessage: false }),
    };
    if (position === "front") queue.unshift(queued);
    else queue.push(queued);
    this.compactionPromptQueues.set(session.sessionId, queue);
    this.publishActivity(
      session,
      "message queued during model policy change",
      "active"
    );
    this.publishStatus(session);
  }

  async saveAttachments(
    ref: PiSessionLookup,
    attachments: unknown,
    folder?: string
  ): Promise<SavedPromptAttachment[]> {
    const parsed = parsePromptAttachments(attachments, {
      enforceInlineSizeLimit: false,
      allowFileAttachments: true,
    });
    if (parsed.length === 0) return [];
    const active = await this.getWritableActive(ref);
    return saveAttachmentsToWorkspace(
      active.runtime.cwd,
      parsed,
      folder === undefined ? {} : { folder }
    );
  }

  async shell(ref: PiSessionLookup, text: string): Promise<void> {
    const active = await this.getWritableActive(ref);
    const { session } = active.runtime;
    this.assertTreeNavigationInactive(session, "run a shell command");
    const isExcluded = text.startsWith("!!");
    const command = (isExcluded ? text.slice(2) : text.slice(1)).trim();
    if (!command) throw new Error("Usage: !<shell command>");
    if (session.isBashRunning)
      throw new Error("A bash command is already running");

    this.publishActivity(session, "running bash", "active", command);
    this.events.publish(session.sessionId, {
      type: "shell.start",
      command,
      excludeFromContext: isExcluded,
    });
    void this.runSessionEntryMutation(session, "run a shell command", () =>
      session.executeBash(
        command,
        (chunk) => {
          this.events.publish(session.sessionId, {
            type: "shell.chunk",
            chunk,
          });
          this.publishActivity(session, "running bash", "active", command);
          this.publishStatus(session);
        },
        { excludeFromContext: isExcluded }
      )
    )
      .then((result) => {
        this.events.publish(session.sessionId, {
          type: "shell.end",
          output: result.output,
          ...(result.exitCode === undefined
            ? {}
            : { exitCode: result.exitCode }),
          cancelled: result.cancelled,
          truncated: result.truncated,
          ...(result.fullOutputPath === undefined
            ? {}
            : { fullOutputPath: result.fullOutputPath }),
        });
        this.publishActivity(
          session,
          "bash complete",
          result.exitCode === 0 ? "idle" : "error",
          command
        );
        this.publishStatus(session);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.events.publish(session.sessionId, {
          type: "shell.end",
          output: message,
          isError: true,
        });
        this.events.publish(session.sessionId, {
          type: "session.error",
          message,
        });
        this.publishActivity(session, "bash failed", "error", message);
        this.publishStatus(session);
      });
  }

  async runCommand(
    ref: PiSessionLookup,
    text: string
  ): Promise<ClientCommandResult> {
    const active = await this.getWritableActive(ref);
    return this.commandService.run(active.runtime.session.sessionId, text);
  }

  async respondToCommand(
    ref: PiSessionLookup,
    requestId: string,
    value: string
  ): Promise<ClientCommandResult> {
    const active = await this.getWritableActive(ref);
    return this.commandService.respond(
      active.runtime.session.sessionId,
      requestId,
      value
    );
  }

  async navigateTree(
    ref: PiSessionLookup,
    request: ClientSessionTreeNavigateRequest
  ): Promise<ClientSessionTreeNavigateResult> {
    if (request.targetId.trim() === "")
      throw new Error("Session tree target is required");
    return this.navigateToTreeEntry(
      ref,
      request.targetId,
      sessionTreeNavigationOptions(request),
      request.expectedLeafId
    );
  }

  async editFromHere(
    ref: PiSessionLookup,
    targetId: string
  ): Promise<ClientSessionTreeNavigateResult> {
    return this.navigateToTreeEntry(ref, targetId, { summarize: false });
  }

  async forkFromHere(
    ref: PiSessionLookup,
    entryId: string
  ): Promise<ClientSessionMessageForkResult> {
    if (entryId.trim() === "")
      throw new Error("Session entry is required for forking");
    if (this.isTreeExclusiveSessionIdentityActive(sessionIdFromLookup(ref))) {
      throw new Error(
        "Stop current session activity before replacing the session"
      );
    }
    const active = await this.getWritableActive(ref);
    const sourceSession = active.runtime.session;
    return this.runTreeExclusiveOperation(
      [
        {
          sessionId: sourceSession.sessionId,
          session: sourceSession,
          runtime: active.runtime,
        },
      ],
      "Stop current session activity before replacing the session",
      () => this.runSessionFork(sourceSession, async (): Promise<ClientSessionMessageForkResult> => {
        const result = await active.runtime.fork(entryId);
        if (result.cancelled) return { cancelled: true };
        const session = clientSessionFromRuntime(active.runtime);
        this.rememberPublishedSession(session);
        this.events.publishGlobal({ type: "session.created", session });
        return { cancelled: false, session };
      })
    );
  }

  private async navigateToTreeEntry(
    ref: PiSessionLookup,
    targetId: string,
    options: PiTreeNavigationOptions,
    expectedLeafId?: string | null
  ): Promise<ClientSessionTreeNavigateResult> {
    if (targetId.trim() === "")
      throw new Error("Session tree target is required");
    if (this.isTreeExclusiveSessionIdentityActive(sessionIdFromLookup(ref))) {
      throw new Error(
        "Stop current session activity before navigating the session tree"
      );
    }
    const session = (await this.getWritableActive(ref)).runtime.session;
    if (typeof session.navigateTree !== "function")
      throw new Error(
        "Session tree navigation is not supported by this Pi runtime"
      );
    if (this.hasActiveWork(session))
      throw new Error(
        "Stop current session activity before navigating the session tree"
      );

    // Acquire synchronously after the active-work check. No leaf-producing work
    // may enter this runtime until Pi's potentially asynchronous summary settles.
    this.treeNavigations.add(session);
    try {
      if (
        expectedLeafId !== undefined &&
        session.sessionManager.getLeafId() !== expectedLeafId
      ) {
        throw new Error(
          "The session changed since /tree was opened. Reopen /tree and try again."
        );
      }

      this.publishActivity(
        session,
        options.summarize ? "summarizing branch" : "navigating session tree",
        "active"
      );
      this.publishStatus(session);
      const result = await session.navigateTree(targetId, options);
      if (result.cancelled) {
        if (this.isCurrentActiveSession(session)) {
          this.publishActivity(
            session,
            result.aborted === true
              ? "branch summary aborted"
              : "tree navigation cancelled",
            "idle"
          );
        }
        return {
          cancelled: true,
          ...(result.aborted === undefined ? {} : { aborted: result.aborted }),
        };
      }

      if (this.isCurrentActiveSession(session))
        this.publishActivity(session, "session tree navigated", "idle");
      return {
        cancelled: false,
        ...(result.editorText === undefined
          ? {}
          : { editorText: result.editorText }),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.isCurrentActiveSession(session)) {
        this.publishActivity(
          session,
          "tree navigation failed",
          "error",
          message
        );
        this.events.publish(session.sessionId, {
          type: "session.error",
          message,
        });
      }
      throw error;
    } finally {
      this.treeNavigations.delete(session);
      if (this.isCurrentActiveSession(session)) {
        this.flushDeferredTreeNavigationWork(session);
        this.publishStatus(session);
      } else {
        this.deferredGeneratedSessionNames.delete(session);
        this.deferredSubsessionNotifications.delete(session);
      }
    }
  }

  private async reloadSessionRuntime(session: PiAgentSession): Promise<void> {
    if (this.hasActiveWork(session))
      throw new Error("Stop current session activity before reloading");
    await this.runTreeExclusiveOperation(
      [{ sessionId: session.sessionId, session }],
      "Stop current session activity before reloading",
      async () => {
        const discoveryReadiness = this.allocateResourceGeneration(session);
        this.publishActivity(session, "reloading resources", "active");
        const priorGeneration =
          this.notificationGenerationBySession.get(session);
        let candidateGeneration: SessionNotificationGeneration | undefined;
        try {
          await session.reload(
            priorGeneration === undefined
              ? undefined
              : {
                  beforeSessionStart: () => {
                    candidateGeneration =
                      this.notificationStore.beginReplacement(
                        priorGeneration,
                        notificationIdentityForSession(session)
                      );
                    this.notificationGenerationBySession.set(
                      session,
                      candidateGeneration
                    );
                    this.replaceSessionNotificationContext(
                      session,
                      candidateGeneration
                    );
                  },
                }
          );
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(
              this.notificationStore.commitReplacement(candidateGeneration)
            );
          }
          this.completeResourceDiscovery(session, discoveryReadiness);
          this.publishActivity(session, "resources reloaded", "idle");
          this.publishStatus(session);
        } catch (error: unknown) {
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(
              this.notificationStore.abortReplacement(
                candidateGeneration,
                "candidate"
              )
            );
            this.notificationGenerationBySession.set(
              session,
              candidateGeneration
            );
          }
          const message =
            error instanceof Error ? error.message : String(error);
          this.publishActivity(session, "reload failed", "error", message);
          this.events.publish(session.sessionId, {
            type: "session.error",
            message,
          });
          this.publishStatus(session);
          throw error;
        }
      }
    );
  }

  async archive(ref: PiSessionLookup): Promise<void> {
    await this.runSessionOrderMutation(async () => {
      const session = await this.getOrOpen(ref);
      if (this.hasActiveWork(session))
        throw new Error("Stop current session activity before archiving");
      await this.runTreeExclusiveOperation(
        [{ sessionId: session.sessionId, session }],
        "Stop current session activity before archiving",
        async () => {
          const archiveInput = await this.archiveInputForSession(session);
          await this.withArchiveMarkers([session.sessionId], async () => {
            if (this.hasArchiveBlockingWork(session))
              throw new Error("Stop current session activity before archiving");
            await this.closeActive(session.sessionId, {
              kind: "clear",
              reason: "archive",
            });
            await this.archiveStoreArchive(archiveInput);
            await this.forgetUnreadSessions([archiveInput]);
          });
        }
      );
    });
  }

  async archiveMany(
    refs: readonly SessionBulkMutationRef[]
  ): Promise<SessionBulkArchiveResponse> {
    return await this.runSessionOrderMutation(async () => {
      const uniqueRefs = uniqueBulkSessionRefs(refs);
      const [archivedRecords, sessionContext] = await Promise.all([
        this.archiveStore.list(),
        this.bulkSessionLookupContext(uniqueRefs),
      ]);
      const failures: SessionBulkFailure[] = [];
      const alreadyArchivedSessionIds: string[] = [];
      const unreadArchivedIdentities: { sessionId: string; cwd: string }[] = [];
      const planItems: BulkArchivePlanItem[] = [];

      for (const ref of uniqueRefs) {
        const archived = findArchivedRecordForBulkRef(archivedRecords, ref);
        if (archived !== undefined) {
          this.publishNotificationMutations(
            this.notificationStore.clearSession(archived.sessionId, "archive")
          );
          alreadyArchivedSessionIds.push(archived.sessionId);
          unreadArchivedIdentities.push(archived);
          continue;
        }

        const active = this.activeForLookup(bulkRefToLookup(ref));
        const listed = findListedSessionForBulkRef(sessionContext, ref);
        const resolvedSessionId =
          active?.runtime.session.sessionId ?? listed?.id ?? ref.id;
        if (active !== undefined && this.hasActiveWork(active.runtime.session)) {
          failures.push({
            sessionId: resolvedSessionId,
            error: "Stop current session activity before archiving",
          });
          continue;
        }

        try {
          if (listed !== undefined) {
            planItems.push({ input: archiveInputFromListEntry(listed) });
          } else if (active !== undefined) {
            planItems.push({
              input: archiveInputFromActiveSession(active.runtime.session),
            });
          } else {
            failures.push({ sessionId: ref.id, error: "Session not found" });
          }
        } catch (error: unknown) {
          failures.push({
            sessionId: resolvedSessionId,
            error: errorMessage(error),
          });
        }
      }

      const readyPlanItems: {
        input: ArchiveSessionInput;
        active?: ActiveSession<PiSessionRuntime>;
      }[] = [];
      for (const item of planItems) {
        const active = this.activeForLookup({
          id: item.input.sessionId,
          cwd: item.input.cwd,
        });
        if (active !== undefined && this.hasActiveWork(active.runtime.session)) {
          failures.push({
            sessionId: item.input.sessionId,
            error: "Stop current session activity before archiving",
          });
          continue;
        }
        readyPlanItems.push(active === undefined ? item : { ...item, active });
      }

      const readyInputs: ArchiveSessionInput[] = [];
      const archivedSessionIds = [...alreadyArchivedSessionIds];
      await this.runTreeExclusiveOperation(
        readyPlanItems.map(({ input, active }) => ({
          sessionId: input.sessionId,
          ...(active === undefined
            ? {}
            : { session: active.runtime.session, runtime: active.runtime }),
        })),
        "Stop current session activity before archiving",
        async () => {
          await this.withArchiveMarkers(
            readyPlanItems.map(({ input }) => input.sessionId),
            async () => {
              for (const item of readyPlanItems) {
                try {
                  const session = this.active.get(item.input.sessionId)?.runtime.session;
                  if (session !== undefined && this.hasArchiveBlockingWork(session))
                    throw new Error("Stop current session activity before archiving");
                  await this.closeActive(item.input.sessionId, {
                    kind: "clear",
                    reason: "archive",
                  });
                  readyInputs.push(item.input);
                } catch (error: unknown) {
                  failures.push({
                    sessionId: item.input.sessionId,
                    error: errorMessage(error),
                  });
                }
              }

              try {
                const archived = await this.archiveStoreArchiveMany(readyInputs);
                archivedSessionIds.push(
                  ...archived.map((record) => record.sessionId)
                );
                unreadArchivedIdentities.push(...archived);
              } catch (error: unknown) {
                for (const input of readyInputs)
                  failures.push({
                    sessionId: input.sessionId,
                    error: errorMessage(error),
                  });
              }
              await this.forgetUnreadSessions(unreadArchivedIdentities);
            }
          );
        }
      );

      return {
        archived: true,
        archivedSessionIds: uniqueStrings(archivedSessionIds),
        failures,
        generatedAt: new Date().toISOString(),
      };
    });
  }

  async archiveTree(
    ref: PiSessionLookup
  ): Promise<ClientArchiveSessionsResponse> {
    return await this.runSessionOrderMutation(async () => {
      const session = await this.getOrOpen(ref);
      const catalog = await this.workspaceArchiveCandidates(
        session.sessionManager.getCwd()
      );
      const root =
        findArchiveCandidateByIdOrPrefix(catalog, session.sessionId) ??
        archiveCandidateFromActiveSession(session, false);
      const plan = planSessionArchiveTree(root, catalog);
      const busy = plan.targets
        .map((target) => target.activeSession)
        .find((target) => target !== undefined && this.hasActiveWork(target));
      if (busy !== undefined)
        throw new Error(
          `Stop current session activity before archiving ${sessionDisplayName(
            busy
          )}`
        );

      const archiveInputs = plan.unarchivedTargets.map((target) =>
        archiveInputFromCandidate(target)
      );
      await this.runTreeExclusiveOperation(
        plan.unarchivedTargets.map((target) => ({
          sessionId: target.id,
          ...(target.activeSession === undefined
            ? {}
            : { session: target.activeSession }),
        })),
        `Stop current session activity before archiving ${sessionDisplayName(
          session
        )}`,
        async () => {
          await this.withArchiveMarkers(
            archiveInputs.map((input) => input.sessionId),
            async () => {
              for (const target of plan.targets) {
                if (target.archived)
                  this.publishNotificationMutations(
                    this.notificationStore.clearSession(target.id, "archive")
                  );
              }
              for (const input of archiveInputs) {
                const active = this.active.get(input.sessionId)?.runtime.session;
                if (active !== undefined && this.hasArchiveBlockingWork(active))
                  throw new Error(
                    `Stop current session activity before archiving ${sessionDisplayName(active)}`
                  );
                await this.closeActive(input.sessionId, {
                  kind: "clear",
                  reason: "archive",
                });
              }
              await this.archiveStoreArchiveMany(archiveInputs);
              await this.forgetUnreadSessions(
                plan.targets.map((target) => ({ sessionId: target.id, cwd: target.cwd }))
              );
            }
          );
        }
      );

      return {
        archived: true,
        sessionIds: archiveInputs.map((input) => input.sessionId),
        archivedCount: archiveInputs.length,
        skippedAlreadyArchivedCount: plan.skippedAlreadyArchivedCount,
      };
    });
  }

  async restore(ref: PiSessionLookup): Promise<void> {
    await this.runSessionOrderMutation(async () => {
      const archived = await this.getArchived(ref);
      if (archived === undefined) throw new Error("Session not found");
      await this.withArchiveMarkers([archived.sessionId], async () => {
        await this.closeActive(archived.sessionId, {
          kind: "clear",
          reason: "restore",
        });
        await this.publishArchiveMutation(
          () => this.archiveStore.restore(archived.sessionId),
          () => [archived.cwd]
        );
        await this.forgetUnreadSessions([archived]);
      });
    });
  }

  async deleteArchived(ref: PiSessionLookup): Promise<void> {
    const record = await this.getArchived(ref);
    if (record === undefined) throw new Error("Archived session not found");
    if (this.archiveStore.deleteArchived === undefined)
      throw new Error("Archive store does not support deletion");

    await this.withArchiveMarkers([record.sessionId], async () => {
      await this.closeActive(record.sessionId, {
        kind: "clear",
        reason: "delete",
      });
      if (record.archivePath === undefined)
        await this.ensureArchivedRecordMoved(record);
      await this.archiveStoreDeleteArchivedMany([record]);
      await this.forgetUnreadSessions([record]);
    });
  }

  async deleteArchivedMany(
    refs: readonly SessionBulkMutationRef[]
  ): Promise<SessionBulkDeleteArchivedResponse> {
    if (
      this.archiveStore.deleteArchived === undefined &&
      this.archiveStore.deleteArchivedMany === undefined
    )
      throw new Error("Archive store does not support deletion");

    const uniqueRefs = uniqueBulkSessionRefs(refs);
    const archivedRecords = await this.archiveStore.list();
    const failures: SessionBulkFailure[] = [];
    const planItems: BulkDeletePlanItem[] = [];

    for (const ref of uniqueRefs) {
      const record = findArchivedRecordForBulkRef(archivedRecords, ref);
      if (record === undefined) {
        failures.push({
          sessionId: ref.id,
          error: "Archived session not found",
        });
        continue;
      }

      const active = this.activeForLookup({
        id: record.sessionId,
        cwd: record.cwd,
      });
      if (active !== undefined && this.hasActiveWork(active.runtime.session)) {
        failures.push({
          sessionId: record.sessionId,
          error:
            "Stop current session activity before deleting archived session",
        });
        continue;
      }
      planItems.push({ record });
    }

    const readyRecords: ArchivedSessionRecord[] = [];
    let deletedSessionIds: string[] = [];
    await this.withArchiveMarkers(
      planItems.map(({ record }) => record.sessionId),
      async () => {
        for (const item of planItems) {
          const session = this.active.get(item.record.sessionId)?.runtime.session;
          if (session !== undefined && this.hasArchiveBlockingWork(session)) {
            failures.push({
              sessionId: item.record.sessionId,
              error: "Stop current session activity before deleting archived session",
            });
            continue;
          }
          try {
            await this.closeActive(item.record.sessionId, {
              kind: "clear",
              reason: "delete",
            });
            readyRecords.push(item.record);
          } catch (error: unknown) {
            failures.push({
              sessionId: item.record.sessionId,
              error: errorMessage(error),
            });
          }
        }

        const moveFailures = await this.moveLegacyArchivedRecordsForDelete(
          readyRecords
        );
        failures.push(...moveFailures);
        const moveFailureIds = new Set(
          moveFailures.map((failure) => failure.sessionId)
        );
        const deleteIds = readyRecords
          .map((record) => record.sessionId)
          .filter((sessionId) => !moveFailureIds.has(sessionId));

        try {
          const deleteIdSet = new Set(deleteIds);
          deletedSessionIds = await this.archiveStoreDeleteArchivedMany(
            readyRecords.filter((record) => deleteIdSet.has(record.sessionId))
          );
        } catch (error: unknown) {
          for (const sessionId of deleteIds)
            failures.push({ sessionId, error: errorMessage(error) });
        }
        const deletedIdSet = new Set(deletedSessionIds);
        await this.forgetUnreadSessions(
          readyRecords.filter((record) => deletedIdSet.has(record.sessionId))
        );
      }
    );

    return {
      deleted: true,
      deletedSessionIds,
      failures,
      generatedAt: new Date().toISOString(),
    };
  }

  async reload(ref: PiSessionLookup): Promise<void> {
    const session = (await this.getWritableActive(ref)).runtime.session;
    if (this.hasActiveWork(session))
      throw new Error("Stop current session activity before reloading");

    const reopenedSession = await this.runTreeExclusiveOperation(
      [{ sessionId: session.sessionId, session }],
      "Stop current session activity before reloading",
      async () => {
        const priorGeneration =
          this.notificationGenerationBySession.get(session);
        const { sessionId, cwd } = notificationIdentityForSession(session);
        let candidateGeneration: SessionNotificationGeneration | undefined;
        try {
          await this.closeActive(
            sessionId,
            priorGeneration === undefined
              ? CLEAR_RUNTIME_NOTIFICATIONS
              : DEFER_RUNTIME_NOTIFICATIONS
          );
          candidateGeneration =
            priorGeneration === undefined
              ? undefined
              : this.notificationStore.beginReplacement(priorGeneration, {
                  sessionId,
                  cwd,
                });
          const reopened = await this.getActive(
            ref,
            candidateGeneration === undefined
              ? {}
              : { notificationGeneration: candidateGeneration }
          );
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(
              this.notificationStore.commitReplacement(candidateGeneration)
            );
          }
          return reopened.runtime.session;
        } catch (error: unknown) {
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(
              this.notificationStore.abortReplacement(candidateGeneration)
            );
          }
          throw error;
        }
      }
    );
    this.publishStatus(reopenedSession);
  }

  async detachParent(ref: PiSessionLookup): Promise<void> {
    await this.runSessionOrderMutation(async () => {
      const session = await this.getOrOpen(ref);
      const sessionFile = session.sessionFile;
      if (sessionFile === undefined || sessionFile === "")
        throw new Error("Session is not persisted");
      await this.clearParentSessionFile(sessionFile);
      clearParentSessionHeader(session.sessionManager);
      await this.metadataStore.clearOrder(sessionFile);
      this.unregisterSubsession(session.sessionId);
      await this.forgetUnreadSessions([
        { sessionId: session.sessionId, cwd: session.sessionManager.getCwd() },
      ]);
    });
  }

  async pin(ref: PiSessionLookup): Promise<ClientSession> {
    return await this.runSessionOrderMutation(async () => {
      const session = await this.getOrOpen(ref);
      const sessionFile = session.sessionFile;
      if (sessionFile === undefined || sessionFile === "")
        throw new Error("Session is not persisted");
      await this.metadataStore.pin(sessionFile);
      return this.sessionInfoFromActive(session, { pinned: true });
    });
  }

  async unpin(ref: PiSessionLookup): Promise<ClientSession> {
    return await this.runSessionOrderMutation(async () => {
      const session = await this.getOrOpen(ref);
      const sessionFile = session.sessionFile;
      if (sessionFile === undefined || sessionFile === "")
        throw new Error("Session is not persisted");
      await this.metadataStore.unpin(sessionFile);
      return this.sessionInfoFromActive(session, { pinned: false });
    });
  }

  private sessionInfoFromActive(
    session: PiAgentSession,
    overrides: Partial<ClientSession>
  ): ClientSession {
    const parentSessionPath =
      session.sessionManager.getHeader?.()?.parentSession;
    const creationSource = validSessionCreationSource(session.sessionManager);
    return {
      id: session.sessionId,
      path: session.sessionFile ?? "",
      cwd: session.sessionManager.getCwd(),
      persisted:
        session.sessionFile !== undefined && session.sessionFile !== "",
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount: session.messages.length,
      firstMessage: "",
      ...(session.sessionName === undefined
        ? {}
        : { name: session.sessionName }),
      ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
      ...(creationSource === undefined ? {} : { creationSource }),
      ...overrides,
    };
  }

  async clearQueue(ref: PiSessionLookup): Promise<ClientSessionStatus> {
    const session = (await this.getWritableActive(ref)).runtime.session;
    this.clearCompactionPromptQueue(session.sessionId);
    clearSessionQueue(session);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async dismissWarning(
    ref: PiSessionLookup,
    dismissId: string
  ): Promise<ClientSessionStatus> {
    const session = await this.getOrOpen(ref);
    dismissSessionWarning(session, dismissId);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async abort(ref: PiSessionLookup): Promise<void> {
    const active = this.activeForLookup(ref);
    if (active === undefined) return;
    const sessionId = active.runtime.session.sessionId;
    this.clearCompactionPromptQueue(sessionId);
    clearSessionQueue(active.runtime.session);
    try {
      await this.abortSessionOperations(active.runtime.session);
      this.publishActivity(active.runtime.session, "stopped", "idle");
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.publishActivity(
        active.runtime.session,
        "stop failed",
        "error",
        message
      );
      throw error;
    } finally {
      this.publishStatus(active.runtime.session);
    }
  }

  async stop(ref: PiSessionLookup): Promise<void> {
    const active = this.activeForLookup(ref);
    if (active !== undefined) {
      await this.closeActive(active.runtime.session.sessionId);
      return;
    }
    if (isPiSessionRef(ref)) {
      this.publishNotificationMutations(
        this.notificationStore.clearSessionIdentity(
          ref.id,
          canonicalizeStoredCwd(ref.cwd),
          "runtime-close"
        )
      );
      return;
    }
    await this.closeActive(ref);
  }

  private async bulkSessionLookupContext(
    refs: readonly SessionBulkMutationRef[]
  ): Promise<BulkSessionLookupContext> {
    const cwdSet = new Set<string>();
    let needsAllSessions = false;
    for (const ref of refs) {
      if (ref.cwd === undefined) needsAllSessions = true;
      else cwdSet.add(ref.cwd);
    }

    const [sessionsByCwd, allSessions] = await Promise.all([
      this.listSessionsByCwd([...cwdSet]),
      needsAllSessions
        ? this.sessionManager.listAll?.() ?? Promise.resolve([])
        : Promise.resolve(undefined),
    ]);
    return allSessions === undefined
      ? { sessionsByCwd }
      : { sessionsByCwd, allSessions };
  }

  private async listSessionsByCwd(
    cwds: readonly string[]
  ): Promise<Map<string, PiSessionListEntry[]>> {
    const uniqueCwds = uniqueStrings(cwds);
    const entries = await Promise.all(
      uniqueCwds.map(
        async (cwd) => [cwd, await this.sessionManager.list(cwd)] as const
      )
    );
    return new Map(entries);
  }

  private rememberPublishedSession(session: ClientSession): void {
    if (session.persisted === false && !this.transientCreatedSessions.has(session.id)) {
      this.transientCreatedSessions.set(session.id, session);
    }
  }

  private publishSessionsChanged(cwds: readonly string[]): void {
    for (const cwd of new Set(cwds.map(canonicalizeStoredCwd)))
      this.events.publishGlobal({ type: "sessions.changed", cwd });
  }

  private async publishArchiveMutation<T>(
    operation: () => Promise<T>,
    changedCwds: (result: T) => readonly string[]
  ): Promise<T> {
    let result: T;
    try {
      result = await operation();
    } catch (error: unknown) {
      // A rejected operation may already have changed durable history. Closing
      // a runtime alone is not evidence of a list mutation.
      if (error instanceof SessionArchiveMutationError)
        this.publishSessionsChanged(error.changedCwds);
      throw error;
    }
    this.publishSessionsChanged(changedCwds(result));
    return result;
  }

  private async archiveStoreArchive(input: ArchiveSessionInput): Promise<ArchivedSessionRecord> {
    const record = await this.publishArchiveMutation(
      () => this.archiveStore.archive(input),
      (archived) => [archived.cwd]
    );
    await this.sweepArchivedSessionOrphan(record);
    return record;
  }

  private async archiveStoreArchiveMany(
    inputs: readonly ArchiveSessionInput[]
  ): Promise<ArchivedSessionRecord[]> {
    if (inputs.length === 0) return [];
    const archiveMany = this.archiveStore.archiveMany?.bind(this.archiveStore);
    if (archiveMany !== undefined) {
      const records = await this.publishArchiveMutation(
        () => archiveMany(inputs),
        (archived) => archived.map((record) => record.cwd)
      );
      for (const record of records) await this.sweepArchivedSessionOrphan(record);
      return records;
    }
    const records: ArchivedSessionRecord[] = [];
    for (const input of inputs)
      records.push(await this.archiveStoreArchive(input));
    return records;
  }

  private async archiveStoreDeleteArchivedMany(
    records: readonly ArchivedSessionRecord[]
  ): Promise<string[]> {
    if (records.length === 0) return [];
    const sessionIds = records.map((record) => record.sessionId);
    const deleteMany = this.archiveStore.deleteArchivedMany?.bind(this.archiveStore);
    if (deleteMany !== undefined)
      return this.publishArchiveMutation(
        () => deleteMany(sessionIds),
        (deletedIds) => {
          const deleted = new Set(deletedIds);
          return records.filter((record) => deleted.has(record.sessionId)).map((record) => record.cwd);
        }
      );
    const deleteOne = this.archiveStore.deleteArchived?.bind(this.archiveStore);
    if (deleteOne === undefined)
      throw new Error("Archive store does not support deletion");
    for (const record of records)
      await this.publishArchiveMutation(
        () => deleteOne(record.sessionId),
        () => [record.cwd]
      );
    return sessionIds;
  }

  private async moveLegacyArchivedRecordsForDelete(
    records: readonly ArchivedSessionRecord[]
  ): Promise<SessionBulkFailure[]> {
    const legacyRecords = records.filter(
      (record) => record.archivePath === undefined
    );
    if (legacyRecords.length === 0) return [];

    let sessionsByCwd: Map<string, PiSessionListEntry[]>;
    try {
      sessionsByCwd = await this.listSessionsByCwd(
        legacyRecords.map((record) => record.cwd)
      );
    } catch (error: unknown) {
      return legacyRecords.map((record) => ({
        sessionId: record.sessionId,
        error: errorMessage(error),
      }));
    }

    const moveInputs = legacyRecords
      .map((record) =>
        findSessionByIdOrPrefix(
          sessionsByCwd.get(record.cwd) ?? [],
          record.sessionId
        )
      )
      .filter(isDefined)
      .map(archiveInputFromListEntry);
    if (moveInputs.length === 0) return [];

    try {
      await this.archiveStoreArchiveMany(moveInputs);
      return [];
    } catch (error: unknown) {
      const failedIds = new Set(moveInputs.map((input) => input.sessionId));
      return legacyRecords
        .filter((record) => failedIds.has(record.sessionId))
        .map((record) => ({
          sessionId: record.sessionId,
          error: errorMessage(error),
        }));
    }
  }

  private async cleanupPlan(request: NormalizedSessionCleanupRequest) {
    const [sessions, archivedRecords] = await Promise.all([
      this.sessionManager.listAll?.() ?? [],
      this.archiveStore.list(),
    ]);
    return planSessionCleanup({
      sessions,
      archivedRecords,
      activeSessions: this.cleanupActiveSessionStatuses(),
      thresholds: request.thresholds,
      ...(request.projectCwds === undefined
        ? {}
        : { projectCwds: request.projectCwds }),
      now: this.now(),
    });
  }

  private cleanupActiveSessionStatuses(): {
    sessionId: string;
    hasActiveWork: boolean;
  }[] {
    return [...new Set(this.active.values())].map((active) => ({
      sessionId: active.runtime.session.sessionId,
      hasActiveWork: this.hasActiveWork(active.runtime.session),
    }));
  }

  private activeSessionHasWork(sessionId: string): boolean {
    const active = this.active.get(sessionId);
    return active !== undefined && this.hasActiveWork(active.runtime.session);
  }

  private reconcilableSessionIds(
    cwd: string,
    listedSessionIds: string[],
    archivedById: Map<string, ArchivedSessionRecord>
  ): string[] {
    const sessionIds = new Set(listedSessionIds);
    for (const active of new Set(this.active.values())) {
      const session = active.runtime.session;
      if (
        session.sessionManager.getCwd() === cwd &&
        !archivedById.has(session.sessionId)
      )
        sessionIds.add(session.sessionId);
    }
    return [...sessionIds];
  }

  private async ensureArchivedSessionMoved(
    record: ArchivedSessionRecord,
    session: PiSessionListEntry | undefined
  ): Promise<ArchivedSessionRecord> {
    if (
      session === undefined ||
      record.archivePath !== undefined ||
      this.active.has(record.sessionId)
    )
      return record;
    try {
      return await this.archiveStoreArchive(
        archiveInputFromListEntry(session)
      );
    } catch {
      return record;
    }
  }

  private async ensureArchivedRecordMoved(
    record: ArchivedSessionRecord
  ): Promise<ArchivedSessionRecord> {
    const session = (await this.sessionManager.list(record.cwd)).find(
      (candidate) => candidate.id === record.sessionId
    );
    if (session === undefined) return record;
    const [moved] = await this.archiveStoreArchiveMany([
      archiveInputFromListEntry(session),
    ]);
    return moved ?? record;
  }

  private async ensureArchivedRecordsMoved(
    records: readonly ArchivedSessionRecord[]
  ): Promise<void> {
    const legacyRecords = records.filter(
      (record) => record.archivePath === undefined
    );
    if (legacyRecords.length === 0) return;

    const sessionsByCwd = await this.listSessionsByCwd(
      legacyRecords.map((record) => record.cwd)
    );
    const moveInputs = legacyRecords
      .map((record) =>
        sessionsByCwd
          .get(record.cwd)
          ?.find((candidate) => candidate.id === record.sessionId)
      )
      .filter(isDefined)
      .map(archiveInputFromListEntry);
    await this.archiveStoreArchiveMany(moveInputs);
  }

  private async archiveInputForSession(
    session: PiAgentSession
  ): Promise<ArchiveSessionInput> {
    const cwd = session.sessionManager.getCwd();
    const sessionFile = session.sessionFile;
    if (sessionFile === undefined || sessionFile === "")
      throw new Error("Session is not persisted");
    const listed = (await this.sessionManager.list(cwd)).find(
      (candidate) => candidate.id === session.sessionId
    );
    if (listed !== undefined) return archiveInputFromListEntry(listed);
    return archiveInputFromActiveSession(session);
  }

  private async workspaceArchiveCandidates(
    cwd: string
  ): Promise<WorkspaceArchiveCandidate[]> {
    const [sessions, archivedRecords] = await Promise.all([
      this.sessionManager.list(cwd),
      this.archiveStore.list(),
    ]);
    const candidates = new Map<string, WorkspaceArchiveCandidate>();
    const archivedById = new Map<string, ArchivedSessionRecord>();

    for (const record of archivedRecords) {
      if (record.cwd === cwd) archivedById.set(record.sessionId, record);
    }

    for (const session of sessions) {
      const archived = archivedById.get(session.id);
      if (archived === undefined)
        candidates.set(session.id, archiveCandidateFromListEntry(session));
      else {
        const candidate = archiveCandidateFromArchivedRecord(archived, session);
        if (candidate !== undefined) candidates.set(candidate.id, candidate);
      }
    }

    for (const record of archivedById.values()) {
      if (candidates.has(record.sessionId)) continue;
      const candidate = archiveCandidateFromArchivedRecord(record, undefined);
      if (candidate !== undefined) candidates.set(candidate.id, candidate);
    }

    for (const active of new Set(this.active.values())) {
      const session = active.runtime.session;
      if (
        session.sessionManager.getCwd() !== cwd ||
        archivedById.has(session.sessionId)
      )
        continue;
      const existing = candidates.get(session.sessionId);
      candidates.set(session.sessionId, {
        ...(existing ?? archiveCandidateFromActiveSession(session, false)),
        activeSession: session,
      });
    }

    return [...candidates.values()];
  }

  private async listSessionNames(cwd: string): Promise<string[]> {
    const [sessions, archivedRecords] = await Promise.all([
      this.sessionManager.list(cwd),
      this.archiveStore.list(),
    ]);
    const names = new Set<string>();
    for (const session of sessions) addSessionName(names, session.name);
    for (const record of archivedRecords) {
      if (record.cwd === cwd) addSessionName(names, record.name);
    }
    for (const active of new Set(this.active.values())) {
      const session = active.runtime.session;
      if (session.sessionManager.getCwd() === cwd)
        addSessionName(names, session.sessionName);
    }
    return [...names];
  }

  private async closeActive(
    sessionId: string,
    notificationPolicy: NotificationClosePolicy = CLEAR_RUNTIME_NOTIFICATIONS
  ): Promise<void> {
    this.beginClosing(sessionId);
    try {
      const pendingOpens = this.pendingSessionOpenPromises(sessionId);
      for (const session of this.registeredSessionsById.get(sessionId) ?? [])
        this.retireSession(session);
      const current = this.active.get(sessionId);
      if (current !== undefined)
        this.retireSession(current.runtime.session);
      if (pendingOpens.length > 0) await Promise.allSettled(pendingOpens);
      const active = this.active.get(sessionId);
      if (active !== undefined)
        this.retireSession(active.runtime.session);
      const archiveAdmissionError =
        active !== undefined &&
        notificationPolicy.kind === "clear" &&
        notificationPolicy.reason === "archive" &&
        this.hasArchiveBlockingWork(active.runtime.session)
          ? new Error("Stop current session activity before archiving")
          : undefined;
      if (notificationPolicy.kind === "clear") {
        const generation =
          active === undefined
            ? undefined
            : this.notificationGenerationBySession.get(active.runtime.session);
        const mutations =
          generation === undefined
            ? this.notificationStore.clearSession(
                sessionId,
                notificationPolicy.reason
              )
            : this.notificationStore.clearGeneration(
                generation,
                notificationPolicy.reason
              );
        this.publishNotificationMutations(mutations);
      }
      if (!active) return;
      this.forgetUnreadActivity(active.runtime.session);
      this.active.delete(sessionId);
      const transient = this.transientCreatedSessions.get(sessionId);
      const removedMemoryOnly =
        transient !== undefined &&
        !sessionFileExists(active.runtime.session.sessionFile);
      this.transientCreatedSessions.delete(sessionId);
      try {
        this.activities.delete(sessionId);
        this.workspaceActivity?.removeSession(
          sessionId,
          active.runtime.session.sessionManager.getCwd()
        );
        this.clearAuthLossWarningsForSession(sessionId);
        this.clearCompactionPromptQueue(sessionId);
        // Disarm subsession notification before teardown so the abort below cannot
        // emit a "stopped working" event that notifies the parent (e.g. on archive).
        // The parent/children link is kept so the parent can still see the child.
        if (this.subsessionLinkForActiveChild(active.runtime.session) !== undefined)
          this.subsessionNotifyArmed.delete(sessionId);
        clearSessionQueue(active.runtime.session);
        active.unsubscribe();
        active.runtime.setRebindSession(undefined);
        try {
          await this.abortSessionOperations(active.runtime.session);
        } finally {
          await active.runtime.dispose();
        }
      } finally {
        // Removing published memory-only membership changes the catalog even if
        // teardown fails. Notify after teardown so any final SDK writes are visible.
        if (removedMemoryOnly) this.publishSessionsChanged([transient.cwd]);
      }
      if (archiveAdmissionError !== undefined) throw archiveAdmissionError;
    } finally {
      this.endClosing(sessionId);
    }
  }

  private hasArchiveBlockingWork(session: PiAgentSession): boolean {
    return (
      this.treeNavigations.has(session) ||
      this.isSessionEntryMutationActive(session) ||
      this.isModelPolicyMutationActive(session) ||
      sessionHasActiveWork(
        session,
        this.compactionQueuedMessages(session.sessionId).length
      )
    );
  }

  private async abortSessionOperations(session: PiAgentSession): Promise<void> {
    const failures: unknown[] = [];
    try {
      session.abortCompaction();
      this.commandService.cancelManualCompaction(session.sessionId);
    } catch (error: unknown) {
      failures.push(error);
    }
    try {
      session.abortBranchSummary?.();
    } catch (error: unknown) {
      failures.push(error);
    }
    try {
      await session.abort();
    } catch (error: unknown) {
      failures.push(error);
    }

    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        "Failed to abort session operations",
        { cause: failures[failures.length - 1] },
      );
    }
  }

  private async assertWritable(ref: PiSessionLookup): Promise<void> {
    this.assertArchiveInactive(sessionIdFromLookup(ref));
    const active = this.activeForLookup(ref);
    if (active !== undefined)
      this.assertArchiveInactive(active.runtime.session.sessionId);
    const archived = await this.getArchived(ref);
    this.assertArchiveInactive(archived?.sessionId ?? sessionIdFromLookup(ref));
    if (archived !== undefined) {
      throw new Error(
        "Archived sessions are read-only. Restore the session to continue."
      );
    }
  }

  private assertArchiveInactive(sessionIdOrPrefix: string): void {
    for (const sessionId of this.archivingSessionIds.keys()) {
      if (sessionId === sessionIdOrPrefix || sessionId.startsWith(sessionIdOrPrefix))
        throw new Error("Session archive or restore is in progress. Try again when it finishes.");
    }
  }

  private async getOrOpen(ref: PiSessionLookup): Promise<PiAgentSession> {
    return (await this.getActive(ref)).runtime.session;
  }

  private async sessionFileForHistory(ref: PiSessionLookup): Promise<string> {
    const active = this.activeForLookup(ref);
    if (active !== undefined) {
      const sessionFile = active.runtime.session.sessionFile;
      if (sessionFile === undefined || sessionFile === "")
        throw new Error("Session is not persisted");
      return sessionFile;
    }

    const archived = await this.getArchived(ref);
    if (archived?.archivePath !== undefined && archived.archivePath !== "")
      return archived.archivePath;

    const match = isPiSessionRef(ref)
      ? (await this.sessionManager.list(ref.cwd)).find(
          (session) => session.id === ref.id || session.id.startsWith(ref.id)
        )
      : ((await this.sessionManager.listAll?.()) ?? []).find(
          (session) => session.id === ref || session.id.startsWith(ref)
        );
    if (match === undefined || match.path === "")
      throw new Error("Session not found");
    return match.path;
  }

  private async getActive(
    ref: PiSessionLookup,
    options: Pick<CreateSessionRuntimeOptions, "notificationGeneration"> = {}
  ): Promise<ActiveSession<PiSessionRuntime>> {
    this.assertServiceAcceptingOpen();
    this.assertArchiveInactive(sessionIdFromLookup(ref));
    const active = this.activeForLookup(ref);
    if (active !== undefined) {
      this.assertArchiveInactive(active.runtime.session.sessionId);
      return active;
    }
    return this.reserveSessionOpen(ref, "lookup", (admission) =>
      this.resolveActiveSession(ref, options, admission)
    );
  }

  private async resolveActiveSession(
    ref: PiSessionLookup,
    options: Pick<CreateSessionRuntimeOptions, "notificationGeneration">,
    admission: SessionOpenAdmission
  ): Promise<ActiveSession<PiSessionRuntime>> {
    this.assertServiceAcceptingOpen(admission);
    this.assertArchiveInactive(sessionIdFromLookup(ref));
    const archived = await this.getArchived(ref);
    this.assertServiceAcceptingOpen(admission);
    this.assertArchiveInactive(sessionIdFromLookup(ref));
    if (archived !== undefined) {
      const archivedPath =
        nonEmptyString(archived.archivePath) ??
        nonEmptyString(archived.originalPath);
      if (archivedPath !== undefined) {
        this.assertArchiveInactive(archived.sessionId);
        return this.openExistingSession(
          archived.sessionId,
          archived.cwd,
          () => this.openArchivedSessionManager(archivedPath, archived.cwd),
          { notifications: "disabled" },
          admission
        );
      }
    }

    const match = isPiSessionRef(ref)
      ? (await this.sessionManager.list(ref.cwd)).find(
          (s) => s.id === ref.id || s.id.startsWith(ref.id)
        )
      : ((await this.sessionManager.listAll?.()) ?? []).find(
          (s) => s.id === ref || s.id.startsWith(ref)
        );
    this.assertArchiveInactive(sessionIdFromLookup(ref));
    if (!match) throw new Error("Session not found");
    this.assertArchiveInactive(match.id);
    return this.openExistingSession(
      match.id,
      match.cwd,
      () => this.sessionManager.open(match.path),
      options,
      admission
    );
  }

  private openArchivedSessionManager(
    sessionFile: string,
    cwd: string
  ): PiSessionManager {
    const manager =
      this.sessionManager.openReadOnly?.(sessionFile, cwd) ??
      this.sessionManager.open(sessionFile);
    this.archivedSessionManagers.add(manager);
    return manager;
  }
  private openVerifiedSession(
    sessionId: string,
    cwd: string,
    sessionFile: string,
    admission?: SessionOpenAdmission
  ): Promise<ActiveSession<PiSessionRuntime>> {
    this.assertServiceAcceptingOpen(admission);
    this.assertArchiveInactive(sessionId);
    const active = this.active.get(sessionId);
    // A tracked link authorizes its validated file even when a copied transcript
    // with the same id already has a runtime.
    if (active !== undefined && !activeSessionFileMatches(active, sessionFile)) {
      return this.reserveSessionOpen({ id: sessionId, cwd }, "resolved", (openAdmission) => {
        this.assertArchiveInactive(sessionId);
        return this.create(this.sessionManager.open(sessionFile), cwd, {}, openAdmission);
      }, admission);
    }
    return this.openExistingSession(
      sessionId,
      cwd,
      () => this.sessionManager.open(sessionFile),
      {},
      admission
    );
  }

  private openExistingSession(
    sessionId: string,
    cwd: string,
    openSessionManager: () => PiSessionManager,
    options: Pick<
      CreateSessionRuntimeOptions,
      "notificationGeneration" | "notifications"
    > = {},
    admission?: SessionOpenAdmission
  ): Promise<ActiveSession<PiSessionRuntime>> {
    this.assertServiceAcceptingOpen(admission);
    this.assertArchiveInactive(sessionId);
    const active = this.active.get(sessionId);
    if (active !== undefined && lookupMatchesActiveSession({ id: sessionId, cwd }, active)) {
      this.assertSessionCreationAllowed(active.runtime.session, admission);
      return Promise.resolve(active);
    }

    return this.reserveSessionOpen({ id: sessionId, cwd }, "resolved", (openAdmission) => {
      this.assertServiceAcceptingOpen(openAdmission);
      this.assertArchiveInactive(sessionId);
      const manager = openSessionManager();
      this.assertArchiveInactive(sessionId);
      return this.create(manager, cwd, options, openAdmission);
    }, admission);
  }

  private sessionOpenReservationKey(
    ref: PiSessionLookup,
    kind: "lookup" | "resolved"
  ): string {
    const sessionId = sessionIdFromLookup(ref);
    const cwd = isPiSessionRef(ref) ? canonicalizeStoredCwd(ref.cwd) : null;
    return JSON.stringify([kind, cwd, sessionId]);
  }

  private reserveSessionOpenValidation(
    sessionId: string,
    validate: () => Promise<ActiveSession<PiSessionRuntime>>
  ): Promise<ActiveSession<PiSessionRuntime>> {
    const key = JSON.stringify([
      "validation",
      sessionId,
      this.pendingSessionOpenValidationSequence++,
    ]);
    const pending: PendingSessionOpen = {
      sessionId,
      promise: Promise.resolve().then(validate),
    };
    pending.promise = pending.promise.finally(() => {
      if (this.pendingSessionOpens.get(key) === pending)
        this.pendingSessionOpens.delete(key);
    });
    this.pendingSessionOpens.set(key, pending);
    return pending.promise;
  }

  private async validateTrackedSessionOpen(
    link: TrackedSubsessionLink,
    sessionId: string,
    childSessionFile: string,
    openedPromise: Promise<ActiveSession<PiSessionRuntime>>
  ): Promise<ActiveSession<PiSessionRuntime>> {
    const header = await readSessionHeaderSummary(childSessionFile);
    const opened = await openedPromise;
    this.assertArchiveInactive(sessionId);
    if (
      header?.id !== sessionId ||
      (link.parentSessionFile !== undefined &&
        (header.parentSession === undefined ||
          !sessionPathsEqual(header.parentSession, link.parentSessionFile)))
    )
      throw new Error("Session not found");
    const listed = link.cwd === undefined
      ? (await this.sessionManager.listAll?.()) ?? []
      : await this.sessionManager.list(link.cwd);
    this.assertArchiveInactive(sessionId);
    const match = listed.find((session) =>
      session.id === sessionId && sessionPathsEqual(session.path, childSessionFile)
    );
    const cwd = link.cwd ?? match?.cwd ?? header.cwd;
    if (cwd === undefined) throw new Error("Session not found");
    if (activeSessionFileMatches(opened, childSessionFile)) return opened;
    return this.openVerifiedSession(sessionId, cwd, childSessionFile);
  }

  private async validateParentSessionOpen(
    parentSessionId: string,
    parentSessionFile: string,
    openedPromise: Promise<ActiveSession<PiSessionRuntime>>
  ): Promise<ActiveSession<PiSessionRuntime>> {
    const header = await readSessionHeaderSummary(parentSessionFile);
    const opened = await openedPromise;
    this.assertArchiveInactive(parentSessionId);
    if (header?.id !== parentSessionId)
      throw new Error(
        `Parent session ${parentSessionId} is not available for subsession notification`
      );
    const listed = (await this.sessionManager.listAll?.()) ?? [];
    this.assertArchiveInactive(parentSessionId);
    const match = listed.find((session) =>
      session.id === parentSessionId && sessionPathsEqual(session.path, parentSessionFile)
    );
    const cwd = match?.cwd ?? header.cwd;
    if (cwd === undefined)
      throw new Error(
        `Parent session ${parentSessionId} is not available for subsession notification`
      );
    if (activeSessionFileMatches(opened, parentSessionFile)) return opened;
    return this.openVerifiedSession(parentSessionId, cwd, parentSessionFile);
  }

  private reserveSessionOpen(
    ref: PiSessionLookup,
    kind: "lookup" | "resolved",
    open: (
      admission: SessionOpenAdmission
    ) => Promise<ActiveSession<PiSessionRuntime>>,
    inheritedAdmission?: SessionOpenAdmission
  ): Promise<ActiveSession<PiSessionRuntime>> {
    const admission = inheritedAdmission ?? this.beginSessionOpenAdmission();
    this.assertServiceAcceptingOpen(admission);
    const sessionId = sessionIdFromLookup(ref);
    const key = this.sessionOpenReservationKey(ref, kind);
    const existing = this.pendingSessionOpens.get(key);
    if (existing !== undefined) return existing.promise;

    const pending: PendingSessionOpen = {
      sessionId,
      promise: Promise.resolve().then(() => open(admission)),
    };
    pending.promise = pending.promise.finally(() => {
      if (this.pendingSessionOpens.get(key) === pending)
        this.pendingSessionOpens.delete(key);
    });
    this.pendingSessionOpens.set(key, pending);
    return pending.promise;
  }

  private pendingSessionOpenPromises(
    sessionId?: string
  ): Promise<ActiveSession<PiSessionRuntime>>[] {
    return [...new Set(
      [...this.pendingSessionOpens.values()]
        .filter(
          (pending) => sessionId === undefined || sessionId.startsWith(pending.sessionId)
        )
        .map((pending) => pending.promise)
    )];
  }

  private async getArchived(
    ref: PiSessionLookup
  ): Promise<ArchivedSessionRecord | undefined> {
    const archived = await this.archiveStore.get(sessionIdFromLookup(ref));
    if (archived === undefined) return undefined;
    if (isPiSessionRef(ref) && archived.cwd !== ref.cwd) return undefined;
    return archived;
  }

  async skillResources(
    ref: PiSessionLookup
  ): Promise<SessionSkillResourcesResponse> {
    const requestedSessionId = sessionIdFromLookup(ref);
    const absent: SessionSkillResourcesResponse = {
      sessionId: requestedSessionId,
      runtimeGeneration: 0,
      runtimeStatus: "absent",
      ready: false,
      skills: [],
    };
    const capturedActive = this.active.get(requestedSessionId);
    if (capturedActive === undefined) return absent;
    if (isPiSessionRef(ref) && !lookupMatchesActiveSession(ref, capturedActive))
      throw new SessionIdentityMismatchError();
    if (this.archiveTransitionActive(requestedSessionId)) return absent;
    const capturedRuntime = capturedActive.runtime;
    const capturedSession = capturedRuntime.session;
    if (capturedSession.sessionId !== requestedSessionId)
      throw new SessionIdentityMismatchError();
    if (
      this.archiveTransitionActive(capturedSession.sessionId) ||
      this.archivedSessionManagers.has(capturedSession.sessionManager)
    )
      return absent;

    const requestedCwd = isPiSessionRef(ref) ? ref.cwd : capturedRuntime.cwd;
    const capturedReadiness = this.resourceReadinessBySession.get(capturedSession);
    if (capturedReadiness === undefined) return absent;
    if (!capturedReadiness.ready) {
      return {
        sessionId: requestedSessionId,
        runtimeGeneration: capturedReadiness.generation,
        runtimeStatus: "discovering",
        ready: false,
        skills: [],
      };
    }

    const candidates = capturedSession.resourceLoader.getSkills().skills;
    const skills = (await Promise.all(candidates.map((skill) =>
      verifyCurrentSkillResource(skill, capturedRuntime.cwd, this.agentDir)
    ))).filter((skill): skill is SessionSkillResource => skill !== undefined);

    if (this.archiveTransitionActive(capturedSession.sessionId)) return absent;
    const currentActive = this.active.get(requestedSessionId);
    if (currentActive === undefined) return absent;
    const currentSession = currentActive.runtime.session;
    if (this.archivedSessionManagers.has(currentSession.sessionManager))
      return absent;
    const currentReadiness = this.resourceReadinessBySession.get(currentSession);
    if (
      currentActive !== capturedActive ||
      currentActive.runtime !== capturedRuntime ||
      !canPublishSkillResources({
        requestedSessionId,
        requestedCwd,
        activeSession: currentActive,
        capturedSession,
        capturedGeneration: capturedReadiness.generation,
        currentGeneration: currentReadiness?.generation ?? 0,
        capturedReady: capturedReadiness.ready,
        currentReady: currentReadiness?.ready ?? false,
      })
    ) {
      return {
        sessionId: requestedSessionId,
        runtimeGeneration: currentReadiness?.generation ?? capturedReadiness.generation,
        runtimeStatus: "discovering",
        ready: false,
        skills: [],
      };
    }

    return {
      sessionId: requestedSessionId,
      runtimeGeneration: capturedReadiness.generation,
      runtimeStatus: "ready",
      ready: true,
      skills,
    };
  }

  private archiveTransitionActive(sessionId: string): boolean {
    for (const archivingSessionId of this.archivingSessionIds.keys()) {
      if (archivingSessionId === sessionId || archivingSessionId.startsWith(sessionId))
        return true;
    }
    return false;
  }

  private allocateResourceGeneration(session: PiAgentSession): SessionResourceReadiness {
    const generation = (this.highestResourceGenerationBySessionId.get(session.sessionId) ?? 0) + 1;
    this.highestResourceGenerationBySessionId.set(session.sessionId, generation);
    const readiness = { generation, ready: false } as const;
    this.resourceReadinessBySession.set(session, readiness);
    return readiness;
  }

  private completeResourceDiscovery(
    session: PiAgentSession,
    readiness: SessionResourceReadiness
  ): void {
    if (
      this.resourceReadinessBySession.get(session) === readiness &&
      this.isCurrentActiveSession(session) &&
      !this.retiredSessions.has(session)
    ) {
      this.resourceReadinessBySession.set(session, {
        generation: readiness.generation,
        ready: true,
      });
    }
  }

  private isCurrentActiveSession(session: PiAgentSession): boolean {
    return this.active.get(session.sessionId)?.runtime.session === session;
  }

  private activeForLookup(
    ref: PiSessionLookup
  ): ActiveSession<PiSessionRuntime> | undefined {
    const sessionId = sessionIdFromLookup(ref);
    const exact = this.active.get(sessionId);
    if (exact !== undefined && lookupMatchesActiveSession(ref, exact))
      return exact;
    for (const [candidateId, active] of this.active.entries()) {
      if (
        candidateId.startsWith(sessionId) &&
        lookupMatchesActiveSession(ref, active)
      )
        return active;
    }
    return undefined;
  }

  private async create(
    sessionManager: PiSessionManager,
    cwd: string,
    options: CreateSessionRuntimeOptions = {},
    admission?: SessionOpenAdmission
  ): Promise<ActiveSession<PiSessionRuntime>> {
    this.assertSessionManagerWritable(sessionManager, admission);
    const delegationToolsEnabled =
      options.creationProvenance !== "tracked-subsession" &&
      (await sessionAllowsDelegationTools(sessionManager, this.sessionManager));
    this.assertSessionManagerWritable(sessionManager, admission);
    let runtime = await this.createAgentRuntime(this.createRuntime, {
      cwd,
      agentDir: this.agentDir,
      sessionManager,
      delegationToolsEnabled,
      sessionWriteLifecycle: this.sessionManagerWriteLifecycle,
      ...(options.initialModel === undefined
        ? {}
        : { initialModel: options.initialModel }),
      ...(options.initialThinkingLevel === undefined
        ? {}
        : { initialThinkingLevel: options.initialThinkingLevel }),
    });
    if (
      this.retiredSessions.has(runtime.session) &&
      !(runtime.session.sessionManager instanceof SessionManager)
    ) {
      runtime = { ...runtime, session: { ...runtime.session } };
    }
    this.sessionManagerWriteLifecycle.decorate(runtime.session.sessionManager);
    this.sessionManagerWriteLifecycle.register(runtime.session);
    const discoveryReadiness = this.allocateResourceGeneration(runtime.session);
    const active: ActiveSession<PiSessionRuntime> = {
      runtime,
      unsubscribe: noop,
    };
    let boundSession = runtime.session;
    runtime.setBeforeSessionInvalidate?.(() => {
      this.retireResourceGeneration(boundSession);
    });
    let notificationGeneration = options.notificationGeneration;
    let notificationOwnership:
      | "disabled"
      | "external"
      | "registered"
      | "replacement" =
      options.notifications === "disabled"
        ? "disabled"
        : notificationGeneration === undefined
        ? "registered"
        : "external";
    let completeInitialization: CompleteModelPolicyInitialization | undefined;

    if (notificationOwnership === "registered") {
      const notificationIdentity = notificationIdentityForSession(
        runtime.session
      );
      const existingCandidate =
        this.notificationStore.beginReplacementForSession(
          notificationIdentity.sessionId,
          notificationIdentity.cwd
        );
      if (existingCandidate !== undefined) {
        notificationGeneration = existingCandidate;
        notificationOwnership = "replacement";
      } else {
        const registration = this.notificationStore.registerSession(
          notificationIdentity.sessionId,
          notificationIdentity.cwd
        );
        notificationGeneration = registration.generation;
        this.publishNotificationMutations(registration.mutations);
      }
    }
    if (notificationGeneration !== undefined)
      this.notificationGenerationBySession.set(
        runtime.session,
        notificationGeneration
      );

    try {
      this.assertSessionCreationAllowed(runtime.session, admission);
      this.inspectAndCacheSessionModelPolicy(runtime.session);
      if (options.creationProvenance === "tracked-subsession") {
        await this.publishUnreadMutations(
          this.unreadStore.excludeSession(
            runtime.session.sessionId,
            canonicalizeStoredCwd(runtime.session.sessionManager.getCwd())
          )
        );
      } else {
        await this.recoverSubsessionTrackingForOpenedSession(runtime.session);
      }
      await this.bindSessionExtensions(runtime.session, notificationGeneration);
      this.assertSessionCreationAllowed(runtime.session, admission);
      runtime.setRebindSession(async (session) => {
        const priorGeneration = notificationGeneration;
        if (session !== boundSession) this.retireSession(boundSession);
        const discoveryReadiness = this.allocateResourceGeneration(session);
        this.sessionManagerWriteLifecycle.decorate(session.sessionManager);
        this.sessionManagerWriteLifecycle.register(session);
        this.assertSessionWritable(session);
        let candidateGeneration: SessionNotificationGeneration | undefined;
        try {
          await this.prepareUnreadRuntimeRebind(boundSession, session);
          await this.recoverSubsessionTrackingForOpenedSession(session);
          if (priorGeneration !== undefined) {
            candidateGeneration = this.notificationStore.beginReplacement(
              priorGeneration,
              notificationIdentityForSession(session)
            );
            this.notificationGenerationBySession.set(
              session,
              candidateGeneration
            );
          }
          this.inspectAndCacheSessionModelPolicy(session);
          this.bindRuntime(active, session);
          boundSession = session;
          await this.bindSessionExtensions(session, candidateGeneration);
          this.completeResourceDiscovery(session, discoveryReadiness);
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(
              this.notificationStore.commitReplacement(candidateGeneration)
            );
            notificationGeneration = candidateGeneration;
          }
        } catch (error: unknown) {
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(
              this.notificationStore.abortReplacement(
                candidateGeneration,
                "candidate"
              )
            );
            notificationGeneration = candidateGeneration;
            this.notificationGenerationBySession.set(
              session,
              candidateGeneration
            );
          }
          throw error;
        }
      });
      this.assertSessionCreationAllowed(runtime.session, admission);
      if (options.initializeModelPolicy?.kind === "complete-policy") {
        if (options.creationSource === undefined) {
          throw new Error(
            "A complete initial model policy requires a session creation source"
          );
        }
        completeInitialization =
          await this.initializeCompleteSessionModelPolicy(
            runtime.session,
            options.initializeModelPolicy.policy,
            options.creationSource
          );
      } else if (options.initializeModelPolicy !== undefined) {
        await this.initializeSessionModelPolicy(
          runtime.session,
          options.initializeModelPolicy
        );
      }
      if (
        options.creationSource !== undefined &&
        options.initializeModelPolicy?.kind !== "complete-policy"
      )
        throw new Error(
          "A session creation source requires a complete initial model policy"
        );
      this.assertSessionCreationAllowed(runtime.session, admission);
      this.bindRuntime(active, undefined, admission);
      this.completeResourceDiscovery(runtime.session, discoveryReadiness);
      if (
        notificationOwnership === "replacement" &&
        notificationGeneration !== undefined
      ) {
        this.publishNotificationMutations(
          this.notificationStore.commitReplacement(notificationGeneration)
        );
        notificationOwnership = "external";
      }
      this.publishStatus(runtime.session);
      return active;
    } catch (error: unknown) {
      if (notificationGeneration !== undefined) {
        if (notificationOwnership === "registered") {
          this.publishNotificationMutations(
            this.notificationStore.clearSession(
              runtime.session.sessionId,
              "initialization-failed"
            )
          );
        } else if (notificationOwnership === "replacement") {
          this.publishNotificationMutations(
            this.notificationStore.abortReplacement(notificationGeneration)
          );
        }
      }
      active.unsubscribe();
      this.forgetUnreadActivity(boundSession);
      let removedActive = false;
      for (const [sessionId, candidate] of this.active.entries()) {
        if (candidate !== active) continue;
        this.active.delete(sessionId);
        this.activities.delete(sessionId);
        this.clearAuthLossWarningsForSession(sessionId);
        this.clearCompactionPromptQueue(sessionId);
        removedActive = true;
      }
      if (removedActive) {
        this.workspaceActivity?.removeSession(
          runtime.session.sessionId,
          runtime.session.sessionManager.getCwd()
        );
      }
      let failure: unknown = error;
      if (completeInitialization !== undefined) {
        const rollbackFailures =
          await this.rollbackCompleteSessionInitialization(
            runtime.session,
            completeInitialization
          );
        failure = completeInitializationFailure(error, rollbackFailures);
      }
      this.retireSession(runtime.session);
      const teardownFailures: Error[] = [];
      try {
        await runtime.session.abort();
      } catch (abortError: unknown) {
        teardownFailures.push(normalizeError(abortError));
      }
      try {
        await runtime.dispose();
      } catch (disposeError: unknown) {
        teardownFailures.push(normalizeError(disposeError));
      }
      if (teardownFailures.length > 0) {
        failure = sessionInitializationCleanupFailure(
          failure,
          teardownFailures,
          completeInitialization !== undefined
        );
      }
      throw failure;
    }
  }

  private async bindSessionExtensions(
    session: PiAgentSession,
    generation: SessionNotificationGeneration | undefined
  ): Promise<void> {
    const uiContext = this.sessionUiContext(session, generation);
    await session.bindExtensions({
      uiContext,
      mode: "rpc",
      onError: (error) => {
        const message = `${error.extensionPath}: ${error.error}`;
        this.publishActivity(session, "extension error", "error", message);
        this.events.publish(session.sessionId, {
          type: "session.error",
          message,
        });
      },
    });
  }

  private replaceSessionNotificationContext(
    session: PiAgentSession,
    generation: SessionNotificationGeneration
  ): void {
    session.extensionRunner.setUIContext(
      this.sessionUiContext(session, generation),
      "rpc"
    );
  }

  private sessionUiContext(
    session: PiAgentSession,
    generation: SessionNotificationGeneration | undefined
  ): ExtensionUIContext {
    const baseUiContext = session.extensionRunner.getUIContext();
    const notify: ExtensionUIContext["notify"] = (message, type) => {
      if (generation === undefined) {
        this.events.publish(session.sessionId, {
          type: "command.output",
          level: type === "error" ? "error" : "info",
          message,
        });
        return;
      }
      const added = this.notificationStore.addNotification(
        generation,
        message,
        type
      );
      this.publishNotificationMutations(added.mutations);
      if (added.notification === undefined) return;
      this.events.publish(session.sessionId, {
        type: "command.output",
        level: type === "error" ? "error" : "info",
        message,
        notificationId: added.notification.id,
      });
    };
    // PI WEBUI owns the browser-facing notification and text-formatting
    // boundaries. Delegate every other UI method to Pi's headless defaults so
    // unsupported dialogs cancel safely instead of hanging.
    return new Proxy(baseUiContext, {
      get(target, property, receiver): unknown {
        if (property === "notify") return notify;
        if (property === "theme") return plainTextTheme;
        const value: unknown = Reflect.get(target, property, receiver);
        return value;
      },
    });
  }

  private publishNotificationMutations(
    mutations: readonly SessionNotificationMutation[]
  ): void {
    for (const mutation of mutations) {
      this.events.publish(mutation.sessionId, mutation.inboxEvent);
      this.events.publishNotificationSummary(mutation.summaryEvent);
    }
  }

  private async prepareUnreadRuntimeRebind(
    previous: PiAgentSession,
    next: PiAgentSession
  ): Promise<void> {
    const previousCwd = canonicalizeStoredCwd(previous.sessionManager.getCwd());
    this.unreadStore.forgetActivity(previous.sessionId, previousCwd);
    const nextCwd = canonicalizeStoredCwd(next.sessionManager.getCwd());
    if (
      previous.sessionId === next.sessionId &&
      cwdPathsEqual(previousCwd, nextCwd)
    )
      return;
    await this.publishUnreadMutations(
      this.unreadStore.forgetSession(previous.sessionId, previousCwd)
    );
  }

  private forgetUnreadActivity(session: PiAgentSession): void {
    this.unreadStore.forgetActivity(
      session.sessionId,
      canonicalizeStoredCwd(session.sessionManager.getCwd())
    );
  }

  private async forgetUnreadSessions(
    identities: readonly { sessionId: string; cwd: string }[]
  ): Promise<void> {
    const mutations: SessionUnreadMutation[] = [];
    for (const identity of identities) {
      mutations.push(
        ...this.unreadStore.forgetSession(
          identity.sessionId,
          canonicalizeStoredCwd(identity.cwd)
        )
      );
    }
    await this.publishUnreadMutations(mutations);
  }

  private observeUnreadActivityState(session: PiAgentSession): void {
    const mutations = this.unreadStore.observeActivityState(
      session.sessionId,
      canonicalizeStoredCwd(session.sessionManager.getCwd()),
      this.hasActiveWork(session)
    );
    if (mutations.length === 0) return;
    void this.publishUnreadMutations(mutations).catch(() => undefined);
  }

  private publishUnreadMutations(
    mutations: readonly SessionUnreadMutation[]
  ): Promise<void> {
    this.enqueueUnreadMutations(mutations);
    this.unreadPublicationFlushRequested = true;
    if (
      this.unreadPublication === undefined &&
      this.unreadPublicationRetryTimer !== undefined
    ) {
      const failure = this.unreadPublicationFailure;
      return Promise.reject(
        failure instanceof Error
          ? failure
          : new Error("Session unread publication is awaiting retry", {
              cause: failure,
            })
      );
    }
    return this.ensureUnreadPublication();
  }

  private ensureUnreadPublication(): Promise<void> {
    const existing = this.unreadPublication;
    if (existing !== undefined) return existing;

    const publication = this.drainUnreadPublication();
    this.unreadPublication = publication;
    void publication.then(
      () => {
        if (this.unreadPublication === publication)
          this.unreadPublication = undefined;
      },
      (error: unknown) => {
        if (this.unreadPublication === publication)
          this.unreadPublication = undefined;
        this.unreadPublicationFailure = error;
        this.logger.info(
          { error: error instanceof Error ? error.message : String(error) },
          "failed to publish durable session unread mutations"
        );
        this.scheduleUnreadPublicationRetry();
      }
    );
    return publication;
  }

  private async drainUnreadPublication(): Promise<void> {
    while (
      this.unreadPublicationFlushRequested ||
      this.pendingUnreadMutations.length > 0
    ) {
      this.unreadPublicationFlushRequested = false;
      const batch = this.pendingUnreadMutations.splice(0);
      let publishedCount = 0;
      try {
        await this.unreadStore.flush();
        for (const mutation of batch) {
          this.events.publishGlobal(mutation.event);
          publishedCount += 1;
        }
      } catch (error: unknown) {
        this.prependUnreadMutations(batch.slice(publishedCount));
        this.unreadPublicationFlushRequested = true;
        throw error;
      }
      this.unreadPublicationFailure = undefined;
      this.clearUnreadPublicationRetry();
    }
  }

  private enqueueUnreadMutations(
    mutations: readonly SessionUnreadMutation[]
  ): void {
    this.pendingUnreadMutations.push(...mutations);
    this.trimPendingUnreadMutations();
  }

  private prependUnreadMutations(
    mutations: readonly SessionUnreadMutation[]
  ): void {
    this.pendingUnreadMutations.unshift(...mutations);
    this.trimPendingUnreadMutations();
  }

  private trimPendingUnreadMutations(): void {
    const excess =
      this.pendingUnreadMutations.length - MAX_PENDING_UNREAD_MUTATIONS;
    if (excess > 0) this.pendingUnreadMutations.splice(0, excess);
  }

  private scheduleUnreadPublicationRetry(): void {
    if (
      this.unreadPublicationStopped ||
      this.unreadPublicationRetryTimer !== undefined
    )
      return;
    const delay = this.unreadPublicationRetryDelayMs;
    this.unreadPublicationRetryDelayMs = Math.min(
      Math.max(delay * 2, this.unreadPublicationRetryInitialMs),
      Math.max(
        MAX_UNREAD_PUBLICATION_RETRY_MS,
        this.unreadPublicationRetryInitialMs
      )
    );
    this.unreadPublicationRetryTimer = setTimeout(() => {
      this.unreadPublicationRetryTimer = undefined;
      void this.ensureUnreadPublication().catch(() => undefined);
    }, delay);
    this.unreadPublicationRetryTimer.unref();
  }

  private clearUnreadPublicationRetry(): void {
    if (this.unreadPublicationRetryTimer !== undefined)
      clearTimeout(this.unreadPublicationRetryTimer);
    this.unreadPublicationRetryTimer = undefined;
    this.unreadPublicationRetryDelayMs = this.unreadPublicationRetryInitialMs;
  }

  private bindRuntime(
    active: ActiveSession<PiSessionRuntime>,
    session: PiAgentSession = active.runtime.session,
    admission?: SessionOpenAdmission
  ): void {
    this.assertSessionCreationAllowed(session, admission);
    active.unsubscribe();
    for (const [sessionId, candidate] of this.active.entries()) {
      if (candidate === active) {
        this.active.delete(sessionId);
        if (sessionId !== session.sessionId)
          this.clearCompactionPromptQueue(sessionId);
      }
    }
    active.unsubscribe = session.subscribe((event) => {
      this.recordGenerationMetrics(session, event);
      this.events.publish(session.sessionId, toClientEvent(event));
      this.publishActivityForEvent(session, event);
      const eventType = getString(event, "type");
      if (eventType === "compaction_end")
        this.scheduleCompactionQueueDrain(session.sessionId);
      if (eventType === "agent_start" || eventType === "agent_end")
        this.scheduleCompactionQueueDrain(session.sessionId);
      this.publishStatus(session);
      this.updateSubsessionTracking(session);
    });
    const previous = this.active.get(session.sessionId);
    if (previous !== undefined && previous !== active)
      this.retireResourceGeneration(previous.runtime.session);
    this.active.set(session.sessionId, active);
  }

  /**
   * Track a response only while its assistant message is live. Positive
   * provider usage takes precedence; otherwise use Pi Web's streamed-content
   * estimate so providers that report usage only at completion still have live
   * dock metrics. Clear the metric when the response or agent ends.
   */
  private recordGenerationMetrics(
    session: PiAgentSession,
    event: unknown
  ): void {
    const eventType = getString(event, "type");
    if (eventType === "agent_start" || eventType === "agent_end") {
      this.generationMetrics.delete(session);
      return;
    }

    const message = getProperty(event, "message");
    if (getString(message, "role") !== "assistant") return;

    if (eventType === "message_start") {
      this.generationMetrics.delete(session);
      this.recordGenerationProgress(session, message);
      return;
    }
    if (eventType === "message_end") {
      this.generationMetrics.delete(session);
      return;
    }
    if (eventType === "message_update")
      this.recordGenerationProgress(session, message);
  }

  private recordGenerationProgress(
    session: PiAgentSession,
    message: unknown
  ): void {
    const current = this.generationMetrics.get(session);
    const providerTokens = providerOutputTokens(message);
    const estimatedTokens =
      providerTokens === undefined && current?.estimated !== false
        ? estimatedOutputTokens(message)
        : undefined;
    const outputTokens =
      providerTokens ??
      (current?.estimated === false ? current.outputTokens : estimatedTokens);
    if (outputTokens === undefined) return;

    this.generationMetrics.set(session, {
      startedAt: current?.startedAt ?? this.now().getTime(),
      outputTokens,
      estimated: providerTokens === undefined && current?.estimated !== false,
    });
  }

  private generationForStatus(
    session: PiAgentSession
  ): ClientSessionStatus["generation"] | undefined {
    const metrics = this.generationMetrics.get(session);
    if (metrics === undefined) return undefined;

    const elapsedMs = this.now().getTime() - metrics.startedAt;
    const tokensPerSecond =
      elapsedMs >= MIN_GENERATION_RATE_ELAPSED_MS
        ? (metrics.outputTokens * 1_000) / elapsedMs
        : undefined;
    return {
      outputTokens: metrics.outputTokens,
      ...(tokensPerSecond === undefined || !Number.isFinite(tokensPerSecond)
        ? {}
        : { tokensPerSecond }),
      ...(metrics.estimated ? { estimated: true } : {}),
    };
  }

  private scheduleCompactionQueueDrain(sessionId: string, delayMs = 0): void {
    if (
      !this.compactionPromptQueues.has(sessionId) ||
      this.compactionDrainTimers.has(sessionId)
    )
      return;
    const timer = setTimeout(() => {
      this.compactionDrainTimers.delete(sessionId);
      this.drainCompactionPromptQueue(sessionId);
    }, delayMs);
    this.compactionDrainTimers.set(sessionId, timer);
  }

  private drainCompactionPromptQueue(sessionId: string): void {
    const active = this.active.get(sessionId);
    if (active === undefined) return;
    const { session } = active.runtime;
    if (session.isCompacting || this.isModelPolicyMutationActive(session)) {
      this.scheduleCompactionQueueDrain(sessionId, 100);
      return;
    }

    if (session.isStreaming) {
      const queued = this.takeCompactionPromptQueue(sessionId);
      if (queued.length === 0) return;
      this.publishStatus(session);
      for (const prompt of queued)
        void this.submitPrompt(
          session,
          prompt.text,
          prompt.kind,
          prompt.images,
          prompt.echoUserMessage ?? true
        );
      return;
    }

    const prompt = this.shiftCompactionPrompt(sessionId);
    if (prompt === undefined) return;
    this.publishStatus(session);
    const submitted = this.submitPrompt(
      session,
      prompt.text,
      undefined,
      prompt.images,
      prompt.echoUserMessage ?? true
    );
    void submitted.finally(() => {
      this.scheduleCompactionQueueDrain(sessionId);
    });
  }

  private takeCompactionPromptQueue(sessionId: string): QueuedPrompt[] {
    const queued = this.compactionPromptQueues.get(sessionId) ?? [];
    this.compactionPromptQueues.delete(sessionId);
    return queued;
  }

  private shiftCompactionPrompt(sessionId: string): QueuedPrompt | undefined {
    const queue = this.compactionPromptQueues.get(sessionId);
    const prompt = queue?.shift();
    if (queue === undefined || queue.length === 0)
      this.compactionPromptQueues.delete(sessionId);
    return prompt;
  }

  private clearCompactionPromptQueue(sessionId: string): void {
    this.compactionPromptQueues.delete(sessionId);
    const timer = this.compactionDrainTimers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.compactionDrainTimers.delete(sessionId);
    }
  }

  private clearCompactionDrainTimers(): void {
    for (const timer of this.compactionDrainTimers.values())
      clearTimeout(timer);
    this.compactionDrainTimers.clear();
  }

  /** Logs one naming-config problem per daemon lifetime. */
  private reportSessionNamingConfigProblem(error: string | undefined): void {
    if (error === undefined || this.sessionNamingConfigLogged) return;
    this.sessionNamingConfigLogged = true;
    this.logger.info({ error }, "ignoring invalid session naming config");
  }

  private maybeGenerateSessionName(
    session: PiAgentSession,
    firstMessage: string
  ): void {
    if (
      session.sessionName !== undefined ||
      session.messages.length !== 0 ||
      session.isStreaming ||
      session.isCompacting
    )
      return;

    const deterministicName = deterministicSessionName(firstMessage);
    if (deterministicName !== undefined) {
      this.applyGeneratedSessionName(session, deterministicName);
      return;
    }

    const model = session.model;
    if (model === undefined) return;

    const naming = this.sessionNaming();

    void runWithUtilityModelFallback(
      this.utilityModelResolver,
      "lightweight",
      { model, thinkingLevel: "minimal" },
      async (attempt) => {
        const result = await generateShortSessionName(
          session.agent.streamFunction,
          attempt.model,
          firstMessage,
          naming
        );
        if (result.ok) return result;
        this.logger.info(
          {
            provider: attempt.model.provider,
            modelId: attempt.model.id,
            reason: result.reason,
          },
          "utility title model rejected"
        );
        return undefined;
      },
      (attempt, error) => {
        this.logger.info(
          {
            provider: attempt.model.provider,
            modelId: attempt.model.id,
            thinkingLevel: attempt.thinkingLevel,
            error: error instanceof Error ? error.message : String(error),
          },
          "utility title model failed"
        );
      },
      (attempt) => ({ ...attempt, thinkingLevel: "off" })
    )
      .then((result) => {
        this.applyGeneratedSessionName(
          session,
          result?.title ?? fallbackSessionName(firstMessage, naming?.maxLength)
        );
      })
      .catch((error: unknown) => {
        this.logger.info(
          {
            sessionId: session.sessionId,
            error: error instanceof Error ? error.message : String(error),
          },
          "failed to apply generated session name"
        );
      });
  }

  private applyGeneratedSessionName(
    session: PiAgentSession,
    name: string | undefined
  ): void {
    if (name === undefined || session.sessionName !== undefined) return;
    // Title generation is an out-of-band request that can resolve long after the
    // session was closed (archive, restore, reload, discard). Naming a closed
    // session appends a session_info entry to a session file that pi-webui may
    // have just removed; the SDK's append recreates that path as a headerless
    // one-line file that nothing can parse afterwards.
    if (!this.isCurrentActiveSession(session)) return;
    if (this.treeNavigations.has(session)) {
      this.deferredGeneratedSessionNames.set(session, name);
      return;
    }
    const result = this.writeSessionMetadata(
      session,
      "generated session name",
      () => { session.setSessionName(name); }
    );
    if (result.status === "written") this.publishSessionName(session);
  }

  private flushDeferredTreeNavigationWork(session: PiAgentSession): void {
    const generatedName = this.deferredGeneratedSessionNames.get(session);
    this.deferredGeneratedSessionNames.delete(session);
    if (generatedName !== undefined) {
      try {
        this.applyGeneratedSessionName(session, generatedName);
      } catch (error: unknown) {
        this.logger.info(
          {
            sessionId: session.sessionId,
            error: error instanceof Error ? error.message : String(error),
          },
          "failed to apply deferred session name"
        );
      }
    }

    const notifications =
      this.deferredSubsessionNotifications.get(session) ?? [];
    this.deferredSubsessionNotifications.delete(session);
    for (const notification of notifications) {
      void this.deliverSubsessionNotification(session, notification).catch(
        (error: unknown) => {
          this.logSubsessionNotificationFailure(
            notification.parentId,
            notification.childId,
            error
          );
        }
      );
    }
  }

  applyAuthChange(change: AuthChange = {}): void {
    // AuthService refreshes the shared runtime after login()/logout() before it
    // emits the change (Pi 0.84+ no longer refreshes internally), so no refresh
    // is needed here. Keeping this synchronous also lets every active session
    // observe the same committed auth snapshot.
    for (const active of this.active.values()) {
      const { session } = active.runtime;
      this.syncCurrentModelAuthWarning(session, change.removedProviderId);
      this.publishStatus(session);
    }
  }

  private syncCurrentModelAuthWarning(
    session: PiAgentSession,
    removedProviderId: string | undefined
  ): void {
    const model = session.model;
    if (model === undefined) return;
    if (model.provider === "unknown" && model.id === "unknown") return;
    const warningKey = authLossWarningKey(
      session.sessionId,
      model.provider,
      model.id
    );
    const registered = session.modelRuntime.getModel(model.provider, model.id);
    if (registered === undefined) return;
    if (session.modelRuntime.hasConfiguredAuth(model.provider)) {
      this.authLossWarnings.delete(warningKey);
      return;
    }
    if (
      removedProviderId === undefined ||
      model.provider !== removedProviderId ||
      this.authLossWarnings.has(warningKey)
    )
      return;
    this.authLossWarnings.add(warningKey);
    this.events.publish(session.sessionId, {
      type: "command.output",
      level: "error",
      message: `Authentication for ${model.provider}/${model.id} was removed. Use /model to select another model.`,
    });
  }

  private clearAuthLossWarningsForSession(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of this.authLossWarnings) {
      if (key.startsWith(prefix)) this.authLossWarnings.delete(key);
    }
  }

  private publishSessionName(session: PiAgentSession): void {
    const event =
      session.sessionName === undefined
        ? ({ type: "session.name", sessionId: session.sessionId } as const)
        : ({
            type: "session.name",
            sessionId: session.sessionId,
            name: session.sessionName,
          } as const);
    this.events.publish(session.sessionId, event);
    this.events.publishGlobal(event);
  }

  private publishHeartbeats(): void {
    for (const active of this.active.values()) {
      const { session } = active.runtime;
      // Re-evaluate subsession completion here too: agent_end can arrive while
      // the session still reports active work transiently, so the event-driven
      // latch may not fire. The heartbeat re-checks once the session settles.
      this.updateSubsessionTracking(session);
      const activity = this.activities.get(session.sessionId);
      if (!this.hasActiveWork(session)) {
        if (activity?.phase === "active") this.publishStatus(session);
        continue;
      }
      this.publishStatus(session);
      if (activity?.phase === "active")
        this.publishActivity(
          session,
          activity.label,
          "active",
          activity.detail
        );
      else
        this.publishActivity(
          session,
          this.activityLabelFromStatus(session),
          "active"
        );
    }
  }

  private activityLabelFromStatus(session: PiAgentSession): string {
    if (this.treeNavigations.has(session)) return "navigating session tree";
    if (this.isSessionEntryMutationActive(session)) return "updating session";
    if (session.isCompacting) return "compacting";
    if (session.isBashRunning) return "running bash";
    if (session.isStreaming) return "agent running";
    if (this.pendingMessageCount(session) > 0) return "queued";
    return "active";
  }

  private hasActiveWork(session: PiAgentSession): boolean {
    return (
      this.treeNavigations.has(session) ||
      this.isSessionEntryMutationActive(session) ||
      this.isTreeExclusiveOperationActive(session) ||
      sessionHasActiveWork(
        session,
        this.compactionQueuedMessages(session.sessionId).length
      )
    );
  }

  private async runSessionFork<T extends { cancelled: boolean }>(
    source: PiAgentSession,
    operation: () => Promise<T>
  ): Promise<T> {
    // Called inside the tree-exclusive lock. A rejected SDK fork may already
    // have committed history, even if teardown prevented createRuntime running.
    const hasDurableCommit = await captureDurableForkCommit(source.sessionManager);
    const active = this.active.get(source.sessionId);
    let result: T | undefined;
    try {
      result = await operation();
      // Forking before the first user message succeeds with a new live runtime
      // but no JSONL yet. Commands return that identity too, so it must join the
      // same authoritative live catalog as starts before broadcasting invalidation.
      if (!result.cancelled && active !== undefined) {
        this.rememberPublishedSession(clientSessionFromRuntime(active.runtime));
      }
      return result;
    } finally {
      if (
        result?.cancelled === false ||
        (result === undefined && await hasDurableCommit())
      ) this.publishSessionsChanged([source.sessionManager.getCwd()]);
    }
  }

  private async runTreeExclusiveOperation<T>(
    targets: readonly TreeExclusiveOperationTarget[],
    activeError: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const sessionIds = new Set<string>();
    const runtimes = new Set<PiSessionRuntime>();
    const sessions = new Set<PiAgentSession>();
    for (const target of targets) {
      const runtime =
        target.runtime ??
        (target.session === undefined
          ? undefined
          : this.activeRuntimeForSession(target.session));
      const session = target.session ?? runtime?.session;
      if (session !== undefined) {
        if (this.treeNavigations.has(session)) throw new Error(activeError);
        this.assertSessionWritable(session);
        if (this.hasActiveWork(session)) throw new Error(activeError);
      }
      sessionIds.add(target.sessionId);
      if (runtime !== undefined) runtimes.add(runtime);
      if (session !== undefined) sessions.add(session);
    }

    for (const sessionId of sessionIds) {
      this.treeExclusiveSessionOperationCounts.set(
        sessionId,
        (this.treeExclusiveSessionOperationCounts.get(sessionId) ?? 0) + 1
      );
    }
    for (const runtime of runtimes) {
      this.treeExclusiveRuntimeOperationCounts.set(
        runtime,
        (this.treeExclusiveRuntimeOperationCounts.get(runtime) ?? 0) + 1
      );
    }
    for (const session of sessions) this.observeUnreadActivityState(session);

    try {
      return await operation();
    } finally {
      for (const runtime of runtimes)
        decrementWeakCount(this.treeExclusiveRuntimeOperationCounts, runtime);
      for (const sessionId of sessionIds)
        decrementMapCount(this.treeExclusiveSessionOperationCounts, sessionId);
      for (const session of sessions) {
        if (this.isCurrentActiveSession(session))
          this.observeUnreadActivityState(session);
      }
    }
  }

  private isTreeExclusiveSessionIdentityActive(sessionId: string): boolean {
    return (this.treeExclusiveSessionOperationCounts.get(sessionId) ?? 0) > 0;
  }

  private isTreeExclusiveOperationActive(session: PiAgentSession): boolean {
    if (this.isTreeExclusiveSessionIdentityActive(session.sessionId))
      return true;
    const runtime = this.activeRuntimeForSession(session);
    return (
      runtime !== undefined &&
      (this.treeExclusiveRuntimeOperationCounts.get(runtime) ?? 0) > 0
    );
  }

  private activeRuntimeForSession(
    session: PiAgentSession
  ): PiSessionRuntime | undefined {
    for (const active of new Set(this.active.values())) {
      if (active.runtime.session === session) return active.runtime;
    }
    return undefined;
  }

  private assertTreeNavigationInactive(
    session: PiAgentSession,
    action: string
  ): void {
    if (this.treeNavigations.has(session))
      throw new Error(
        `Cannot ${action} while session tree navigation is active`
      );
  }

  private async runSessionEntryMutation<T>(
    session: PiAgentSession,
    action: string,
    operation: () => Promise<T>
  ): Promise<T> {
    this.beginSessionEntryMutation(session, action);
    try {
      return await operation();
    } finally {
      this.endSessionEntryMutation(session);
    }
  }

  private beginSessionEntryMutation(
    session: PiAgentSession,
    action: string
  ): void {
    this.assertTreeNavigationInactive(session, action);
    this.assertSessionWritable(session);
    this.sessionEntryMutationCounts.set(
      session,
      (this.sessionEntryMutationCounts.get(session) ?? 0) + 1
    );
    this.observeUnreadActivityState(session);
  }

  private endSessionEntryMutation(session: PiAgentSession): void {
    const remaining = (this.sessionEntryMutationCounts.get(session) ?? 1) - 1;
    if (remaining <= 0) this.sessionEntryMutationCounts.delete(session);
    else this.sessionEntryMutationCounts.set(session, remaining);
    this.observeUnreadActivityState(session);
  }

  private isSessionEntryMutationActive(session: PiAgentSession): boolean {
    return (this.sessionEntryMutationCounts.get(session) ?? 0) > 0;
  }

  private publishActivityForEvent(
    session: PiAgentSession,
    event: unknown
  ): void {
    const eventType = getString(event, "type");
    if (eventType === undefined) return;
    if (eventType === "agent_start") {
      this.publishActivity(session, "agent running", "active");
      return;
    }
    if (eventType === "agent_end") {
      this.publishActivity(session, "idle", "idle");
      setTimeout(() => {
        this.publishActivity(session, "idle", "idle");
        this.publishStatus(session);
      }, 250);
      return;
    }
    if (eventType === "turn_end") {
      this.publishActivity(session, "turn complete", "idle");
      return;
    }
    if (eventType === "message_start") {
      this.publishActivity(session, "message started", "active");
      return;
    }
    if (eventType === "message_end") {
      this.publishActivity(session, "message complete", "idle");
      return;
    }
    if (eventType === "message_update") {
      this.publishActivity(session, "receiving response", "active");
      return;
    }
    if (eventType === "tool_execution_start") {
      this.publishActivity(
        session,
        "running tool",
        "active",
        getString(event, "toolName")
      );
      return;
    }
    if (eventType === "tool_execution_end") {
      const isError = getBoolean(event, "isError") === true;
      this.publishActivity(
        session,
        isError ? "tool failed" : "tool complete",
        isError ? "error" : "idle",
        getString(event, "toolName")
      );
      return;
    }
    if (eventType === "bash_execution_start") {
      this.publishActivity(session, "running bash", "active");
      return;
    }
    if (eventType === "bash_execution_end") {
      this.publishActivity(session, "bash complete", "idle");
      return;
    }
    if (this.hasActiveWork(session))
      this.publishActivity(session, eventType.replaceAll("_", " "), "active");
  }

  private publishActivity(
    session: PiAgentSession,
    label: string,
    phase: "active" | "idle" | "error",
    detail?: string
  ): void {
    const at = new Date().toISOString();
    const stored =
      detail === undefined
        ? { phase, label, at }
        : { phase, label, detail, at };
    this.activities.set(session.sessionId, stored);
    const activity =
      detail === undefined
        ? { sessionId: session.sessionId, phase, label, at }
        : { sessionId: session.sessionId, phase, label, detail, at };
    this.workspaceActivity?.applySessionActivity(
      session.sessionManager.getCwd(),
      activity
    );
    this.events.publish(session.sessionId, {
      type: "activity.update",
      activity,
    });
    this.events.publishGlobal({ type: "activity.update", activity });
    this.observeUnreadActivityState(session);
  }

  private publishStatus(session: PiAgentSession): void {
    const status = this.statusFromSession(session);
    this.clearStaleActiveActivity(session);
    this.workspaceActivity?.applySessionStatus(
      session.sessionManager.getCwd(),
      status
    );
    this.events.publish(session.sessionId, { type: "status.update", status });
    this.events.publishGlobal({ type: "status.update", status });
    this.observeUnreadActivityState(session);
  }

  private clearStaleActiveActivity(session: PiAgentSession): void {
    const current = this.activities.get(session.sessionId);
    if (current?.phase !== "active" || this.hasActiveWork(session)) return;
    const at = new Date().toISOString();
    const stored = { phase: "idle" as const, label: "idle", at };
    this.activities.set(session.sessionId, stored);
    const activity = { sessionId: session.sessionId, ...stored };
    this.events.publish(session.sessionId, {
      type: "activity.update",
      activity,
    });
    this.events.publishGlobal({ type: "activity.update", activity });
  }

  /**
   * Read-only capability view for `get_model_policy`, built from the session's
   * own cached inspection so it cannot disagree with what the HTTP route reports.
   */
  private modelPolicyCapability(
    sessionId: string
  ): ModelPolicyCapabilityResult {
    // The tool only ever asks about its own session, which is live by definition
    // while a tool call is executing. A miss means the runtime was torn down
    // mid-call, which is a terminal read failure rather than a policy answer.
    const session = this.active.get(sessionId)?.runtime.session;
    if (session === undefined)
      throw new Error(`Session ${sessionId} is not active`);
    const inspection = this.inspectAndCacheSessionModelPolicy(session);
    return buildModelPolicyCapability({
      policy: inspection.kind === "invalid" ? undefined : inspection.policy,
      currentRuntime: this.exactSelectionFromSession(session),
      ladder: this.modelTierRegistry.validate(),
      resolveTier: (tier) => {
        const resolved = this.modelTierRegistry.resolve(tier);
        return {
          model: { provider: resolved.model.provider, id: resolved.model.id },
          thinkingLevel: resolved.thinkingLevel,
        };
      },
      blockedReason: this.modelPolicyBlockedReason(session),
    });
  }

  private exactSelectionFromSession(
    session: PiAgentSession
  ): ExactModelSelection {
    const model = session.model;
    if (
      model === undefined ||
      typeof model.provider !== "string" ||
      model.provider.trim() === "" ||
      typeof model.id !== "string" ||
      model.id.trim() === ""
    ) {
      throw new Error(
        "Session model policy requires a resolved runtime model provider and id"
      );
    }
    if (
      typeof session.thinkingLevel !== "string" ||
      session.thinkingLevel.trim() === ""
    ) {
      throw new Error(
        "Session model policy requires a resolved runtime thinking level"
      );
    }
    return {
      model: { provider: model.provider, id: model.id },
      thinkingLevel: session.thinkingLevel,
    };
  }

  private sessionTranscriptEntries(session: PiAgentSession): readonly unknown[] {
    return session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch();
  }

  private async confirmedPolicySnapshot(
    ref: PiSessionLookup
  ): Promise<ConfirmedPolicySnapshot> {
    const session = await this.getOrOpen(ref);
    const sessionFile = session.sessionManager.getSessionFile();
    const persisted = sessionFileExists(sessionFile);
    const manager = persisted
      ? this.sessionManager.open(sessionFile)
      : session.sessionManager;
    // Creation provenance belongs to the durable root file, even when its original entry is not on the
    // currently selected conversation branch. The model policy now reads the same session-level list.
    const entries = manager.getEntries?.() ?? manager.getBranch();
    const creationSource = inspectSessionCreationSource(entries);
    return {
      cwd: canonicalizeStoredCwd(manager.getCwd()),
      creationSource,
      persisted,
      rootEligibility: this.sessionCreationRootEligibility(
        manager,
        creationSource
      ),
      modelPolicy: inspectSessionModelPolicy(
        entries,
        this.exactSelectionFromSession(session)
      ),
      transitionInFlight: this.isModelPolicyMutationActive(session),
    };
  }

  private sessionCreationRootEligibility(
    manager: PiSessionManager,
    source: ReturnType<typeof inspectSessionCreationSource>
  ): SessionCreationRootEligibility {
    const sessionFile = manager.getSessionFile();
    const header = manager.getHeader?.();
    if (sessionFile === undefined || sessionFile === "") {
      return {
        kind: "ineligible",
        reason: "the session has no durable transcript path",
      };
    }
    if (header === undefined || header === null || typeof header.id !== "string") {
      return {
        kind: "ineligible",
        reason: "the session header does not identify its root",
      };
    }
    if (header.id !== manager.getSessionId()) {
      return {
        kind: "ineligible",
        reason: "the session header id does not match the opened session",
      };
    }
    return inspectSessionCreationRootEligibility(source, {
      sessionId: header.id,
      sessionFile,
      ...(header.parentSession === undefined
        ? {}
        : { parentSession: header.parentSession }),
    });
  }

  private inspectAndCacheSessionModelPolicy(
    session: PiAgentSession
  ): SessionModelPolicyInspection {
    const inspection = inspectSessionModelPolicy(
      this.sessionTranscriptEntries(session),
      this.exactSelectionFromSession(session)
    );
    const ladderValidation = this.modelTierRegistry.validate();
    this.modelPolicyInspections.set(session, inspection);
    this.modelPolicyLadderValidations.set(session, ladderValidation);
    if (inspection.kind === "invalid")
      this.modelPolicyEntryReasons.set(session, inspection.reason);
    else this.modelPolicyEntryReasons.delete(session);
    return inspection;
  }

  /** Effective block: an unproven runtime restoration outranks an entry defect. */
  private modelPolicyBlockedReason(
    session: PiAgentSession
  ): string | undefined {
    const block = this.modelPolicyRuntimeBlocks.get(session.sessionId);
    if (block !== undefined) return `MODEL_POLICY_BLOCKED: ${block.reason}`;
    return this.modelPolicyEntryReasons.get(session);
  }

  /**
   * Restore the session's recorded Exact selection or re-resolve its active
   * Tiered policy into a fresh runtime. Runs after `createServices` has
   * registered extension providers/models and before `createFromServices`, so
   * a virtual or extension model is resolvable.
   */
  private async prepareSessionRuntimeRestore(input: {
    sessionId: string;
    sessionManager: PiSessionManager;
    modelRuntime: ModelRuntime;
    explicitModel?: AgentModel;
    explicitThinkingLevel?: ClientThinkingLevel;
  }): Promise<{ model?: AgentModel; thinkingLevel?: ClientThinkingLevel }> {
    if (
      input.explicitModel !== undefined ||
      input.explicitThinkingLevel !== undefined
    ) {
      return {};
    }

    const entries =
      input.sessionManager.getEntries?.() ?? input.sessionManager.getBranch();
    const recordedSelection = inspectSessionRuntimeSelection(entries);
    const persistedPolicy = readPersistedSessionModelPolicy(entries);
    let selection: SessionRuntimeSelectionInspection = recordedSelection;
    if (
      persistedPolicy.kind === "persisted" &&
      persistedPolicy.policy.mode === "tiered"
    ) {
      selection =
        persistedPolicy.policy.tier === undefined
          ? { kind: "invalid", reason: "tiered policy is missing a canonical tier" }
          : await this.resolveTieredSessionRuntimeSelection(
              input.sessionId,
              input.modelRuntime,
              persistedPolicy.policy.tier,
            );
    }
    if (selection.kind === "none") return {};

    let boundModel: AgentModel | undefined;
    let resolvedModel:
      | { provider: string; id: string; thinkingLevels: readonly string[] }
      | undefined;
    if (selection.kind === "selection") {
      const bound = await this.resolveSessionRuntimeRestoreModel(
        input.modelRuntime,
        input.sessionId,
        selection.model
      );
      boundModel = bound?.model;
      resolvedModel =
        bound === undefined
          ? undefined
          : {
              provider: bound.model.provider,
              id: bound.model.id,
              thinkingLevels: bound.thinkingLevels,
            };
    }

    const existingBlock = this.modelPolicyRuntimeBlocks.get(input.sessionId);
    const plan = planSessionRuntimeRestore({
      selection,
      persistedPolicy,
      ...(resolvedModel === undefined ? {} : { resolvedModel }),
      ...(existingBlock === undefined ? {} : { existingBlock }),
    });

    // A message-less blocked transcript takes Pi's new-session branch and gains
    // its fallback model/thinking pair, so a later credentials-return open reads
    // a disagreement and recovers only through an explicit policy update.
    if (plan.kind === "none") return {};
    if (plan.kind === "block") {
      this.modelPolicyRuntimeBlocks.set(input.sessionId, {
        cause: plan.cause,
        reason: plan.reason,
      });
      return {};
    }
    if (boundModel === undefined)
      throw new Error(
        "session runtime restore produced an apply plan without a bound model"
      );
    if (plan.clearSelectionUnavailable) {
      this.modelPolicyRuntimeBlocks.delete(input.sessionId);
    }
    const thinkingLevel =
      plan.thinkingLevel !== undefined && isKnownThinkingLevel(plan.thinkingLevel)
        ? plan.thinkingLevel
        : undefined;
    return {
      model: boundModel,
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    };
  }

  private async resolveTieredSessionRuntimeSelection(
    sessionId: string,
    modelRuntime: ModelRuntime,
    tier: ModelTier,
  ): Promise<SessionRuntimeSelectionInspection> {
    try {
      await modelRuntime.refresh({ allowNetwork: false });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.info(
        { sessionId, tier, error: message },
        "session runtime restore tier refresh failed"
      );
      return {
        kind: "invalid",
        reason: `tier ${tier} could not be resolved: ${message}`,
      };
    }

    try {
      const resolved = this.modelTierRegistry.resolve(tier);
      return {
        kind: "selection",
        model: { provider: resolved.model.provider, id: resolved.model.id },
        thinkingLevel: resolved.thinkingLevel,
      };
    } catch (error: unknown) {
      if (!(error instanceof TierResolutionError)) throw error;
      return { kind: "invalid", reason: error.message };
    }
  }

  /**
   * Bind the recorded selection to the runtime catalog. Resolves first, then
   * makes one `allowNetwork: false` refresh on a miss or a missing auth answer;
   * a refresh rejection is logged and treated as unbindable.
   */
  private async resolveSessionRuntimeRestoreModel(
    modelRuntime: ModelRuntime,
    sessionId: string,
    selection: { provider: string; id: string }
  ): Promise<{ model: AgentModel; thinkingLevels: readonly string[] } | undefined> {
    const bound = this.boundSessionRuntimeRestoreModel(modelRuntime, selection);
    if (bound !== undefined) return bound;
    try {
      await modelRuntime.refresh({ allowNetwork: false });
    } catch (error: unknown) {
      this.logger.info(
        {
          sessionId,
          model: `${selection.provider}/${selection.id}`,
          error: error instanceof Error ? error.message : String(error),
        },
        "session runtime restore model refresh failed"
      );
      return undefined;
    }
    return this.boundSessionRuntimeRestoreModel(modelRuntime, selection);
  }

  private boundSessionRuntimeRestoreModel(
    modelRuntime: ModelRuntime,
    selection: { provider: string; id: string }
  ): { model: AgentModel; thinkingLevels: readonly string[] } | undefined {
    const model = modelRuntime.getModel(selection.provider, selection.id);
    if (model === undefined || !modelRuntime.hasConfiguredAuth(model.provider)) return undefined;
    return { model, thinkingLevels: runtimeThinkingLevels(model) };
  }

  /** Root-session policy initialization, completed before the root is visible. */
  private async initializeSessionModelPolicy(
    session: PiAgentSession,
    initializer: SessionModelPolicyInitializer
  ): Promise<void> {
    const current: SessionModelPolicy = {
      mode: "exact",
      exact: this.exactSelectionFromSession(session),
    };
    if (initializer.kind === "runtime-default") {
      if (this.appendSessionModelPolicy(session, current).status === "suppressed")
        return;
      this.inspectAndCacheSessionModelPolicy(session);
      return;
    }
    if (initializer.kind === "legacy-update") {
      // Root creation reports failure through its own abort/dispose cleanup
      // rather than publishing a transition for a session no client has seen.
      const updated = await this.applySessionModelPolicy(
        session,
        current,
        initializer.update,
        {
          action: "initialize the session model policy",
        }
      );
      if (updated === undefined) return;
      return;
    }

    throw new Error(
      "A complete initial model policy requires durable plus-root initialization"
    );
  }

  /**
   * Resolve the requested complete policy, substituting the machine's
   * configured lightweight utility tuple when — and only when — the active
   * target fails with a recognized typed resolution error. A failure after the
   * resolve phase is never fallback-eligible.
   */
  private async resolveInitialSessionModelPolicy(
    session: PiAgentSession,
    requested: SessionModelPolicy
  ): Promise<{
    plan: SessionModelPolicyPlan;
    resolved: { model: AgentModel; selection: ExactModelSelection };
    fallback?: { requestedPolicy: SessionModelPolicy; reason: string };
  }> {
    // One pre-plan refresh makes tier planning and exact validation read the
    // same snapshot. A refresh failure propagates untouched.
    await session.modelRuntime.refresh({ allowNetwork: false });
    try {
      const requestedPlan = planSessionModelPolicyInitialization(
        requested,
        (tier) => {
          const resolved = this.modelTierRegistry.resolve(tier);
          return {
            model: { provider: resolved.model.provider, id: resolved.model.id },
            thinkingLevel: resolved.thinkingLevel,
          };
        }
      );
      // Only the active target is checked against the current runtime catalog.
      // The inactive branch remains remembered even when it is unavailable.
      const resolved = await this.resolveAvailableExactSelection(
        session,
        requestedPlan.target
      );
      return { plan: requestedPlan, resolved };
    } catch (error: unknown) {
      if (
        !(error instanceof TierResolutionError) &&
        !(error instanceof SessionModelPolicyResolutionError)
      ) {
        throw error;
      }
      const inspection = await this.utilityModelResolver.inspect("lightweight");
      const candidate = inspection.candidates[0];
      if (candidate === undefined) {
        throw initialPolicyUnavailableError(
          requested,
          error,
          inspection.unavailable
        );
      }
      const fallbackPlan = fallbackSessionModelPolicy(requested, {
        provider: candidate.model.provider,
        id: candidate.model.id,
        thinkingLevel: candidate.thinkingLevel,
      });
      try {
        const fallbackResolved = await this.resolveAvailableExactSelection(
          session,
          fallbackPlan.target
        );
        return {
          plan: fallbackPlan,
          resolved: fallbackResolved,
          fallback: {
            requestedPolicy: requested,
            reason: error instanceof Error ? error.message : String(error),
          },
        };
      } catch (fallbackError: unknown) {
        if (!(fallbackError instanceof SessionModelPolicyResolutionError)) {
          throw fallbackError;
        }
        throw initialPolicyUnavailableError(requested, error, undefined);
      }
    }
  }

  private async initializeCompleteSessionModelPolicy(
    session: PiAgentSession,
    policy: SessionModelPolicy,
    source: SessionCreationSource
  ): Promise<CompleteModelPolicyInitialization | undefined> {
    const { plan, resolved, fallback } =
      await this.resolveInitialSessionModelPolicy(session, policy);
    if (fallback !== undefined) {
      this.logger.info(
        {
          sessionId: session.sessionId,
          cwd: session.sessionManager.getCwd(),
          requestedPolicy: fallback.requestedPolicy,
          fallbackPolicy: plan.policy,
          reason: fallback.reason,
        },
        "session model policy fell back to the lightweight utility model"
      );
    }
    const settings = modelPolicySettingsPersistence(session.settingsManager);
    await settleModelPolicySettings(
      settings,
      "before complete session initialization"
    );
    this.assertModelPolicyMutationIdle(
      session,
      "initialize the session model policy"
    );
    const initialization: CompleteModelPolicyInitialization = {
      previousSelection: this.exactSelectionFromSession(session),
      previousSettings: captureModelPolicySettings(settings),
    };
    try {
      const completed = await this.runSessionModelPolicyMutation(
        session,
        "initialize the session model policy",
        async () => {
          await this.applyExactSelection(session, resolved);
          // Pi queues global default writes behind its setters and swallows their
          // storage failures, so prove durability before any transcript record
          // exists: everything after this point must be reversible.
          await settleModelPolicySettings(
            settings,
            "while applying initial model defaults"
          );
          if (this.appendSessionModelPolicy(session, plan.policy).status === "suppressed")
            return false;
          this.verifyPersistedSessionModelPolicy(session, plan.policy);
          if (this.appendSessionCreationSource(session, source).status === "suppressed")
            return false;
          await this.commitAndVerifyInitialSessionEntries(
            session,
            plan.policy
          );
          return true;
        }
      );
      if (!completed) {
        await this.rollbackCompleteSessionInitialization(session, initialization);
        return undefined;
      }
      this.inspectAndCacheSessionModelPolicy(session);
      return initialization;
    } catch (error: unknown) {
      const rollbackFailures =
        await this.rollbackCompleteSessionInitialization(
          session,
          initialization
        );
      throw completeInitializationFailure(error, rollbackFailures);
    }
  }

  private async rollbackCompleteSessionInitialization(
    session: PiAgentSession,
    initialization: CompleteModelPolicyInitialization
  ): Promise<Error[]> {
    const failures: Error[] = [];
    if (
      !(await this.restoreExactSelection(
        session,
        initialization.previousSelection
      ))
    ) {
      failures.push(
        new Error("the previous runtime model and thinking pair was not restored")
      );
    }
    try {
      await restoreModelPolicySettings(
        modelPolicySettingsPersistence(session.settingsManager),
        initialization.previousSettings
      );
    } catch (error: unknown) {
      failures.push(normalizeError(error));
    }
    try {
      await this.sessionManager.discardInitialEntries?.(
        session.sessionManager
      );
    } catch (error: unknown) {
      failures.push(normalizeError(error));
    }
    try {
      this.inspectAndCacheSessionModelPolicy(session);
    } catch (error: unknown) {
      failures.push(normalizeError(error));
    }
    return failures;
  }

  private async commitAndVerifyInitialSessionEntries(
    session: PiAgentSession,
    expectedPolicy: SessionModelPolicy
  ): Promise<void> {
    if (this.sessionManager.commitInitialEntries === undefined) {
      throw new Error(
        "Cannot durably commit the complete initial session policy and provenance"
      );
    }
    await this.sessionManager.commitInitialEntries(session.sessionManager);
    const sessionFile = session.sessionManager.getSessionFile();
    if (!sessionFileExists(sessionFile))
      throw new Error("Cannot verify the durable initial session transcript");
    const reopened = this.sessionManager.open(sessionFile);
    const entries = reopened.getEntries?.() ?? reopened.getBranch();
    const policyInspection = inspectSessionModelPolicy(
      entries,
      expectedPolicy.exact
    );
    if (
      policyInspection.kind !== "persisted" ||
      !sameSessionModelPolicy(policyInspection.policy, expectedPolicy)
    ) {
      throw new Error(
        "Cannot verify the complete initial session model policy after reopen"
      );
    }
    const sourceInspection = inspectSessionCreationSource(entries);
    if (sourceInspection.kind !== "valid") {
      throw new Error(
        "Cannot verify the session creation source after reopen"
      );
    }
    const rootEligibility = this.sessionCreationRootEligibility(
      reopened,
      sourceInspection
    );
    if (rootEligibility.kind !== "eligible") {
      throw new Error(
        `Cannot verify the durable plus-session root origin: ${rootEligibility.reason}`
      );
    }
  }

  /**
   * The single policy transition path. Validates the complete target before any
   * setter, re-checks that no conflicting work started during that async
   * validation, applies model then thinking under the serialized entry-mutation
   * seam, verifies the effective pair, and only then persists and caches.
   */
  private async applySessionModelPolicy(
    session: PiAgentSession,
    current: SessionModelPolicy,
    update: SessionModelPolicyUpdate,
    options: { action: string; onTransitionFailure?: (reason: string) => void }
  ): Promise<SessionModelPolicy | undefined> {
    const plan = planSessionModelPolicyUpdate(current, update, (tier) => {
      const resolved = this.modelTierRegistry.resolve(tier);
      return {
        model: { provider: resolved.model.provider, id: resolved.model.id },
        thinkingLevel: resolved.thinkingLevel,
      };
    });
    // Validation happens before the mutation opens, so a rejected target leaves
    // the runtime and the persisted policy untouched.
    const target = await this.resolveAvailableExactSelection(
      session,
      plan.target
    );
    // Refresh/validation awaited above, so a prompt or another mutation may have
    // started meanwhile. Re-check here — synchronously adjacent to the mutation
    // open, and *outside* it so the mutation is never its own conflict — to close
    // the await-to-setter race without touching tree-navigation behavior.
    this.assertModelPolicyMutationIdle(session, options.action);

    return this.runSessionModelPolicyMutation(
      session,
      "change session model policy",
      async () => {
        const previous = this.exactSelectionFromSession(session);
        try {
          await this.applyExactSelection(session, target);
          const persisted = this.appendSessionModelPolicy(session, plan.policy);
          if (persisted.status === "suppressed") return undefined;
        } catch (error: unknown) {
          const reason = error instanceof Error ? error.message : String(error);
          if (!(await this.restoreExactSelection(session, previous))) {
            this.modelPolicyRuntimeBlocks.set(session.sessionId, {
              cause: "runtime-tuple-unproven",
              reason: `${reason}; the previous model and thinking pair could not be restored`,
            });
          }
          this.inspectAndCacheSessionModelPolicy(session);
          options.onTransitionFailure?.(reason);
          throw error;
        }
        this.modelPolicyRuntimeBlocks.delete(session.sessionId);
        this.inspectAndCacheSessionModelPolicy(session);
        return plan.policy;
      }
    );
  }

  /**
   * Serialized policy-transition seam. Adds the policy-mutation marker on top of
   * the shared entry-mutation lifecycle so prompt submission can tell a transient
   * policy window apart from ordinary session work, and drains any prompt input
   * retained during that window once the tuple is settled again.
   */
  private async runSessionModelPolicyMutation<T>(
    session: PiAgentSession,
    action: string,
    operation: () => Promise<T>
  ): Promise<T> {
    this.assertModelPolicyMutationIdle(session, action);
    // Captured before the first setter runs, so this is the confirmed tuple the
    // window reports. Only the outermost mutation records it: a nested mutation
    // opens on an already-transient tuple, which would not be confirmed.
    if (!this.isModelPolicyMutationActive(session))
      this.recordConfirmedExactSelection(session);
    this.modelPolicyMutationCounts.set(
      session.sessionId,
      (this.modelPolicyMutationCounts.get(session.sessionId) ?? 0) + 1
    );
    try {
      return await this.runSessionEntryMutation(session, action, operation);
    } finally {
      decrementMapCount(this.modelPolicyMutationCounts, session.sessionId);
      if (!this.isModelPolicyMutationActive(session)) {
        // The tuple is settled again (applied, restored, or blocked), so live
        // runtime state is authoritative once more.
        this.modelPolicyConfirmedSelections.delete(session.sessionId);
        this.scheduleCompactionQueueDrain(session.sessionId);
      }
    }
  }

  /**
   * Remember the pre-transition tuple for the status projection. A session whose
   * runtime has no resolved model has no confirmed tuple to report; that case is
   * left to the existing `exactSelectionFromSession` failure rather than
   * substituting anything.
   */
  private recordConfirmedExactSelection(session: PiAgentSession): void {
    try {
      this.modelPolicyConfirmedSelections.set(
        session.sessionId,
        this.exactSelectionFromSession(session)
      );
    } catch {
      this.modelPolicyConfirmedSelections.delete(session.sessionId);
    }
  }

  private isModelPolicyMutationActive(session: PiAgentSession): boolean {
    return (this.modelPolicyMutationCounts.get(session.sessionId) ?? 0) > 0;
  }

  /**
   * Tell other clients a policy transition failed. Called after the failure state
   * (including any `MODEL_POLICY_BLOCKED`) is recorded and before the route error
   * propagates, so the published status already carries the blocked reason.
   */
  private publishModelPolicyTransitionFailure(
    session: PiAgentSession,
    reason: string
  ): void {
    this.publishActivity(
      session,
      "model policy change failed",
      "error",
      reason
    );
    this.publishStatus(session);
  }

  /**
   * Reject a policy mutation that could race Pi's own entry writes. Tree
   * navigation is reported first because it is the more specific state.
   */
  private assertModelPolicyMutationIdle(
    session: PiAgentSession,
    action: string
  ): void {
    this.assertTreeNavigationInactive(session, action);
    this.assertSessionWritable(session);
    if (this.hasActiveWork(session))
      throw new Error(`Stop current session activity before you ${action}`);
  }

  /**
   * Gate for the direct Exact model/thinking routes. They act only in Exact
   * mode: while Tiered is active the ladder owns the runtime tuple, and while
   * the runtime is blocked no tuple change may be recorded as authoritative.
   */
  private assertExactModelPolicyMutationAllowed(
    session: PiAgentSession,
    action: string
  ): SessionModelPolicy {
    this.assertModelPolicyMutationIdle(session, action);
    const inspection = this.inspectAndCacheSessionModelPolicy(session);
    const runtimeBlock = this.modelPolicyRuntimeBlocks.get(session.sessionId);
    if (runtimeBlock !== undefined)
      throw new Error(`Cannot ${action}: MODEL_POLICY_BLOCKED: ${runtimeBlock.reason}`);
    if (inspection.kind === "invalid") {
      throw new Error(
        `Cannot ${action}: the session model policy entry is invalid (${inspection.reason}). Repair the policy first.`
      );
    }
    if (inspection.policy.mode === "tiered") {
      throw new Error(
        `Cannot ${action} directly while the session model policy is Tiered. Change the model policy instead.`
      );
    }
    return inspection.policy;
  }

  /**
   * Run one Exact route operation and record Pi's *confirmed* resulting pair as
   * the new authoritative policy inside the same serialized mutation. Pi's own
   * model-selection clamp is therefore persisted as-is rather than replaced by
   * an invented target thinking level.
   */
  private async runExactModelPolicyMutation<T>(
    session: PiAgentSession,
    action: string,
    currentPolicy: SessionModelPolicy,
    operation: () => Promise<T>
  ): Promise<T | undefined> {
    let transitionFailure: string | undefined;
    try {
      return await this.runSessionModelPolicyMutation(
        session,
        action,
        async () => {
          const previous = this.exactSelectionFromSession(session);
          const result = await operation();
          const policy: SessionModelPolicy = {
            mode: "exact",
            exact: this.exactSelectionFromSession(session),
            ...(currentPolicy.tier === undefined
              ? {}
              : { tier: currentPolicy.tier }),
          };
          try {
            const persisted = this.appendSessionModelPolicy(session, policy);
            if (persisted.status === "suppressed") return undefined;
          } catch (error: unknown) {
            const reason =
              error instanceof Error ? error.message : String(error);
            if (!(await this.restoreExactSelection(session, previous))) {
              this.modelPolicyRuntimeBlocks.set(session.sessionId, {
                cause: "runtime-tuple-unproven",
                reason: `${reason}; the previous model and thinking pair could not be restored`,
              });
            }
            this.inspectAndCacheSessionModelPolicy(session);
            // Only a failure that already moved the runtime tuple is announced; an
            // operation precondition ("Only one model available") keeps its plain
            // route error and publishes nothing.
            transitionFailure = reason;
            throw error;
          }
          this.inspectAndCacheSessionModelPolicy(session);
          return result;
        }
      );
    } catch (error: unknown) {
      // Published after the mutation closed so the status reports the settled
      // (blocked or restored) state rather than "updating session".
      if (transitionFailure !== undefined)
        this.publishModelPolicyTransitionFailure(session, transitionFailure);
      throw error;
    }
  }

  /**
   * Refuse to reach a provider while the authoritative policy is unusable. The
   * runtime restore and explicit policy-update paths resolve active tiers before
   * this guard runs.
   */
  private assertPromptModelPolicyAllowed(session: PiAgentSession): void {
    const inspection = this.inspectAndCacheSessionModelPolicy(session);
    const runtimeBlock = this.modelPolicyRuntimeBlocks.get(session.sessionId);
    if (runtimeBlock !== undefined)
      throw new Error(`Cannot send a prompt: MODEL_POLICY_BLOCKED: ${runtimeBlock.reason}`);
    if (inspection.kind === "invalid") {
      throw new Error(
        `Cannot send a prompt: the session model policy entry is invalid (${inspection.reason}). Repair the policy first.`
      );
    }
  }

  /**
   * Bind an exact selection to a currently available runtime model and prove the
   * target thinking level is supported by that *incoming* model. Pi's
   * `setThinkingLevel` clamps silently, so this check must precede every setter.
   */
  private async resolveAvailableExactSelection(
    session: PiAgentSession,
    selection: ExactModelSelection
  ): Promise<{ model: AgentModel; selection: ExactModelSelection }> {
    await session.modelRuntime.refresh({ allowNetwork: false });
    const candidates =
      session.scopedModels.length > 0
        ? session.scopedModels.map((scoped) => scoped.model)
        : session.modelRuntime.getAvailableSnapshot();
    const model = candidates.find(
      (candidate) =>
        candidate.provider === selection.model.provider &&
        candidate.id === selection.model.id
    );
    const described = `${selection.model.provider}/${selection.model.id}`;
    if (model === undefined) throw new SessionModelPolicyResolutionError(`Model not found: ${described}`);
    if (!isKnownThinkingLevel(selection.thinkingLevel)) {
      throw new SessionModelPolicyResolutionError(
        `Unknown thinking level ${selection.thinkingLevel} for ${described}`
      );
    }
    if (!runtimeThinkingLevels(model).includes(selection.thinkingLevel)) {
      throw new SessionModelPolicyResolutionError(
        `Thinking level ${selection.thinkingLevel} is unsupported by ${described}`
      );
    }
    return {
      model,
      selection: {
        model: { provider: model.provider, id: model.id },
        thinkingLevel: selection.thinkingLevel,
      },
    };
  }

  /**
   * Model first, then thinking: `setThinkingLevel` clamps against the currently
   * selected model, so the reverse order can discard a level the incoming model
   * supports. The effective pair is verified afterwards; a clamped substitute is
   * a failed transition, never a success.
   */
  private async applyExactSelection(
    session: PiAgentSession,
    target: { model: AgentModel; selection: ExactModelSelection }
  ): Promise<void> {
    const level = target.selection.thinkingLevel;
    if (!isKnownThinkingLevel(level))
      throw new Error(`Unknown thinking level ${level}`);
    await session.setModel(target.model);
    session.setThinkingLevel(level);
    const effective = this.exactSelectionFromSession(session);
    if (
      effective.model.provider !== target.selection.model.provider ||
      effective.model.id !== target.selection.model.id ||
      effective.thinkingLevel !== level
    ) {
      throw new Error(
        `Session model policy could not activate ${target.selection.model.provider}/${target.selection.model.id} at thinking level ${level}` +
          `; the runtime reports ${effective.model.provider}/${effective.model.id} at thinking level ${effective.thinkingLevel}`
      );
    }
  }

  /**
   * Put the previous exact pair back in the same model-then-thinking order.
   * Returns whether the previous pair is *proven* active again; a false result
   * means the runtime tuple is ambiguous and the session must refuse prompts.
   */
  private async restoreExactSelection(
    session: PiAgentSession,
    previous: ExactModelSelection
  ): Promise<boolean> {
    try {
      const current = this.exactSelectionFromSession(session);
      if (
        current.model.provider === previous.model.provider &&
        current.model.id === previous.model.id &&
        current.thinkingLevel === previous.thinkingLevel
      ) {
        return true;
      }
      const target = await this.resolveAvailableExactSelection(
        session,
        previous
      );
      await this.applyExactSelection(session, target);
      return true;
    } catch {
      return false;
    }
  }

  private appendSessionModelPolicy(
    session: PiAgentSession,
    policy: SessionModelPolicy
  ): MetadataWriteResult {
    if (session.sessionManager.appendCustomEntry === undefined) {
      throw new Error(
        "Cannot persist the session model policy: session persistence is unavailable"
      );
    }
    return this.writeSessionMetadata(session, "session model policy", () => {
      session.sessionManager.appendCustomEntry?.(
        SESSION_MODEL_POLICY_CUSTOM_TYPE,
        serializeSessionModelPolicy(policy)
      );
    });
  }

  private verifyPersistedSessionModelPolicy(
    session: PiAgentSession,
    expected: SessionModelPolicy
  ): void {
    const inspection = this.inspectAndCacheSessionModelPolicy(session);
    if (
      inspection.kind !== "persisted" ||
      !sameSessionModelPolicy(inspection.policy, expected)
    ) {
      throw new Error(
        "Cannot verify the complete initial session model policy"
      );
    }
  }

  private appendSessionCreationSource(
    session: PiAgentSession,
    source: SessionCreationSource
  ): MetadataWriteResult {
    if (session.sessionManager.appendCustomEntry === undefined) {
      throw new Error(
        "Cannot persist the session creation source: session persistence is unavailable"
      );
    }
    const sessionFile = session.sessionManager.getSessionFile();
    if (sessionFile === undefined || sessionFile === "") {
      throw new Error(
        "Cannot persist the session creation source without a session file"
      );
    }
    if (session.sessionManager.getSessionId() !== session.sessionId) {
      throw new Error(
        "Cannot persist the session creation source for a mismatched session id"
      );
    }
    const result = this.writeSessionMetadata(session, "session creation source", () => {
      session.sessionManager.appendCustomEntry?.(
        SESSION_CREATION_SOURCE_CUSTOM_TYPE,
        serializeSessionCreationSource(source, {
          sessionId: session.sessionId,
          sessionFile,
        })
      );
    });
    if (result.status === "suppressed") return result;
    const inspection = inspectSessionCreationSource(
      this.sessionTranscriptEntries(session)
    );
    const rootEligibility = this.sessionCreationRootEligibility(
      session.sessionManager,
      inspection
    );
    if (
      inspection.kind !== "valid" ||
      rootEligibility.kind !== "eligible"
    ) {
      throw new Error("Cannot verify the session creation source");
    }
    return result;
  }

  private modelPolicyStatusFromSession(
    session: PiAgentSession
  ): ClientSessionModelPolicyStatus {
    const inspection = this.modelPolicyInspections.get(session);
    if (inspection === undefined)
      throw new Error("Session model policy inspection is unavailable");
    const ladderValidation = this.modelPolicyLadderValidations.get(session);
    if (ladderValidation === undefined)
      throw new Error("Session model tier validation is unavailable");
    // Inside a transition the live tuple is half-applied, so report the tuple
    // this session last confirmed. `mode` already comes from the unchanged
    // entry, keeping the published pair internally consistent.
    const confirmed = this.isModelPolicyMutationActive(session)
      ? this.modelPolicyConfirmedSelections.get(session.sessionId)
      : undefined;
    const resolved = confirmed ?? this.exactSelectionFromSession(session);
    const blockedReason = this.modelPolicyBlockedReason(session);

    if (inspection.kind === "invalid") {
      return {
        mode: "exact",
        resolved,
        ladderValid: ladderValidation.valid,
        ...(blockedReason === undefined ? {} : { blockedReason }),
      };
    }

    return {
      mode: inspection.policy.mode,
      ...(inspection.policy.tier === undefined
        ? {}
        : { tier: inspection.policy.tier }),
      resolved,
      ladderValid: ladderValidation.valid,
      ...(blockedReason === undefined ? {} : { blockedReason }),
    };
  }

  private statusFromSession(session: PiAgentSession): ClientSessionStatus {
    const stats = session.getSessionStats();
    const model =
      session.model === undefined
        ? undefined
        : modelToClientModel(session.model);
    const generation = this.generationForStatus(session);
    const contextUsage = session.getContextUsage();
    const warnings = this.warningsForSession(session);
    return {
      sessionId: session.sessionId,
      persisted: sessionFileExists(session.sessionFile),
      ...(model === undefined ? {} : { model }),
      thinkingLevel: session.thinkingLevel,
      modelPolicy: this.modelPolicyStatusFromSession(session),
      isStreaming: session.isStreaming,
      isCompacting: session.isCompacting,
      isBashRunning: session.isBashRunning,
      pendingMessageCount: this.pendingMessageCount(session),
      queuedMessages: queuedMessagesFromSession(
        session,
        this.compactionQueuedMessages(session.sessionId)
      ),
      messageCount: session.messages.length,
      tokens: stats.tokens,
      cost: stats.cost,
      ...(generation === undefined ? {} : { generation }),
      ...(contextUsage === undefined ? {} : { contextUsage }),
      ...(warnings.length === 0 ? {} : { warnings }),
    };
  }

  /**
   * Compute the live warning set for a session: runtime/resource diagnostics from
   * the active runtime (if any) plus the Anthropic subscription-auth notice. Read
   * fresh on each status publish so a rebuilt runtime or an auth/model change is
   * reflected without caching a stale snapshot.
   */
  private warningsForSession(session: PiAgentSession): SessionWarning[] {
    const runtime = this.active.get(session.sessionId)?.runtime;
    const warnings =
      runtime === undefined ? [] : collectRuntimeWarnings(runtime);
    const anthropic = anthropicSubscriptionWarning(
      session,
      join(this.agentDir, "auth.json")
    );
    if (anthropic !== undefined) warnings.push(anthropic);
    return warnings;
  }

  private pendingMessageCount(session: PiAgentSession): number {
    return (
      session.pendingMessageCount +
      this.compactionQueuedMessages(session.sessionId).length
    );
  }

  private compactionQueuedMessages(sessionId: string): readonly QueuedPrompt[] {
    return this.compactionPromptQueues.get(sessionId) ?? [];
  }

  private hasQueuedMessageText(session: PiAgentSession, text: string): boolean {
    return queuedMessagesFromSession(
      session,
      this.compactionQueuedMessages(session.sessionId)
    ).some((message) => message.text === text);
  }
}

function previewResponseFromPlan(
  plan: SessionCleanupPlan
): ClientSessionCleanupPreviewResponse {
  return {
    generatedAt: plan.generatedAt,
    thresholds: plan.thresholds,
    projects: plan.projects,
    totals: plan.totals,
    ...(plan.skippedBusySessionIds.length === 0
      ? {}
      : { skippedBusySessionIds: plan.skippedBusySessionIds }),
  };
}

function uniqueBulkSessionRefs(
  refs: readonly SessionBulkMutationRef[]
): SessionBulkMutationRef[] {
  const seen = new Set<string>();
  const unique: SessionBulkMutationRef[] = [];
  for (const ref of refs) {
    const key = `${ref.cwd ?? ""}\0${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(ref);
  }
  return unique;
}

function bulkRefToLookup(ref: SessionBulkMutationRef): PiSessionLookup {
  return ref.cwd === undefined ? ref.id : { id: ref.id, cwd: ref.cwd };
}

function findArchivedRecordForBulkRef(
  records: readonly ArchivedSessionRecord[],
  ref: SessionBulkMutationRef
): ArchivedSessionRecord | undefined {
  return records.find(
    (record) =>
      (ref.cwd === undefined || record.cwd === ref.cwd) &&
      (record.sessionId === ref.id || record.sessionId.startsWith(ref.id))
  );
}

function findListedSessionForBulkRef(
  context: BulkSessionLookupContext,
  ref: SessionBulkMutationRef
): PiSessionListEntry | undefined {
  if (ref.cwd !== undefined)
    return findSessionByIdOrPrefix(
      context.sessionsByCwd.get(ref.cwd) ?? [],
      ref.id
    );
  return context.allSessions === undefined
    ? undefined
    : findSessionByIdOrPrefix(context.allSessions, ref.id);
}

function findSessionByIdOrPrefix(
  sessions: readonly PiSessionListEntry[],
  sessionId: string
): PiSessionListEntry | undefined {
  return (
    sessions.find((session) => session.id === sessionId) ??
    sessions.find((session) => session.id.startsWith(sessionId))
  );
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Reconcile duplicate catalog entries by canonical CWD + id, matching the
 * last-writer-wins convention other catalog reconciliation helpers use. The
 * reorder loader can read the same session more than once when overlapping
 * catalog CWDs are requested (e.g. a cross-workspace children scope).
 */
function uniqueSessionsByIdentity(sessions: readonly ClientSession[]): ClientSession[] {
  const byIdentity = new Map<string, ClientSession>();
  for (const session of sessions) {
    byIdentity.set(JSON.stringify([canonicalizeStoredCwd(session.cwd), session.id]), session);
  }
  return [...byIdentity.values()];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function modelToClientModel(
  model: PiAgentSession["model"]
): ClientSessionModel {
  if (model === undefined) return {};
  const name = getString(model, "name");
  const reasoning = getProperty(model, "reasoning");
  return {
    provider: model.provider,
    id: model.id,
    ...(name === undefined ? {} : { name }),
    contextWindow: model.contextWindow,
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

function notificationIdentityForSession(session: PiAgentSession): {
  sessionId: string;
  cwd: string;
} {
  return {
    sessionId: session.sessionId,
    cwd: canonicalizeStoredCwd(session.sessionManager.getCwd()),
  };
}

function clientSessionFromListEntry(
  session: PiSessionListEntry
): ClientSession {
  return {
    id: session.id,
    path: session.path,
    cwd: session.cwd,
    persisted: true,
    ...(session.name === undefined ? {} : { name: session.name }),
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
    ...(session.parentSessionPath === undefined
      ? {}
      : { parentSessionPath: session.parentSessionPath }),
    ...(session.creationSource === undefined
      ? {}
      : { creationSource: session.creationSource }),
  };
}

function archiveInputFromListEntry(
  session: PiSessionListEntry
): ArchiveSessionInput {
  return {
    sessionId: session.id,
    cwd: session.cwd,
    path: session.path,
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
    ...(session.name === undefined ? {} : { name: session.name }),
    ...(session.parentSessionPath === undefined
      ? {}
      : { parentSessionPath: session.parentSessionPath }),
    ...(session.creationSource === undefined
      ? {}
      : { creationSource: session.creationSource }),
  };
}

function archiveInputFromActiveSession(
  session: PiAgentSession
): ArchiveSessionInput {
  const sessionFile = session.sessionFile;
  if (sessionFile === undefined || sessionFile === "")
    throw new Error("Session is not persisted");
  const parentSessionPath = session.sessionManager.getHeader?.()?.parentSession;
  const creationSource = validSessionCreationSource(session.sessionManager);
  return {
    sessionId: session.sessionId,
    cwd: session.sessionManager.getCwd(),
    path: sessionFile,
    created: new Date().toISOString(),
    modified: new Date().toISOString(),
    messageCount: session.messages.length,
    firstMessage: "",
    ...(session.sessionName === undefined ? {} : { name: session.sessionName }),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
    ...(creationSource === undefined ? {} : { creationSource }),
  };
}

function archiveCandidateFromListEntry(
  session: PiSessionListEntry
): WorkspaceArchiveCandidate {
  return {
    id: session.id,
    path: session.path,
    cwd: session.cwd,
    archived: false,
    listEntry: session,
    ...(session.parentSessionPath === undefined
      ? {}
      : { parentSessionPath: session.parentSessionPath }),
  };
}

function archiveCandidateFromArchivedRecord(
  record: ArchivedSessionRecord,
  fallback: PiSessionListEntry | undefined
): WorkspaceArchiveCandidate | undefined {
  const path = record.originalPath ?? fallback?.path;
  if (path === undefined) return undefined;
  const parentSessionPath =
    record.parentSessionPath ?? fallback?.parentSessionPath;
  return {
    id: record.sessionId,
    path,
    cwd: record.cwd,
    archived: true,
    ...(fallback === undefined ? {} : { listEntry: fallback }),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
  };
}

function archiveCandidateFromActiveSession(
  session: PiAgentSession,
  archived: boolean
): WorkspaceArchiveCandidate {
  const sessionFile = session.sessionFile;
  if (sessionFile === undefined || sessionFile === "")
    throw new Error("Session is not persisted");
  const parentSessionPath = session.sessionManager.getHeader?.()?.parentSession;
  return {
    id: session.sessionId,
    path: sessionFile,
    cwd: session.sessionManager.getCwd(),
    archived,
    activeSession: session,
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
  };
}

function archiveInputFromCandidate(
  candidate: WorkspaceArchiveCandidate
): ArchiveSessionInput {
  if (candidate.listEntry !== undefined)
    return archiveInputFromListEntry(candidate.listEntry);
  if (candidate.activeSession !== undefined)
    return archiveInputFromActiveSession(candidate.activeSession);
  throw new Error(`Session is not available for archiving: ${candidate.id}`);
}

function sessionHasActiveWork(
  session: PiAgentSession,
  extraQueuedMessageCount = 0
): boolean {
  return (
    session.isStreaming ||
    session.isCompacting ||
    session.isBashRunning ||
    session.pendingMessageCount + extraQueuedMessageCount > 0
  );
}

function sessionDisplayName(session: PiAgentSession): string {
  return session.sessionName ?? session.sessionId;
}

function clientSessionFromArchivedRecord(
  record: ArchivedSessionRecord,
  fallback: PiSessionListEntry | undefined
): ClientSession | undefined {
  const path = record.originalPath ?? fallback?.path;
  const created = record.created ?? fallback?.created.toISOString();
  const modified = record.modified ?? fallback?.modified.toISOString();
  const messageCount = record.messageCount ?? fallback?.messageCount;
  const firstMessage = record.firstMessage ?? fallback?.firstMessage;
  if (
    path === undefined ||
    created === undefined ||
    modified === undefined ||
    messageCount === undefined ||
    firstMessage === undefined
  )
    return undefined;
  const name = record.name ?? fallback?.name;
  const parentSessionPath =
    record.parentSessionPath ?? fallback?.parentSessionPath;
  const creationSource = record.creationSource ?? fallback?.creationSource;
  return {
    id: record.sessionId,
    path,
    cwd: record.cwd,
    ...(name === undefined ? {} : { name }),
    created,
    modified,
    messageCount,
    firstMessage,
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
    ...(creationSource === undefined ? {} : { creationSource }),
    archived: true,
    archivedAt: record.archivedAt,
  };
}

function validSessionCreationSource(
  manager: PiSessionManager
): SessionCreationSource | undefined {
  const inspection = inspectSessionCreationSource(
    manager.getEntries?.() ?? manager.getBranch()
  );
  return inspection.kind === "valid" ? inspection.source : undefined;
}

function sameSessionModelPolicy(
  left: SessionModelPolicy,
  right: SessionModelPolicy
): boolean {
  return (
    left.mode === right.mode &&
    left.tier === right.tier &&
    left.exact.model.provider === right.exact.model.provider &&
    left.exact.model.id === right.exact.model.id &&
    left.exact.thinkingLevel === right.exact.thinkingLevel
  );
}

function addSessionName(names: Set<string>, name: string | undefined): void {
  const trimmed = name?.replace(/\s+/g, " ").trim();
  if (trimmed !== undefined && trimmed !== "") names.add(trimmed);
}

function compareArchivedRecords(
  a: ArchivedSessionRecord,
  b: ArchivedSessionRecord
): number {
  return archivedTimestamp(b) - archivedTimestamp(a);
}

function archivedTimestamp(record: ArchivedSessionRecord): number {
  const time = Date.parse(record.archivedAt);
  return Number.isNaN(time) ? 0 : time;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function mergeSessionMetadata(
  session: ClientSession,
  metadata: Readonly<Record<string, SessionMetadata>>
): ClientSession {
  const entry = metadata[session.path];
  const pinned = entry?.pinned === true;
  const scope: SessionReorderScope = session.parentSessionPath === undefined
    ? { kind: "root", cwd: canonicalizeStoredCwd(session.cwd) }
    : { kind: "children", parentSessionPath: session.parentSessionPath };
  const order = entry?.order;
  const manualOrder = session.archived !== true
    && order?.pinned === pinned
    && sessionReorderScopesEqual(order.scope, scope)
    ? order.position
    : undefined;
  return {
    ...session,
    ...(pinned ? { pinned: true } : {}),
    ...(manualOrder === undefined ? {} : { manualOrder }),
  };
}

function sessionReorderScopesEqual(a: SessionReorderScope, b: SessionReorderScope): boolean {
  if (a.kind === "root") return b.kind === "root" && a.cwd === b.cwd;
  return b.kind === "children" && a.parentSessionPath === b.parentSessionPath;
}

interface TrackedSubsessionSessionIdentity {
  sessionId: string;
  sessionFile: string | undefined;
  sessionManager: PiSessionManager;
  cwd: string;
}

/**
 * Resolve the delegation capability from server-owned, persisted session
 * provenance. A copied marker is not enough: the child header and reciprocal
 * parent link must identify the exact same session files.
 */
export async function sessionAllowsDelegationTools(
  sessionManager: PiSessionManager,
  managers: Pick<PiSessionManagerGateway, "open">
): Promise<boolean> {
  const trackedLink = await verifiedTrackedSubsessionLink(managers, {
    sessionId: sessionManager.getSessionId(),
    sessionFile: sessionManager.getSessionFile(),
    sessionManager,
    cwd: sessionManager.getCwd(),
  });
  return trackedLink === undefined;
}

async function verifiedTrackedSubsessionLink(
  managers: Pick<PiSessionManagerGateway, "open">,
  session: TrackedSubsessionSessionIdentity
): Promise<TrackedSubsessionLink | undefined> {
  // Child markers are only hints; the current child header and reciprocal
  // parent custom link must agree on the exact ids and files before relinking.
  const entries =
    session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch();
  let marker: PersistedChildSubsessionLink | undefined;
  for (const entry of entries) {
    const parsed = parsePersistedChildSubsessionLink(entry);
    if (parsed?.spawnedSessionId === session.sessionId) marker = parsed;
  }
  if (marker === undefined) return undefined;

  const childSessionFile = nonEmptyString(session.sessionFile);
  if (childSessionFile === undefined) return undefined;
  const childHeader = await readSessionHeaderSummary(childSessionFile);
  if (childHeader?.id !== session.sessionId) return undefined;
  const parentSessionFile = nonEmptyString(childHeader.parentSession);
  if (parentSessionFile === undefined) return undefined;
  const parentHeader = await readSessionHeaderSummary(parentSessionFile);
  if (parentHeader?.id !== marker.spawnedBySessionId) return undefined;

  const parentLink = findReciprocalParentSubsessionLink(
    managers,
    parentSessionFile,
    marker.spawnedBySessionId,
    session.sessionId,
    childSessionFile
  );
  if (parentLink === undefined) return undefined;
  return {
    parentSessionId: marker.spawnedBySessionId,
    childSessionId: session.sessionId,
    childSessionFile,
    parentSessionFile,
    cwd: parentLink.cwd ?? session.cwd,
  };
}

function findReciprocalParentSubsessionLink(
  managers: Pick<PiSessionManagerGateway, "open">,
  parentSessionFile: string,
  parentSessionId: string,
  childSessionId: string,
  childSessionFile: string
): PersistedParentSubsessionLink | undefined {
  let parentManager: PiSessionManager;
  try {
    parentManager = managers.open(parentSessionFile);
  } catch {
    return undefined;
  }
  const entries = parentManager.getEntries?.() ?? parentManager.getBranch();
  for (const entry of entries) {
    const link = parsePersistedParentSubsessionLink(entry);
    if (link === undefined) continue;
    if (
      link.spawnedBySessionId !== parentSessionId ||
      link.spawnedSessionId !== childSessionId
    )
      continue;
    if (
      link.spawnedSessionFile === undefined ||
      !sessionPathsEqual(link.spawnedSessionFile, childSessionFile)
    )
      continue;
    return link;
  }
  return undefined;
}

function trackedSubsessionLinkFromParentLink(
  parentSessionId: string,
  link: PersistedParentSubsessionLink,
  parentSessionFile: string
): TrackedSubsessionLink {
  return {
    parentSessionId,
    childSessionId: link.spawnedSessionId,
    ...(link.spawnedSessionFile === undefined
      ? {}
      : { childSessionFile: link.spawnedSessionFile }),
    parentSessionFile,
    ...(link.cwd === undefined ? {} : { cwd: link.cwd }),
  };
}

function persistedParentSubsessionLinkData(
  link: TrackedSubsessionLink
): Record<string, unknown> {
  return {
    version: 1,
    spawnedBySessionId: link.parentSessionId,
    spawnedSessionId: link.childSessionId,
    ...(link.childSessionFile === undefined
      ? {}
      : { spawnedSessionFile: link.childSessionFile }),
    ...(link.cwd === undefined ? {} : { cwd: link.cwd }),
  };
}

function persistedChildSubsessionLinkData(
  parentSessionId: string,
  childSessionId: string
): Record<string, unknown> {
  return {
    version: 1,
    spawnedBySessionId: parentSessionId,
    spawnedSessionId: childSessionId,
  };
}

function parsePersistedParentSubsessionLink(
  entry: unknown
): PersistedParentSubsessionLink | undefined {
  if (
    !isRecord(entry) ||
    entry["type"] !== "custom" ||
    entry["customType"] !== SUBSESSION_LINK_CUSTOM_TYPE
  )
    return undefined;
  const data = entry["data"];
  if (!isRecord(data)) return undefined;
  const spawnedBySessionId = getString(data, "spawnedBySessionId");
  const spawnedSessionId = getString(data, "spawnedSessionId");
  if (
    spawnedBySessionId === undefined ||
    spawnedBySessionId === "" ||
    spawnedSessionId === undefined ||
    spawnedSessionId === ""
  )
    return undefined;
  const spawnedSessionFile = getString(data, "spawnedSessionFile");
  const cwd = getString(data, "cwd");
  return {
    spawnedBySessionId,
    spawnedSessionId,
    ...(spawnedSessionFile === undefined || spawnedSessionFile === ""
      ? {}
      : { spawnedSessionFile }),
    ...(cwd === undefined || cwd === "" ? {} : { cwd }),
  };
}

function parsePersistedChildSubsessionLink(
  entry: unknown
): PersistedChildSubsessionLink | undefined {
  if (
    !isRecord(entry) ||
    entry["type"] !== "custom" ||
    entry["customType"] !== SUBSESSION_CHILD_LINK_CUSTOM_TYPE
  )
    return undefined;
  const data = entry["data"];
  if (!isRecord(data)) return undefined;
  const spawnedBySessionId = getString(data, "spawnedBySessionId");
  const spawnedSessionId = getString(data, "spawnedSessionId");
  if (
    spawnedBySessionId === undefined ||
    spawnedBySessionId === "" ||
    spawnedSessionId === undefined ||
    spawnedSessionId === ""
  )
    return undefined;
  return { spawnedBySessionId, spawnedSessionId };
}

function nonEmptyString(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

function subsessionHydratedParentKey(
  parentSessionId: string,
  parentSessionFile: string | undefined
): string {
  return `${parentSessionId}\0${parentSessionFile ?? ""}`;
}

function sessionPathsEqual(a: string, b: string): boolean {
  return cwdPathsEqual(a, b);
}

function sessionFileExists(
  sessionFile: string | undefined
): sessionFile is string {
  if (sessionFile === undefined || sessionFile === "") return false;
  try {
    return statSync(sessionFile).isFile();
  } catch {
    return false;
  }
}

function sessionFileMatches(
  session: PiAgentSession,
  expectedSessionFile: string | undefined
): boolean {
  const sessionFile = nonEmptyString(session.sessionFile);
  return (
    sessionFile !== undefined &&
    expectedSessionFile !== undefined &&
    sessionPathsEqual(sessionFile, expectedSessionFile)
  );
}

function activeSessionFileMatches(
  active: ActiveSession<PiSessionRuntime>,
  expectedSessionFile: string | undefined
): boolean {
  return sessionFileMatches(active.runtime.session, expectedSessionFile);
}

function trackedLinkParentFileMatches(
  link: TrackedSubsessionLink,
  parentSessionFile: string
): boolean {
  return (
    link.parentSessionFile !== undefined &&
    sessionPathsEqual(link.parentSessionFile, parentSessionFile)
  );
}

interface SessionHeaderSummary {
  id: string;
  cwd?: string;
  parentSession?: string;
}

async function readSessionHeaderSummary(
  sessionFile: string
): Promise<SessionHeaderSummary | undefined> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(sessionFile, "r");
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const firstLine = buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0];
    if (firstLine === undefined || firstLine === "") return undefined;
    const header: unknown = JSON.parse(firstLine);
    if (
      !isRecord(header) ||
      header["type"] !== "session" ||
      typeof header["id"] !== "string"
    )
      return undefined;
    const cwd = getString(header, "cwd");
    const parentSession = getString(header, "parentSession");
    return {
      id: header["id"],
      ...(cwd === undefined ? {} : { cwd }),
      ...(parentSession === undefined ? {} : { parentSession }),
    };
  } catch {
    return undefined;
  } finally {
    await file?.close().catch(() => undefined);
  }
}

async function sessionFileHeaderMatches(
  sessionFile: string,
  expected: { sessionId: string; parentSessionFile?: string | undefined }
): Promise<boolean> {
  const header = await readSessionHeaderSummary(sessionFile);
  if (header?.id !== expected.sessionId) return false;
  if (expected.parentSessionFile === undefined) return true;
  return (
    header.parentSession !== undefined &&
    sessionPathsEqual(header.parentSession, expected.parentSessionFile)
  );
}

async function clearParentSession(sessionFile: string): Promise<void> {
  const content = await readFile(sessionFile, "utf8");
  const newlineIndex = content.indexOf("\n");
  const firstLine =
    newlineIndex === -1 ? content : content.slice(0, newlineIndex);
  const rest = newlineIndex === -1 ? "" : content.slice(newlineIndex);
  const header: unknown = JSON.parse(firstLine);
  if (!isRecord(header) || header["type"] !== "session")
    throw new Error("Invalid session file header");
  if (header["parentSession"] === undefined) return;
  delete header["parentSession"];
  await writeFile(sessionFile, `${JSON.stringify(header)}${rest}`, "utf8");
}

function clearParentSessionHeader(sessionManager: PiSessionManager): void {
  const header = sessionManager.getHeader?.();
  if (header !== undefined && header !== null) delete header.parentSession;
}

function clearSessionQueue(session: PiAgentSession): void {
  session.clearQueue();
}

function queuedMessagesFromSession(
  session: PiAgentSession,
  extraQueuedMessages: readonly QueuedPrompt[] = []
): { kind: "steer" | "followUp"; text: string }[] {
  return [
    ...session
      .getSteeringMessages()
      .map((text) => ({ kind: "steer" as const, text })),
    ...session
      .getFollowUpMessages()
      .map((text) => ({ kind: "followUp" as const, text })),
    ...extraQueuedMessages,
  ];
}

function userTextMessage(text: string): { role: "user"; content: string } {
  return { role: "user", content: text };
}

/**
 * Build the optimistic user message echoed to clients. When images are present
 * we mirror pi's content-array shape (`[{type:"text"}, {type:"image"}, ...]`) so
 * the local echo matches what pi persists in the session branch.
 */
function userMessage(
  text: string,
  images: ImageContent[]
): {
  role: "user";
  content: string | (ImageContent | { type: "text"; text: string })[];
} {
  if (images.length === 0) return userTextMessage(text);
  const content: (ImageContent | { type: "text"; text: string })[] = [];
  if (text !== "") content.push({ type: "text", text });
  content.push(...images);
  return { role: "user", content };
}

function buildPromptOptions(
  behavior: QueuedPromptKind | undefined,
  images: ImageContent[]
):
  | { streamingBehavior?: "steer" | "followUp"; images?: ImageContent[] }
  | undefined {
  const options: {
    streamingBehavior?: "steer" | "followUp";
    images?: ImageContent[];
  } = {};
  if (behavior !== undefined) options.streamingBehavior = behavior;
  if (images.length > 0) options.images = images;
  return Object.keys(options).length > 0 ? options : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface SessionLinkEvidenceCandidate {
  identity: string;
  path: string;
  matchStart: number;
  ordinal: SessionLinkOrdinal;
}

function limitSessionLinkText(text: string, maxBytes: number, encoder: TextEncoder): { text: string; truncated: boolean } {
  const bytes = encoder.encode(text);
  if (bytes.byteLength <= maxBytes) return { text, truncated: false };
  if (maxBytes <= 0) return { text: "", truncated: true };

  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let byteLength = maxBytes; byteLength > 0; byteLength -= 1) {
    try {
      return { text: decoder.decode(bytes.subarray(0, byteLength)), truncated: true };
    } catch {
      // Back up over an incomplete trailing UTF-8 sequence.
    }
  }
  return { text: "", truncated: true };
}

function yieldSessionLinkScan(signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
    throwIfSessionLinkScanAborted(signal);
  });
}

function compareSessionLinkOrdinal(left: SessionLinkOrdinal, right: SessionLinkOrdinal): number {
  return left.message - right.message || left.part - right.part || left.match - right.match;
}

function sessionLinkScanExpired(now: () => Date, deadline: number): boolean {
  return now().getTime() >= deadline;
}

function throwIfSessionLinkScanAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  throw signal.reason ?? new Error("Session link scan aborted");
}

function sessionLinkSource(
  source: { kind: "assistant" | "tool" | "bash" | "custom" | "system" },
  toolName: string | undefined,
): SessionLinkRecord["source"] {
  return { ...source, ...(toolName === undefined ? {} : { toolName }) };
}

function sessionLinkVerification(
  path: string,
  text: string,
  matchStart: number,
  ordinal: SessionLinkOrdinal,
): SessionLinkRecord["verification"] | undefined {
  const basename = /^https?:/iu.test(path)
    ? new URL(path).pathname.split("/").at(-1) ?? ""
    : path.split(/[\\/]/u).at(-1) ?? "";
  const digests = basename.match(/[0-9a-f]{64}/giu);
  const digest = digests?.at(-1)?.toLowerCase();
  if (digest === undefined) return undefined;

  const lineStart = text.lastIndexOf("\n", Math.max(0, matchStart - 1)) + 1;
  const lineEnd = text.indexOf("\n", matchStart);
  const ownLine = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  const followingLines = lineEnd < 0 ? [] : text.slice(lineEnd + 1).split("\n");
  const nextNonEmptyLine = followingLines.find((line) => line.trim() !== "");
  const fingerprintPattern = /^\s*Fingerprint:\s*sha256:([0-9a-f]{64})\s*$/iu;
  const fingerprint = [ownLine, nextNonEmptyLine]
    .map((line) => line === undefined ? undefined : fingerprintPattern.exec(line)?.[1]?.toLowerCase())
    .find((value) => value !== undefined);

  return {
    digest,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ordinal,
  };
}

function historyMessages(session: PiAgentSession): unknown[] {
  const messages: unknown[] = [];
  let previousMessage:
    | { role: string | undefined; entryId: string | undefined }
    | undefined;
  for (const entry of session.sessionManager.getBranch()) {
    if (!isRecord(entry)) continue;
    if (entry["type"] === "message") {
      const message = entry["message"];
      const entryId = getString(entry, "id");
      const role = getString(message, "role");
      // Pi 0.86+ persists transcript-backed system prompt and tool updates as
      // system message entries. Pi's chat and export viewers render system
      // messages invisibly, so the conversation projection drops them without
      // disturbing the previous-assistant bookkeeping used for forking.
      if (role === "system") continue;
      if (role === "user" && isRecord(message) && entryId !== undefined) {
        // History action fields are service-owned annotations, never persisted
        // user-message payload fields supplied by an extension.
        const historyMessage = { ...message };
        delete historyMessage["entryId"];
        delete historyMessage["previousAssistantEntryId"];
        delete historyMessage["canFork"];
        messages.push({
          ...historyMessage,
          entryId,
          ...(previousMessage?.role === "assistant" &&
          previousMessage.entryId !== undefined
            ? { previousAssistantEntryId: previousMessage.entryId }
            : {}),
          ...(messages.length > 0 ? { canFork: true } : {}),
        });
      } else {
        messages.push(message);
      }
      previousMessage = { role, entryId };
      continue;
    }
    if (entry["type"] === "custom_message" && entry["display"] === true) {
      messages.push({
        role: "custom",
        content: entry["content"],
        customType: entry["customType"],
        details: entry["details"],
      });
      previousMessage = { role: "custom", entryId: undefined };
      continue;
    }
    if (entry["type"] === "compaction") {
      messages.push({
        role: "system",
        source: "compaction",
        content: `Compacted history:\n\n${stringValue(entry["summary"])}`,
      });
      previousMessage = { role: "system", entryId: undefined };
      continue;
    }
    if (entry["type"] === "branch_summary") {
      messages.push({
        role: "system",
        source: "branch_summary",
        content: `Branch summary:\n\n${stringValue(entry["summary"])}`,
      });
      previousMessage = { role: "system", entryId: undefined };
    }
  }
  return messages;
}

/** custom entry type used to persist parent -> child subsession links outside LLM context. */
const SUBSESSION_LINK_CUSTOM_TYPE = "pi-webui.subsession.link";

/** custom entry type used to mark a child as created by spawn_subsession. */
const SUBSESSION_CHILD_LINK_CUSTOM_TYPE = "pi-webui.subsession.spawned";

/** customType marking a parent-facing subsession-completion notice. */
const SUBSESSION_NOTIFICATION_CUSTOM_TYPE = "subsession.completion";

const SUBSESSION_NOTIFICATION_MAX_OUTPUT_CHARS = 2000;

/** Avoid duplicating a partial result in context when deliberate inspection can return the full output. */
function formatSubsessionNotificationOutput(
  childSessionId: string,
  text: string
): string {
  if (text.length > SUBSESSION_NOTIFICATION_MAX_OUTPUT_CHARS) {
    return `Output from subsession ${childSessionId} was too long for this completion notice and was omitted. Call check_subsession with sessionId "${childSessionId}" to retrieve the final output.`;
  }
  return `--- SUBSESSION OUTPUT: ${childSessionId} ---\n${
    text === "" ? "(no output)" : text
  }`;
}

/** Most recent assistant text from a history message list, or "" if none. */
function finalAssistantText(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isRecord(message) || message["role"] !== "assistant") continue;
    const content = message["content"];
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) continue;
    const texts: string[] = [];
    for (const part of content) {
      if (
        isRecord(part) &&
        part["type"] === "text" &&
        typeof part["text"] === "string"
      )
        texts.push(part["text"]);
    }
    if (texts.length > 0) return texts.join("\n").trim();
  }
  return "";
}

function toClientEvent(event: unknown): SessionUiEvent {
  const eventType = getString(event, "type");
  const assistantMessageEvent = getProperty(event, "assistantMessageEvent");
  if (
    eventType === "message_update" &&
    getString(assistantMessageEvent, "type") === "text_delta"
  ) {
    return {
      type: "assistant.delta",
      text: getString(assistantMessageEvent, "delta") ?? "",
    };
  }
  if (
    eventType === "message_update" &&
    getString(assistantMessageEvent, "type") === "thinking_delta"
  ) {
    return {
      type: "assistant.thinking.delta",
      text: getString(assistantMessageEvent, "delta") ?? "",
    };
  }
  if (eventType === "tool_execution_start") {
    const args = getProperty(event, "args");
    return {
      type: "tool.start",
      toolName: getString(event, "toolName") ?? "",
      toolCallId: getString(event, "toolCallId") ?? "",
      summary: summarizeToolArgs(args),
      args,
    };
  }
  if (eventType === "tool_execution_update") {
    const partialResult = getProperty(event, "partialResult");
    return {
      type: "tool.update",
      toolName: getString(event, "toolName") ?? "",
      toolCallId: getString(event, "toolCallId") ?? "",
      text: stringifyToolResult(partialResult),
      content: toolResultContent(partialResult),
      details: toolResultDetails(partialResult),
    };
  }
  if (eventType === "tool_execution_end") {
    const result = getProperty(event, "result");
    return {
      type: "tool.end",
      toolName: getString(event, "toolName") ?? "",
      toolCallId: getString(event, "toolCallId") ?? "",
      text: stringifyToolResult(result),
      content: toolResultContent(result),
      details: toolResultDetails(result),
      isError: getBoolean(event, "isError") === true,
    };
  }
  if (eventType === "entry_appended") {
    // Pi emits this when an extension persists its own state. Non-custom entries keep the
    // existing payload-free `pi.event` passthrough so this adds no new traffic for them.
    const entry = sessionExtensionEntry(getProperty(event, "entry"));
    return entry === undefined ? { type: "pi.event", eventType } : { type: "session.extensionEntry", entry };
  }
  if (eventType === "agent_start") return { type: "agent.start" };
  if (eventType === "agent_end") return { type: "agent.end" };
  if (eventType === "message_end") {
    const message = getProperty(event, "message");
    return message === undefined
      ? { type: "message.end" }
      : { type: "message.end", message };
  }
  return { type: "pi.event", eventType: eventType ?? "unknown" };
}

function summarizeToolArgs(args: unknown): string {
  if (!isRecord(args)) return stringifyPrimitive(args);
  const command = getString(args, "command");
  if (command !== undefined) return command;
  const path = getString(args, "path");
  if (path !== undefined) return path;
  if (
    typeof args["oldText"] === "string" &&
    typeof args["newText"] === "string"
  )
    return "edit text replacement";
  const edits = args["edits"];
  if (Array.isArray(edits))
    return `${String(edits.length)} edit${edits.length === 1 ? "" : "s"}`;
  const entries = Object.entries(args)
    .filter(([, value]) => value != null)
    .slice(0, 3);
  return entries
    .map(([key, value]) => `${key}: ${shortToolValue(value)}`)
    .join(" · ");
}

function shortToolValue(value: unknown): string {
  if (typeof value === "string")
    return value.length > 80 ? `${value.slice(0, 77)}…` : value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (Array.isArray(value))
    return `${String(value.length)} item${value.length === 1 ? "" : "s"}`;
  if (typeof value === "object" && value !== null) return "object";
  return "";
}

function toolResultContent(result: unknown): unknown {
  if (isRecord(result)) {
    const content = getProperty(result, "content");
    if (content !== undefined) return content;
    const text = getString(result, "text") ?? getString(result, "output");
    if (text !== undefined) return [{ type: "text", text }];
  }
  if (typeof result === "string") return [{ type: "text", text: result }];
  return result;
}

function toolResultDetails(result: unknown): unknown {
  return isRecord(result) ? getProperty(result, "details") : undefined;
}

function stringifyToolResult(result: unknown): string {
  if (typeof result === "string") return result;
  if (Array.isArray(result))
    return result
      .map(stringifyToolResult)
      .filter((text) => text !== "")
      .join("\n");
  if (isRecord(result)) {
    if (getString(result, "type") === "image") return "[image]";
    const text =
      getString(result, "text") ??
      getString(result, "content") ??
      getString(result, "output");
    if (text !== undefined) return text;
    const content = getProperty(result, "content");
    if (Array.isArray(content)) return stringifyToolResult(content);
    return JSON.stringify(result, null, 2);
  }
  return stringifyPrimitive(result);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function getString(value: unknown, key: string): string | undefined {
  const property = getProperty(value, key);
  return typeof property === "string" ? property : undefined;
}

function getBoolean(value: unknown, key: string): boolean | undefined {
  const property = getProperty(value, key);
  return typeof property === "boolean" ? property : undefined;
}

function providerOutputTokens(message: unknown): number | undefined {
  const output = getProperty(getProperty(message, "usage"), "output");
  return typeof output === "number" && Number.isFinite(output) && output > 0
    ? output
    : undefined;
}

/** Match Pi Web's 4-characters-per-token live approximation. */
function estimatedOutputTokens(message: unknown): number | undefined {
  const content = getProperty(message, "content");
  if (!Array.isArray(content)) return undefined;

  let characters = 0;
  for (const block of content) {
    const type = getString(block, "type");
    if (type === "text") characters += getString(block, "text")?.length ?? 0;
    else if (type === "thinking")
      characters += getString(block, "thinking")?.length ?? 0;
    else if (type === "toolCall")
      characters += serializedCharacterCount(getProperty(block, "arguments"));
  }

  const tokens = Math.round(characters / ESTIMATED_CHARS_PER_TOKEN);
  return tokens > 0 ? tokens : undefined;
}

function serializedCharacterCount(value: unknown): number {
  if (value == null) return JSON.stringify({}).length;
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

function stringifyPrimitive(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return String(value);
  return "";
}
