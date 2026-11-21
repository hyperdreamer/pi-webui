# Session archive and restore race specification

Date 2026-11-21

Source baseline `2b9e860b02691b8054bcb2a30ae9e21c60d5349c`

Design authority Revision 9 of `2026-11-21-session-archive-restore-race-design.md`

Binding requirements `2026-11-21-session-archive-restore-race-requirements.md`

## 1. Delivery contract

A session archived before its first assistant response must remain restorable after a detached title or metadata continuation finishes. Recovery must also handle an existing, narrowly identified, headerless `session_info` orphan. Preserve the candidate's bytes in quarantine, publish restored bytes exclusively, and order startup recovery ahead of extension backfill.

This document specifies implementation work. The drafting deliverable is this file alone. Every implementation path below is relative to the repository root. Source/design discrepancies were recorded in the final section, Resolved decisions. Every entry there is **already resolved by the run owner and binding on this specification**; none is pending.

The protocol uses the approved single-writer assumption for the sessions and archive directories. It supports a configured data directory on another filesystem. The service owns lifecycle admission. The archive store owns filesystem transitions and its existing exclusive operation queue. The SDK manager decoration owns the final synchronous append gate.

### 1.1 Source evidence

The following files were inspected directly.

| Source | Relevant behavior |
| --- | --- |
| `src/server/sessions/piSessionService.ts` | Detached naming, entry and policy counters, tree exclusivity, archive and cleanup entry points, pending opens, runtime construction, initialization, rebind and teardown |
| `src/server/sessions/sessionArchiveStore.ts` | Copy, index commit, active unlink, restore conflict, legacy records, mutation reporting and operation serialization |
| `src/server/sessions/piSessionManagerGateway.ts` | Exclusive initial publication and asynchronous, best-effort session listing |
| `src/server/sessions/sessionCommandService.ts` | Direct naming and fork/copy naming after asynchronous name lookup and replacement |
| `src/server/sessions/sessionCleanup.ts` | Pure cleanup planning and the existing busy-session input |
| `src/server/sessiond/sessionDaemonStartup.ts` | Migration-before-runtime startup boundary |
| `src/server/sessiond.ts` | Production startup invocation and Fastify logger |
| `node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js` | `_appendEntry`, `_persist`, all eleven public append paths and branch behavior |
| `node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js` | Awaiting model auth, custom-message delivery, deferred settled actions, extension appends, compaction, tree navigation and in-place reload |
| `node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session-runtime.js` | Factory reuse by SDK fork, new, resume and import |
| `node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.d.ts` | Public append signatures and private `_appendEntry` declaration |
| `AGENTS.md` | Daemon ownership, documentation, tests and release conventions |
| `.agents/skills/code-quality-architecture/SKILL.md` | Contained state, side-effect boundaries and dependency injection |
| `.agents/skills/testing-guide/SKILL.md` | Deterministic tests, real temporary directories and focused verification |

Authority-file SHA-256 values at drafting time follow.

```text
00a473420fb4544894de6ebce65fc3343c0c649620bec462ae5de8f61792dc83  2026-11-21-session-archive-restore-race-design.md
00ebc070e37d829639d945ccec18243ecdebb7987eed60e699880119df87ea2e  2026-11-21-session-archive-restore-race-requirements.md
```

## 2. Exact file inventory

The following tables are the closed implementation inventory. Every repository path outside the created and changed sets is left untouched. This complement rule includes generated output, dependency installations and the approved input documents.

### 2.1 Created during implementation

| Path | Contents |
| --- | --- |
| `src/server/sessions/sessionManagerWriteGuard.ts` | Metadata write result types, runtime-factory lifecycle adapter type and in-place SDK append decoration |
| `src/server/sessions/sessionArchiveFiles.ts` | Descriptor-bound file snapshots, exclusive publication, identity-checked removal and directory synchronization |
| `src/server/sessions/sessionArchiveOrphan.ts` | Ordered orphan predicate, quarantine protocol and recovery result types |
| `src/server/sessions/sessionManagerWriteGuard.test.ts` | Real-SDK append contract and decoration behavior |
| `src/server/sessions/sessionArchiveFiles.test.ts` | Publication, identity and durability fault controls |
| `src/server/sessions/sessionArchiveOrphan.test.ts` | Predicate and quarantine fixtures and controls |
| `src/server/sessions/piSessionService.archiveRestoreRace.test.ts` | Future-race, writer, admission, retirement, marker-release and factory integration coverage |
| `.changeset/fix-session-archive-restore-race.md` | Exact patch fragment from section 10 |

### 2.2 Changed during implementation

| Path | Exact scope |
| --- | --- |
| `src/server/sessions/piSessionService.ts` | Lifecycle fields and APIs, metadata helper, command naming injection, early pending-open registration, factory guard wiring, archive/restore/delete markers, retirement and bounded post-archive recovery |
| `src/server/sessions/sessionArchiveStore.ts` | Durable index write, verified archive publication/removal, conservative restore, orphan recovery methods and diagnostics |
| `src/server/sessions/sessionCommandService.ts` | Inject guarded final naming for `/name`, `/fork` and `/clone`, and consume suppression without a success-name event |
| `src/server/sessiond/sessionDaemonStartup.ts` | Optional reclaim step with a production default, migration/reclaim/runtime ordering and warning reporting |
| `src/server/sessions/sessionArchiveStore.test.ts` | Add restore, legacy-shape, fault and reclaim cases from section 9 |
| `src/server/sessions/sessionCommandService.test.ts` | Add guarded naming and persistence-error cases from section 9 |
| `src/server/sessions/piSessionManagerGateway.test.ts` | Add repeated-listing and preserved-invalid-file controls |
| `src/server/sessiond/sessionDaemonStartup.test.ts` | Add reclaim ordering, failures and backfill-shaped scan coverage |
| `src/server/sessions/piSessionService.sessionsChanged.test.ts` | Retarget filesystem fault injection to the intended active-file unlink or index rename and assert restore's preserved archive source |

### 2.3 Specifically retained source and tests

| Path | Retained contract |
| --- | --- |
| `src/server/sessions/piSessionManagerGateway.ts` | Listing, discovery, configured session directories and initial-entry publication |
| `src/server/sessions/sessionCleanup.ts` | Thresholds, planning, summaries and busy-session selection |
| `src/server/sessions/sessionCleanup.test.ts` | All eight existing cases |
| `src/server/sessions/sessionArchiveMigration.ts` | Eligibility, format, paths, migration and rollback |
| `src/server/sessions/sessionArchiveMigration.test.ts` | Migration coverage |
| `src/server/sessiond.ts` | Existing startup call receives the new default reclaim step automatically |
| `src/server/sessions/piSessionService.promptQueue.test.ts` | All existing tests, especially the byte-preserved late-title regression named in section 9.7 |
| `src/server/sessions/piSessionService.lifecycle.test.ts` | Existing single-flight, initialization, reload and rebind coverage |
| `src/server/sessions/piSessionService.archiveCleanup.test.ts` | Existing archive, notification, bulk and cleanup behavior |
| `src/server/sessions/piSessionService.modelPolicy.test.ts` | Policy initialization, persistence-failure rollback, repair and status contracts |
| `src/server/sessions/piSessionService.tree.test.ts` | Tree exclusivity, abort and stale completion behavior |
| `src/server/sessions/piSessionService.forkCommit.test.ts` | Durable fork invalidation coverage |
| `src/server/sessions/piSessionService.testSupport.ts` | Shared fake and real-SDK service helpers |
| `src/server/sessions/sessionRuntimeRestore.ts` | Runtime selection restore policy |
| `src/server/sessions/sessionRoutes.ts` | Existing HTTP shapes and route error mapping |
| `src/server/sessions/sessionService.ts` | Existing service interface |
| `src/shared/apiTypes.ts` | Browser/API data contracts |
| `package.json`, `package-lock.json` | Versions, dependency ranges and commands |
| `CHANGELOG.md`, `README.md`, `AGENTS.md` | Existing published and project guidance |
| The design, requirements and this specification | Reviewed implementation inputs |
| `node_modules/**`, `dist/**` and external extensions | Dependency/runtime artifacts |

## 3. TypeScript contracts

Signatures in this section are authoritative. Omitted existing members retain their declarations and behavior. New type-only imports use `.js` module specifiers in TypeScript. Filesystem helpers are server-internal exports. They add no browser API surface.

### 3.1 `src/server/sessions/sessionManagerWriteGuard.ts`

```ts
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type {
  PiAgentSession,
  PiSessionLogger,
  PiSessionManager,
} from "./piSessionService.js";

export type MetadataWriteSuppressionReason = "retired" | "archiving";

export type MetadataWriteResult =
  | { status: "written" }
  | { status: "suppressed"; reason: MetadataWriteSuppressionReason };

export interface SessionManagerWriteLifecycle {
  decorate(manager: PiSessionManager): void;
  register(session: PiAgentSession): void;
}

export function guardSessionManagerWrites(
  manager: PiSessionManager,
  suppressionReason: () => MetadataWriteSuppressionReason | undefined,
  logger: Pick<PiSessionLogger, "info">
): void;

interface AppendEntrySurface {
  _appendEntry(entry: SessionEntry): void;
}

interface InstalledSessionManagerGuard {
  suppressionReason: () => MetadataWriteSuppressionReason | undefined;
  logger: Pick<PiSessionLogger, "info">;
}

const installedGuards: WeakMap<PiSessionManager, InstalledSessionManagerGuard>;
```

`installedGuards` is module-local and initialized to an empty `WeakMap`. Decoration of a real SDK `SessionManager` crosses the SDK-private TypeScript boundary through `unknown` and the narrow `AppendEntrySurface` view. Check that `_appendEntry` is callable. Preserve the SDK object and prototype. Capture the original method exactly once. The installed wrapper is a regular function and forwards with `original.call(manager, entry)`.

A second decoration updates the stored callbacks and logger while retaining the original wrapper. A lightweight injected manager that is not an SDK `SessionManager` needs no decoration. A real SDK manager without a callable choke point throws the compatibility error in section 7.

The wrapper checks `suppressionReason()` synchronously immediately before forwarding. On suppression it logs one diagnostic for that invocation and returns `undefined`. A public SDK append method retains its own return shape, including generated entry IDs and `appendUsage`'s entry object. Such a return value alone carries no durability claim. SDK pre-append validation and bookkeeping outside `_appendEntry` retain their behavior.

### 3.2 `src/server/sessions/sessionArchiveFiles.ts`

```ts
export interface SessionFileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

export interface SessionFileSnapshot {
  readonly path: string;
  readonly identity: SessionFileIdentity;
  readonly bytes: Buffer;
  readonly byteLength: number;
  readonly sha256: string;
}

export type SessionFileReadReason =
  | "missing"
  | "not-regular"
  | "identity-changed"
  | "lstat-failed"
  | "open-failed"
  | "fstat-failed"
  | "read-failed";

export type SessionFileReadResult =
  | { status: "read"; snapshot: SessionFileSnapshot }
  | {
      status: "unavailable";
      reason: SessionFileReadReason;
      error?: unknown;
    };

export type SessionFileIntegrityReason =
  | "source-identity-changed"
  | "publication-bytes-mismatch";

export class SessionFileIntegrityError extends Error {
  readonly path: string;
  readonly reason: SessionFileIntegrityReason;
  constructor(path: string, reason: SessionFileIntegrityReason);
}

export function readSessionFileSnapshot(
  path: string
): Promise<SessionFileReadResult>;

export function publishSessionFile(
  snapshot: SessionFileSnapshot,
  destinationPath: string,
  onPublished?: () => void
): Promise<SessionFileSnapshot>;

export function removeVerifiedSessionFile(
  snapshot: SessionFileSnapshot
): Promise<void>;

export function syncSessionDirectory(path: string): Promise<void>;
```

`readSessionFileSnapshot` implements the `lstat`/open/`fstat` contract in section 5. Use bigint stats for device and inode. `byteLength` is `bytes.length`. Hash the exact `Buffer` with `createHash("sha256").update(bytes).digest("hex")`. The result owns an independent buffer. Callers treat it as immutable. Close every opened handle in a `finally`.

`publishSessionFile` implements section 6.1 and returns a snapshot of the final destination. It preserves raw bytes, including arbitrary legacy transcript bytes. It performs no JSON validation. Its unique temp is a sibling of the destination and uses the exact filename template in section 6.1. Invoke `onPublished?.()` synchronously immediately after `link` succeeds. Restore passes its existing `changed` hook. Archive and quarantine omit the callback.

Every unavailable read caused by a filesystem exception retains that exact exception in `error`, including initial `ENOENT`. For `not-regular` and `identity-changed`, attach `new SessionFileIntegrityError(path, "source-identity-changed")`. Archive/restore callers rethrow that `error` when a required snapshot is unavailable. Orphan inspection translates the read reason using section 5.

`removeVerifiedSessionFile` performs a fresh `lstat(snapshot.path, { bigint: true })`, requires a regular file with the snapshot's device and inode, then calls `unlink(snapshot.path)` immediately. `ENOENT` or a different/non-regular identity at this stage produces `source-identity-changed`. This function is called only after the same operation has preserved the inspected bytes and while the service/store ownership rules exclude another admitted writer. A caller handling an optional absent source checks absence before obtaining a snapshot. Source removal never silently accepts a replacement.

`syncSessionDirectory` opens the directory with `constants.O_RDONLY | constants.O_DIRECTORY`, calls `FileHandle.sync()`, and closes it in `finally`. An unsupported directory synchronization is a surfaced persistence failure.

### 3.3 `src/server/sessions/sessionArchiveOrphan.ts`

```ts
import type { ArchivedSessionRecord } from "./sessionArchiveStore.js";
import type { SessionFileSnapshot } from "./sessionArchiveFiles.js";

export interface ArchiveOrphanMetadata {
  readonly type: "session_info";
  readonly id: string;
  readonly parentId: string | null;
  readonly timestamp: string;
  readonly name: string;
}

export type ArchiveOrphanRejectionReason =
  | "candidate-not-regular"
  | "candidate-identity-changed"
  | "candidate-lstat-failed"
  | "candidate-open-failed"
  | "candidate-fstat-failed"
  | "candidate-read-failed"
  | "candidate-invalid-utf8"
  | "candidate-has-carriage-return"
  | "candidate-has-bom"
  | "candidate-line-shape"
  | "candidate-invalid-json"
  | "candidate-not-object"
  | "candidate-wrong-type"
  | "candidate-unknown-key"
  | "candidate-invalid-id"
  | "candidate-invalid-timestamp"
  | "candidate-invalid-name"
  | "candidate-invalid-parent-id"
  | "archive-missing"
  | "archive-unreadable"
  | "archive-header-invalid"
  | "archive-session-id-mismatch"
  | "archive-parent-id-mismatch"
  | "record-original-path-mismatch";

export interface ArchiveOrphanCandidate {
  readonly sessionId: string;
  readonly originalPath: string;
  readonly archivePath: string;
  readonly metadata: ArchiveOrphanMetadata;
  readonly file: SessionFileSnapshot;
}

export type ArchiveOrphanInspection =
  | { status: "absent"; candidatePath: string }
  | {
      status: "rejected";
      candidatePath: string;
      reason: ArchiveOrphanRejectionReason;
      error?: unknown;
    }
  | { status: "match"; candidate: ArchiveOrphanCandidate };

export type ArchiveOrphanIntegrityReason =
  | "quarantine-bytes-mismatch"
  | "candidate-identity-changed";

export class ArchiveOrphanIntegrityError extends Error {
  readonly candidatePath: string;
  readonly quarantinePath: string;
  readonly reason: ArchiveOrphanIntegrityReason;
  constructor(
    candidatePath: string,
    quarantinePath: string,
    reason: ArchiveOrphanIntegrityReason
  );
}

export interface QuarantinedArchiveOrphan {
  readonly sessionId: string;
  readonly originalPath: string;
  readonly quarantinePath: string;
  readonly byteLength: number;
  readonly sha256: string;
}

export type ArchiveOrphanReclaimOutcome =
  | {
      status: "quarantined";
      orphan: QuarantinedArchiveOrphan;
    }
  | { status: "absent"; sessionId: string; originalPath: string }
  | {
      status: "preserved";
      sessionId: string;
      originalPath?: string;
      reason: ArchiveOrphanRejectionReason | "legacy-record";
    }
  | {
      status: "failed";
      sessionId: string;
      originalPath?: string;
      quarantinePath?: string;
      error: unknown;
    };

export interface ArchiveOrphanReclaimResult {
  outcomes: ArchiveOrphanReclaimOutcome[];
}

export function inspectArchiveOrphan(
  record: ArchivedSessionRecord,
  candidatePath: string
): Promise<ArchiveOrphanInspection>;

export function quarantineArchiveOrphan(
  candidate: ArchiveOrphanCandidate,
  orphanDirectory: string
): Promise<QuarantinedArchiveOrphan>;

function isIso8601Timestamp(value: unknown): value is string;
function safeArchiveOrphanId(sessionId: string): string;
```

`safeArchiveOrphanId` replaces every character outside `[a-zA-Z0-9._-]` with `_`, maps `""`, `"."` and `".."` to `"session"`, and is used solely as a single directory-name component. Preserve the original session ID in diagnostics.

The recovered metadata interface is a checked view of parsed data. The original buffer is the quarantine payload. Avoid reserializing JSON or normalizing the orphan's name, timestamp, whitespace or key order.

### 3.4 `src/server/sessions/sessionArchiveStore.ts`

Retain the exact existing `ArchiveSessionInput`, `ArchivedSessionRecord` and `SessionArchiveFile` declarations. Add the following declarations.

```ts
import type {
  ArchiveOrphanRejectionReason,
  ArchiveOrphanReclaimOutcome,
  ArchiveOrphanReclaimResult,
} from "./sessionArchiveOrphan.js";
import type { SessionFileSnapshot } from "./sessionArchiveFiles.js";

export type SessionArchiveDiagnostic =
  | {
      code: "orphan-quarantined";
      sessionId: string;
      originalPath: string;
      quarantinePath: string;
      byteLength: number;
      sha256: string;
    }
  | {
      code: "orphan-preserved";
      sessionId: string;
      originalPath?: string;
      reason: ArchiveOrphanRejectionReason | "quarantine-io-failed";
      error?: unknown;
    }
  | {
      code: "orphan-reclaim-failed";
      sessionId: string;
      originalPath?: string;
      quarantinePath?: string;
      error: unknown;
    }
  | {
      code: "restore-unreferenced-archive";
      sessionId: string;
      originalPath: string;
      archivePath: string;
      error: unknown;
    };

export interface SessionArchiveStoreOptions {
  onDiagnostic?: (diagnostic: SessionArchiveDiagnostic) => void;
}

/**
 * `present` / `absent` come from re-reading the index after a failed replacement.
 * `unknown` means that re-read itself failed; callers must then make no commit claim.
 */
/**
 * Observed outcome of a failed index replacement, derived by re-reading the index and
 * comparing each affected record with the value the write intended. This is
 * operation-agnostic: it works for an added record, an updated record, a removed record,
 * and a batch that mixes all three.
 */
export type SessionArchiveIndexState = "intended" | "previous" | "mixed" | "unknown";
export type SessionArchiveIndexOperation = "archive" | "restore" | "delete";

/**
 * Raised when the archive index could not be durably replaced.
 * `observedIndexState` is the state re-read from disk after the failure. It is
 * authoritative for pre-commit / post-commit classification; callers never infer
 * commit status from which filesystem call threw.
 */
export class SessionArchiveIndexWriteError extends Error {
  readonly operation: SessionArchiveIndexOperation;
  readonly affectedSessionIds: readonly string[];
  /** Absent for record-only writes (legacy shapes, deletion) that move no session file. */
  readonly originalPath: string | undefined;
  readonly archiveIndexPath: string;
  /**
   *   intended -> every affected record already equals the intended value (committed)
   *   previous  -> every affected record still equals its pre-write value (not committed,
   *                including "still absent" for a record the write would have added)
   *   mixed     -> a batch is partly applied; report it and take no automatic action
   *   unknown   -> the re-read failed; no commit claim
   */
  readonly observedIndexState: SessionArchiveIndexState;
  constructor(
    operation: SessionArchiveIndexOperation,
    affectedSessionIds: readonly string[],
    originalPath: string | undefined,
    archiveIndexPath: string,
    observedIndexState: SessionArchiveIndexState,
    cause: unknown
  );
}

interface PreparedArchiveFile {
  source?: SessionFileSnapshot;
  archive?: SessionFileSnapshot;
}
```

The store's new or behaviorally changed members have these signatures.

```ts
constructor(
  filePath?: string,
  archiveDir?: string,
  options?: SessionArchiveStoreOptions
);

private readonly options: SessionArchiveStoreOptions;

async archive(session: ArchiveSessionInput): Promise<ArchivedSessionRecord>;
async archiveMany(
  sessions: readonly ArchiveSessionInput[]
): Promise<ArchivedSessionRecord[]>;
async restore(sessionId: string): Promise<void>;
async reclaimOrphan(
  sessionId: string
): Promise<ArchiveOrphanReclaimOutcome>;
async reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>;
private reclaimRecordOrphan(
  record: ArchivedSessionRecord
): Promise<ArchiveOrphanReclaimOutcome>;
private reportDiagnostic(diagnostic: SessionArchiveDiagnostic): void;
/**
 * Resolves only after the temp write, its fsync, the rename over the index, and the
 * following directory fsync. On any failure it re-reads the index and throws
 * SessionArchiveIndexWriteError whose `observedIndexState` compares the re-read index
 * against the value this write intended, per affected session id. Comparison is on the
 * canonical JSON of each record, so it distinguishes an add, an in-place update of an
 * existing record (same id, different snapshot), a removal, and any batch mixture.
 *   intended -> the write committed
 *   previous -> the write did not commit
 *   mixed    -> partly applied; report, preserve everything, take no automatic action
 *   unknown  -> the re-read failed; no commit claim, every file preserved, both errors reported
 * `originalPath` is omitted by record-only writes that move no session file.
 */
private write(
  data: SessionArchiveFile,
  context: {
    operation: SessionArchiveIndexOperation;
    affectedSessionIds: readonly string[];
    originalPath?: string;
  }
): Promise<void>;

async function copySessionFileToArchive(
  source: string,
  archivePath: string,
  existingRecord: ArchivedSessionRecord | undefined
): Promise<PreparedArchiveFile>;

async function removeActiveSessionFile(
  prepared: PreparedArchiveFile
): Promise<void>;

async function restoreSessionFile(
  record: ArchivedSessionRecord,
  orphanDirectory: string,
  changed: () => void,
  report: (diagnostic: SessionArchiveDiagnostic) => void
): Promise<SessionFileSnapshot>;

function restoreConflict(originalPath: string): Error;
```

`restoreSessionFile` is called only for a record with two defined, unequal paths. Its implementation narrows those fields locally and obtains the archived source snapshot. Its result identifies that source for the final verified unlink after record removal. `changed()` is called immediately after destination linking so `SessionArchiveMutationError.changedCwds` continues to cover an operation that changed durable history before rejecting.

Remove the old private `moveFile(source, destination, changed)` implementation and its restore use. Retain `pathExists`, `trackMutation`, `exclusive`, parsers, getters, deletion methods and their signatures. `pathExists` may continue serving the existing deletion path. Restore occupancy detection uses `lstat`, which also detects broken symlinks.

The existing mutation error remains exactly the following class contract.

```ts
export class SessionArchiveMutationError extends Error {
  readonly changedCwds: readonly string[];
  constructor(changedCwds: readonly string[], cause: unknown);
}
```

Its `.name` remains `"SessionArchiveMutationError"`. Its message remains `cause instanceof Error ? cause.message : String(cause)` and its cause remains the supplied value.

`reclaimOrphan` is the targeted, bounded post-archive operation. It looks up an exact full ID within `exclusive`. A missing record produces `{ status: "preserved", sessionId, reason: "legacy-record" }` and performs no candidate IO. `reclaimOrphans` takes one index snapshot inside one `exclusive` operation and visits each record once in index order. Neither method calls the other public method while holding the queue. Both use the private `reclaimRecordOrphan` helper, avoiding recursive queue acquisition. A record with either path undefined or with equal paths returns `preserved` with `reason: "legacy-record"`, performing no transcript IO. Legacy-record and absent outcomes are silent in both diagnostic reporters.

The quarantine root is exactly `join(this.archiveDir, "orphans")`, including when the archive directory was injected. Recovery never enumerates the entire active sessions tree or recovers an unindexed candidate.

`reportDiagnostic` invokes the optional callback. A callback failure is contained at this logging boundary and must preserve the filesystem operation's established result. It cannot convert a completed restore into a failure.

### 3.5 `src/server/sessions/piSessionService.ts`

Add these fields and private APIs to `PiSessionService`.

```ts
private readonly retiredSessions: WeakSet<PiAgentSession>;
private readonly archivingSessionIds: Map<string, number>;
private readonly sessionManagerOwners: WeakMap<PiSessionManager, PiAgentSession>;
private readonly sessionManagerWriteLifecycle: SessionManagerWriteLifecycle;

private beginArchive(sessionId: string): void;
private endArchive(sessionId: string): void;
private withArchiveMarkers<T>(
  sessionIds: readonly string[],
  operation: () => Promise<T>
): Promise<T>;
private retireSession(session: PiAgentSession): void;
private sessionWritable(session: PiAgentSession): boolean;
private metadataWriteSuppressionReason(
  session: PiAgentSession
): MetadataWriteSuppressionReason | undefined;
private assertSessionWritable(session: PiAgentSession): void;
private assertArchiveInactive(sessionIdOrPrefix: string): void;
private hasArchiveBlockingWork(session: PiAgentSession): boolean;
private writeSessionMetadata(
  session: PiAgentSession,
  description: string,
  write: () => void
): MetadataWriteResult;
private reportArchiveDiagnostic(diagnostic: SessionArchiveDiagnostic): void;
private sweepArchivedSessionOrphan(
  record: ArchivedSessionRecord
): Promise<void>;
private resolveActiveSession(
  ref: PiSessionLookup,
  options: Pick<CreateSessionRuntimeOptions, "notificationGeneration">
): Promise<ActiveSession<PiSessionRuntime>>;
```

Initialize all collections empty. `metadataWriteSuppressionReason` returns `"retired"` first when both facts hold, then `"archiving"`, otherwise `undefined`. `sessionWritable` is exactly the negation of those two facts. It intentionally supports fresh, unbound initialization.

`sessionManagerWriteLifecycle.decorate` installs `guardSessionManagerWrites` with a closure that reads the current owner from `sessionManagerOwners`. For a registered owner it calls `metadataWriteSuppressionReason(owner)`. Before an owner exists it consults the manager's current `getSessionId()` against `archivingSessionIds`. `register` stores the actual session object under its actual manager. Registration happens after every factory result, including SDK-driven replacements, and immediately after an injected `createAgentRuntime` returns. The factory-side decoration remains the required production append boundary.

Add the optional warning method to the existing logger interface, preserving lightweight existing logger implementations.

```ts
export interface PiSessionLogger {
  info(details: Record<string, unknown>, message: string): void;
  warn?(details: Record<string, unknown>, message: string): void;
}
```

Assign `this.logger` before creating a default archive store. Construct that store with `onDiagnostic: diagnostic => this.reportArchiveDiagnostic(diagnostic)`. The diagnostic reporter calls the injected `warn` when present for failures/preserved conflicts/unreferenced files and otherwise calls `info`, preserving the logger receiver. Successful quarantine uses `info`.

Extend the existing repository type with one optional targeted recovery capability. Existing injected repositories remain structurally compatible.

```ts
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
```

The runtime-factory adapter changes as follows. Existing fields of `CreateAgentRuntimeOptions` retain their declarations.

```ts
interface CreateAgentRuntimeOptions {
  cwd: string;
  agentDir: string;
  sessionManager: PiSessionManager;
  delegationToolsEnabled: boolean;
  initialModel?: AgentModel;
  initialThinkingLevel?: ClientThinkingLevel;
  sessionWriteLifecycle: SessionManagerWriteLifecycle;
}

function defaultCreateAgentRuntime(
  createRuntime: PiWebUiCreateAgentSessionRuntimeFactory,
  options: CreateAgentRuntimeOptions
): Promise<PiSessionRuntime>;

type CreateAgentRuntime = (
  createRuntime: PiWebUiCreateAgentSessionRuntimeFactory,
  options: CreateAgentRuntimeOptions
) => Promise<PiSessionRuntime>;

function createRuntimeWithOneShotSessionOptions(
  createRuntime: PiWebUiCreateAgentSessionRuntimeFactory,
  initialModel: AgentModel | undefined,
  initialThinkingLevel: ClientThinkingLevel | undefined,
  delegationToolsEnabled: boolean,
  sessionWriteLifecycle: SessionManagerWriteLifecycle
): CreateAgentSessionRuntimeFactory;
```

The returned factory consumes one-shot options as today. Immediately before calling the injected `createRuntime`, call `sessionWriteLifecycle.decorate(options.sessionManager)`. Await the result, call `register(result.session)`, and return that result. The same decorated factory remains stored in `AgentSessionRuntime`, so SDK fork/resume/new/import managers reach it. Preserve `createDefaultRuntimeFactory`'s existing exported signature and model/rate-limit/resource behavior.

The following existing methods change internally while retaining these exact signatures.

```ts
constructor(
  events: SessionEventHub,
  deps: PiSessionServiceDependencies
);

async archive(ref: PiSessionLookup): Promise<void>;
async archiveMany(
  refs: readonly SessionBulkMutationRef[]
): Promise<SessionBulkArchiveResponse>;
async archiveTree(ref: PiSessionLookup): Promise<ClientArchiveSessionsResponse>;
async restore(ref: PiSessionLookup): Promise<void>;
async deleteArchived(ref: PiSessionLookup): Promise<void>;
async deleteArchivedMany(
  refs: readonly SessionBulkMutationRef[]
): Promise<SessionBulkDeleteArchivedResponse>;
async cleanup(
  request: NormalizedSessionCleanupRequest
): Promise<ClientSessionCleanupExecuteResponse>;
async forceCleanup(): Promise<ClientSessionCleanupExecuteResponse>;
async dispose(): Promise<void>;
async stop(ref: PiSessionLookup): Promise<void>;

private closeActive(
  sessionId: string,
  notificationPolicy?: NotificationClosePolicy
): Promise<void>;
private assertWritable(ref: PiSessionLookup): Promise<void>;
private getActive(
  ref: PiSessionLookup,
  options?: Pick<CreateSessionRuntimeOptions, "notificationGeneration">
): Promise<ActiveSession<PiSessionRuntime>>;
private openExistingSession(
  sessionId: string,
  cwd: string,
  openSessionManager: () => PiSessionManager,
  options?: Pick<
    CreateSessionRuntimeOptions,
    "notificationGeneration" | "notifications"
  >
): Promise<ActiveSession<PiSessionRuntime>>;
private pendingSessionOpenPromises(
  sessionId?: string
): Promise<ActiveSession<PiSessionRuntime>>[];
private create(
  sessionManager: PiSessionManager,
  cwd: string,
  options?: CreateSessionRuntimeOptions
): Promise<ActiveSession<PiSessionRuntime>>;
private bindRuntime(
  active: ActiveSession<PiSessionRuntime>,
  session?: PiAgentSession
): void;
private beginSessionEntryMutation(
  session: PiAgentSession,
  action: string
): void;
private runSessionModelPolicyMutation<T>(
  session: PiAgentSession,
  action: string,
  operation: () => Promise<T>
): Promise<T>;
private runTreeExclusiveOperation<T>(
  targets: readonly TreeExclusiveOperationTarget[],
  activeError: string,
  operation: () => Promise<T>
): Promise<T>;
private assertModelPolicyMutationIdle(
  session: PiAgentSession,
  action: string
): void;
private applyGeneratedSessionName(
  session: PiAgentSession,
  name: string | undefined
): void;
private flushDeferredTreeNavigationWork(session: PiAgentSession): void;
private persistSubsessionLink(link: TrackedSubsessionLink): void;
private persistSubsessionChildMarker(
  parentSessionId: string,
  childSessionId: string
): void;
private getOrOpenTrackedSubsession(sessionId: string): Promise<PiAgentSession>;
private getOrOpenParentForSubsession(
  parentSessionId: string,
  childSessionId: string
): Promise<PiAgentSession>;
private archiveStoreArchive(
  input: ArchiveSessionInput
): Promise<ArchivedSessionRecord>;
private archiveStoreArchiveMany(
  inputs: readonly ArchiveSessionInput[]
): Promise<ArchivedSessionRecord[]>;
```

Keep `PendingSessionOpen`'s current declaration. An early lookup reservation stores the supplied lookup ID in `sessionId`. The resolved reservation stores the full ID. `pendingSessionOpenPromises(fullId)` includes exact reservations and reservations for which `fullId.startsWith(pending.sessionId)` is true, deduplicating identical promises. Section 4.3 fixes their keys and release behavior.

The two final metadata append methods change their result signatures.

```ts
private appendSessionModelPolicy(
  session: PiAgentSession,
  policy: SessionModelPolicy
): MetadataWriteResult;
private appendSessionCreationSource(
  session: PiAgentSession,
  source: SessionCreationSource
): MetadataWriteResult;
```

Retain all existing validation and genuine error strings inside these methods. Run their final SDK append through `writeSessionMetadata`. On suppression return immediately, before success verification, cache refresh or success publication. A live initialization follows the existing append, verify, commit and rollback sequence. A live transition follows the existing model-first/thinking-second sequence. The admitted policy/entry counter excludes archive during these sequences. A stale continuation reaching a mutation seam fails admission before its operation starts.

The constructor's `SessionCommandService<PiAgentSession>` wiring adds the naming callback from section 3.6. The description strings passed to `writeSessionMetadata` are exactly `"generated session name"`, `"command session name"`, `"related session name"`, `"session model policy"`, `"session creation source"`, `"subsession parent link"` and `"subsession child marker"` at their respective call sites. The command callback receives the caller's description to distinguish direct and related naming.

### 3.6 `src/server/sessions/sessionCommandService.ts`

```ts
import type { MetadataWriteResult } from "./sessionManagerWriteGuard.js";

export interface SessionCommandNaming<
  TSession extends CommandSession = CommandSession
> {
  listSessionNames?: (cwd: string) => Promise<readonly string[]>;
  writeSessionName?: (
    session: TSession,
    name: string,
    description: "command session name" | "related session name"
  ) => MetadataWriteResult;
}
```

Change the constructor's fifth parameter type to `SessionCommandNaming<TSession>`, retaining its default `{}`. Add one private adapter and retain the existing naming entry-point signatures.

```ts
constructor(
  getActive: GetCommandActiveSession<TSession>,
  prompt: (sessionId: string, text: string) => Promise<void>,
  events: CommandEventPublisher,
  lifecycle?: SessionCommandLifecycle<TSession>,
  naming?: SessionCommandNaming<TSession>
);

private writeSessionName(
  session: TSession,
  name: string,
  description: "command session name" | "related session name"
): MetadataWriteResult;
private nameSession(
  active: CommandActiveSession<TSession>,
  name: string
): ClientCommandResult;
private tryNameRelatedSession(session: TSession, name: string): void;
```

The private adapter delegates to the injected callback when provided. Otherwise it calls `session.setSessionName(name)` and returns `{ status: "written" }`, preserving independent command-service callers. `/name` returns `{ type: "done" }` on suppression. It publishes a name event and the existing named-session response only for `written`. `tryNameRelatedSession` returns on suppression. Its existing catch still emits its existing naming-failure output for a real exception. Preserve clone/fork's current-name selection, current-leaf recheck, replacement lock and successful session response.

### 3.7 `src/server/sessiond/sessionDaemonStartup.ts`

```ts
import type { ArchiveOrphanReclaimResult } from "../sessions/sessionArchiveOrphan.js";

export interface SessionDaemonStartupSteps<Runtime> {
  logger: SessionDaemonStartupLogger;
  createRuntime(): Runtime | Promise<Runtime>;
  registerRoutes(runtime: Runtime): void;
  listen(runtime: Runtime): Promise<void>;
  migrateArchive?: () => Promise<LegacySessionArchiveMigrationResult>;
  reclaimArchiveOrphans?: () => Promise<ArchiveOrphanReclaimResult>;
}

export async function runSessionDaemonStartup<Runtime>(
  steps: SessionDaemonStartupSteps<Runtime>
): Promise<Runtime>;

function reportArchiveOrphanReclaimResult(
  result: ArchiveOrphanReclaimResult,
  logger: SessionDaemonStartupLogger
): void;
```

When omitted, the reclaim callback is `() => new SessionArchiveStore().reclaimOrphans()`. It uses the configured default archive index and directory, evaluated after migration. Keep the current migration callback default and all migration reporting. Report individual outcomes with paths. A whole-call rejection, including an unreadable archive index, warns and continues. Startup reporting has its own logger and needs no store diagnostic callback.

## 4. Lifecycle and writer audit

### 4.1 Retirement and marker transitions

1. `beginArchive(fullId)` synchronously increments the count for the exact full session ID.
2. `withArchiveMarkers` deduplicates full IDs in first-seen order, increments every count before invoking the asynchronous operation, awaits the operation inside `try`, and decrements each acquired count in `finally`.
3. `endArchive(fullId)` decrements one acquired reference. Delete the entry at zero. Calling an unbalanced release is a programming error in tests. Production code releases solely through the helper's `finally`.
4. `retireSession(session)` adds the object to `retiredSessions`. The mark is permanent for that object. Reopening creates a fresh object and a fresh manager association.
5. `closeActive` retires every currently registered session for the target ID before its first `await`. It awaits the already registered pending opens and then re-reads `active`, retiring every object now registered for that ID before detaching any of them. Preserve the existing queue clearing, notification, unread, unsubscribe, abort and disposal ordering after this retirement boundary.
6. `dispose` retires all current objects before awaiting pending opens, re-collects and retires the objects resulting from those opens, then performs the existing teardown. Its permanent object marks survive collection clearing.
7. `stop`, restore and archived deletion enter `closeActive`, obtaining the same early retirement. Restore and deletion also acquire their full-ID markers before any close.
8. At the top of the installed `setRebindSession` callback, retire the prior `boundSession` when the incoming object differs. Do this before `prepareUnreadRuntimeRebind` or any other await. Associate the replacement manager and object before binding it. Preserve notification replacement and unread behavior.
9. A create failure completes required initialization rollback, retires every session object owned by that failed runtime, and then aborts/disposes it. A runtime rejected for archive admission is also retired before teardown.
10. `reloadSessionRuntime` calls the SDK's in-place `session.reload()`. The existing object stays writable after successful reload. Route-level `reload(ref)` closes and opens a runtime, so its outgoing object is retired through `closeActive` and its new object is registered normally.

`writeSessionMetadata` calls `metadataWriteSuppressionReason` immediately before the synchronous `write()` callback. Suppression returns its discriminated result and emits the single diagnostic in section 7. There is no SDK call on that path. A thrown SDK error escapes unchanged, including object identity. A successful callback returns `{ status: "written" }`.

### 4.2 Mutation admission

`beginSessionEntryMutation`, `assertModelPolicyMutationIdle`, `runSessionModelPolicyMutation` and the session-bearing targets of `runTreeExclusiveOperation` check `assertSessionWritable` before changing counters or invoking the operation. This closes a continuation that held an old session across an await and resumes after the archive marker has been released. Preserve the existing tree-navigation error priority for a currently live session, then apply lifecycle admission, then the existing busy-work policy.

A reference-level `assertWritable` checks marker admission before the archive lookup, repeats it after the awaited lookup using the resolved full ID when available, and preserves the existing archived-record error. Prefix lookups inspect exact marked IDs first, then marked IDs beginning with the supplied prefix. A supplied CWD retains the existing lookup authorization checks. Marker matching does not authorize a cross-CWD lookup.

`hasActiveWork` and cleanup's existing active-status projection continue to include the entry counter and tree locks. During a model-policy mutation, the policy count and entry count are acquired in the same synchronous turn. The explicit policy admission check runs before changing either counter. No interval exists in which an admitted policy mutation is invisible to archive preconditions.

Inside an archive operation that already owns `runTreeExclusiveOperation`, recheck work with `hasArchiveBlockingWork`. Its exact predicate is `treeNavigations.has(session) || isSessionEntryMutationActive(session) || isModelPolicyMutationActive(session) || sessionHasActiveWork(session, compactionQueuedMessages(session.sessionId).length)`. The earlier exclusive admission already checked other tree-exclusive owners. This later predicate excludes that operation's own exclusive reservation, which would otherwise make every archive reject itself through `hasActiveWork`.

### 4.3 Pending opens and runtime construction

1. `getActive` checks a marker synchronously, before returning an already active runtime or starting an open.
2. For a cold lookup it installs an early reservation before the first archive lookup or session-list await. Its key is `JSON.stringify(["lookup", scopedCwdOrNull, requestedId])`, with a canonical scoped CWD. Defer the asynchronous resolver with `Promise.resolve().then(...)` so reservation installation occurs first.
3. The early reservation's body is `resolveActiveSession(ref, options)`, containing the old archive/list resolution logic. It repeats marker checks after every asynchronous resolution and with the resolved full ID immediately before calling `openExistingSession`.
4. `openExistingSession` retains resolved-ID single-flight behavior under `JSON.stringify(["resolved", canonicalizeStoredCwd(cwd), sessionId])`. It checks the marker before returning an active runtime, before creating a manager and before starting `create`.
5. Exact and prefix requests resolving to one full ID share the resolved reservation. The resolver must not wait on its own lookup reservation. Both reservation kinds remove only their own matching map entry in `finally` on success or failure.
6. `closeActive(fullId)` observes lookup-prefix reservations as specified in section 3.5. It awaits them with `Promise.allSettled`, then retires/detaches any runtime that completed. A resolver refused by the marker performs no runtime creation.
7. `create` checks the manager's full ID before `sessionAllowsDelegationTools`, after that await, after `createAgentRuntime`, after extension binding and immediately before policy/source initialization and final binding. Pass `sessionWriteLifecycle: this.sessionManagerWriteLifecycle` in its `createAgentRuntime` options. A check failure uses the existing create cleanup path. Register the runtime's actual session/manager after construction so fake/injected runtimes receive service lifecycle ownership too.
8. `bindRuntime` rejects a retired object or marked ID immediately before `active.set`. A previously admitted open cannot register a writable runtime after close.
9. Tracked-child and parent-notification open helpers
   (`getOrOpenTrackedSubsession`, `getOrOpenParentForSubsession`) acquire the same early
   reservation as `getActive` **before their first await** — the header read and the
   session-list lookup — using the key
   `JSON.stringify(["lookup", scopedCwdOrNull, requestedId])` for the requested parent or
   child ID. The reservation body performs header validation, re-checks the marker with the
   resolved full ID, and then calls `openExistingSession`. Without that reservation the
   helper can read a header, suspend while an archive completes and clears its marker, then
   pass the post-await check and open the removed original path, where the SDK would
   initialise a fresh session ID. Their `create` calls receive the final binding checks in
   item 8, and the reservation guarantees the ID is still refused if the archive began
   during the header read.

### 4.4 Archive-family admission and release

Preserve `runSessionOrderMutation` around the entry points that already use it. Preserve store serialization, bulk response shapes and busy-session skipping.

| Entry point | IDs marked together before its first close | Existing failure reporting |
| --- | --- | --- |
| `archive` | Resolved target ID, after archive input resolution and the existing exclusive-work admission | Existing single-operation rejection |
| `archiveMany` | Every ready plan item's full ID before the close loop | Per-session failure arrays |
| `archiveTree` | Every unarchived target ID before any target closes | Existing tree-level rejection |
| `cleanup` | Every non-busy archive input and delete record admitted for this execution, before the first close in either group | Existing execution rejection and skipped-busy list |
| `forceCleanup` | Every non-busy archived delete record, before the close loop | Existing execution rejection and skipped-busy list |
| `restore` | Resolved archived ID, before close or store restore | Existing restore rejection |
| `deleteArchived` and `deleteArchivedMany` | Admitted archived record IDs, before any close | Existing single/bulk delete reporting |

Within the marked window, recheck `hasArchiveBlockingWork` immediately before closing a target, using that entry point's existing busy error/skip behavior. In `closeActive`, when the notification policy is `{ kind: "clear", reason: "archive" }`, repeat this predicate after the pending-open await and before detaching the re-read runtime. If busy work is found there, retain a local admission error with message `Stop current session activity before archiving`, finish the existing detach/abort/dispose cleanup of the already-retired object, then throw that error before returning to the caller. A teardown failure retains its existing precedence. No file-copy operation runs. This leaves a subsequent lookup able to construct a fresh writable runtime after marker release. Stop, restore, disposal and deletion retain their existing abort/close behavior. This preserves the archive's own tree-exclusive reservation while refusing an appending operation admitted during asynchronous archive-input discovery.

After each successful store `archive` result, call `sweepArchivedSessionOrphan(record)` exactly once before releasing its archive marker. For a native `archiveMany`, sweep every returned record once. The existing single-item fallback already sweeps through `archiveStoreArchive` and receives no second sweep. `sweepArchivedSessionOrphan` calls the optional repository `reclaimOrphan(record.sessionId)`. An unavailable optional capability is a no-op for legacy injected repositories. A thrown reclaim error becomes a diagnostic with the record's original/archive paths and preserves the committed archive outcome. Store-reported preserved/failed outcomes are already diagnostic-bearing.

The sweep uses one inspection per target, with no timer, polling loop or delayed task. Guarded SDK appends provide future prevention throughout the old object's lifetime. Startup and the bounded sweep recover previously produced stubs.

Every acquired marker is released even after close failure, copy failure, index failure, source unlink failure, quarantine failure, unread cleanup failure or a per-session bulk failure. A pre-commit failure leaves the active source and no new record. A subsequent public mutation opens a fresh runtime and succeeds. The old retired object stays retired. A post-commit failure retains the archive record and its existing read-only error. Force-cleanup starts with committed archived records, so its failure control asserts read-only behavior.

### 4.5 Exhaustive writer mapping

| Writer/continuation | Final protection | Required observation |
| --- | --- | --- |
| `maybeGenerateSessionName` promise success/fallback | Preserve the current identity guard and its comment in `applyGeneratedSessionName`, then call the metadata helper | Late title reaches neither SDK append nor name event |
| Deferred generated title released by tree navigation | Existing active-identity completion check plus helper | Stop/dispose discards the pending title |
| `/name` | Injected command naming adapter and helper | Suppression returns bare done, real persistence error propagates |
| Fork selection response after `nextRelatedSessionName` | Tree replacement admission checks retained session retirement, final related naming uses helper | An archived source cannot initiate a stale replacement |
| `/clone` after name lookup and runtime replacement | Same admission and final helper | Preserve current-leaf lookup and name-counter behavior |
| Policy update after target/model refresh | Policy and entry admission, final policy custom append through helper | Stale pre-admission continuation is rejected |
| Direct Exact model/cycle/thinking routes | Policy seam and SDK append decoration | SDK auth/model-selection continuations cannot append after retirement |
| `applyExactSelection` and rollback | SDK append decoration plus helper for policy persistence | Real SDK persistence errors retain rollback behavior |
| Policy initialization and creation-source initialization before `bindRuntime` | Factory decoration permits fresh managers, metadata helper permits fresh objects | Required initial entries remain durable and verifiable |
| Parent subsession link after child creation and unread registration | Metadata helper around final parent `appendCustomEntry` | Retired/marked parent receives no link |
| Child subsession marker | Metadata helper around final child `appendCustomEntry` | Retired/marked child receives no marker |
| Parent completion notification after parent/header lookup | Open admission, entry admission and SDK decoration | Deferred SDK delivery after counter release is suppressed |
| Prompt preflight, compaction queue drain and extension-command prompt | Existing entry seam plus SDK decoration | No late message/custom/context append recreates a retired file |
| Manual/automatic compaction and shell completion | Existing counters/abort behavior plus SDK decoration | Late append is blocked after stop/dispose |
| SDK tree summary/label append after await | Existing tree lock plus manager decoration | Existing archive refusal while navigation is active, late retired append suppressed |
| SDK extension `appendEntry`, `setLabel`, `setSessionName`, virtual-model state, boundary drafts and usage/cache-warm append | Shared `_appendEntry` decoration | All public append surface contract checks pass |
| Runtime fork/new/resume/import manager | Decoration in the reused one-shot runtime factory | Internally created replacement manager is protected before initial SDK appends |
| In-place `/reload` | Existing tree-exclusive operation, same-object lifecycle | Metadata still writes after reload |
| Route-level reload and changed-object rebind | Outgoing object retirement, incoming manager decoration/registration | Old manager writes suppressed, fresh object writes admitted |
| `detachParent` direct file rewrite | Existing session-order mutation queue shared with archive/restore | Awaiting detach completes before queued archive reads/removes the file |
| Pin/unpin/reorder and unread/notification stores | Existing separate stores and ordering | Their writes retain their current persistence and publication behavior |

The direct `clearParentSession` file rewrite is covered by the existing order queue. It is not routed through a synchronous SDK metadata callback. Its regression proves this existing serialization through the normal service entry points.

## 5. Exact orphan predicate

Apply these rules in order. Return the first failing rule's literal reason. Inspection itself performs read-only filesystem operations. `ENOENT` from the candidate's initial `lstat` produces `status: "absent"`. Candidate disappearance after an initial successful `lstat` is an identity failure. The legacy restore short-circuit in section 6.4 executes before this predicate.

### Rule 1. Path type

Call `lstat(candidatePath, { bigint: true })`. Require `isFile()`. Reject symlinks, including broken symlinks and symlinks to regular files, directories, FIFO, sockets and devices as `candidate-not-regular`. An initial `lstat` error other than `ENOENT` is `candidate-lstat-failed`, carrying the original error.

### Rule 2. Descriptor identity

Call `open(candidatePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)`. Call `handle.stat({ bigint: true })`. Require a regular file and equal device and inode to Rule 1. A changed identity, `ENOENT`, `ELOOP` or an opened non-regular object is `candidate-identity-changed`. Other open errors are `candidate-open-failed`. A stat failure is `candidate-fstat-failed`. Read the bytes with `handle.readFile()` and close the descriptor. Read failure is `candidate-read-failed`.

The flags prevent following a swapped symlink and prevent a swapped FIFO from blocking the read. Do not use `access`, `stat` or a later pathname `readFile` as the inspected candidate identity.

### Rule 3. Byte and line shape

1. Decode the buffer with a fatal UTF-8 decoder, with BOM preservation enabled (`new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })`). Decode failure is `candidate-invalid-utf8`.
2. A literal carriage return anywhere is `candidate-has-carriage-return`.
3. A UTF-8 BOM at the start is `candidate-has-bom`.
4. Require one final byte `0x0a`, exactly one newline in the entire decoded string, and a non-empty prefix before it. Failure is `candidate-line-shape`.
5. Parse that prefix with `JSON.parse`. Parse failure is `candidate-invalid-json`.
6. Require a non-null object whose value is not an array. Failure is `candidate-not-object`.

JSON lexical whitespace around the single object is accepted. Empty content, a second physical line, a blank line, missing final LF, CRLF, multiple final LFs and multiple concatenated JSON objects are rejected. Escaped `\n` inside a string is JSON data and does not create another physical line. Quarantine preserves every byte.

### Rule 4. Type and key inventory

Require `value.type === "session_info"`, otherwise `candidate-wrong-type`. Require every own key to belong to `type`, `id`, `parentId`, `timestamp`, `name`, otherwise `candidate-unknown-key`. All five fields must then satisfy Rule 5. Key order is immaterial. An added SDK field remains a preservation case until reviewed against this contract.

### Rule 5. Values

Check values in the following order.

| Field | Accepted value | Rejection reason |
| --- | --- | --- |
| `id` | String with `length > 0` | `candidate-invalid-id` |
| `timestamp` | Complete ISO-8601 date-time accepted by the rule below | `candidate-invalid-timestamp` |
| `name` | String with `trim().length > 0` | `candidate-invalid-name` |
| `parentId` | `null`, or string with `length > 0` | `candidate-invalid-parent-id` |

`isIso8601Timestamp(value)` is a **strict** ISO-8601 instant check, deliberately narrower
than the design's "parses as ISO-8601" wording. Narrowing is safe: a non-matching timestamp
preserves the candidate and keeps the ordinary restore conflict, so it can never delete a
file. The rule is the regular expression below, followed by finite `Date.parse(value)` and
valid Gregorian calendar/time components (leap-year day bounds included; hours 00–23,
minutes and seconds 00–59, offset hours/minutes within the same bounds; optional one-to-nine
digit fractional seconds; `Z` or a numeric offset).

```ts
/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u
```

The SDK's emitted `new Date().toISOString()` form is accepted. Date-only strings, locale
dates, calendar-normalised impossible dates such as `2024-02-30T12:00:00Z`, non-string
timestamps and non-finite parse results are rejected, which is what the named
`rejects invalid ... timestamps` test asserts. Missing fields fail their field-specific rule. The ID rule uses non-empty string length as approved. The name rule alone applies trimming.

The accepted JSON view is exactly the following shape, with all fields required.

```json
{
  "type": "session_info",
  "id": "orphan-entry",
  "parentId": "user-entry",
  "timestamp": "2026-11-21T12:00:03.000Z",
  "name": "Generated session title"
}
```

### Rule 6. Archived header and parent binding

Read the file named by `record.archivePath` without constructing an SDK manager. A missing path/file is `archive-missing`. An unreadable, non-regular, symlinked or identity-changing archived file is `archive-unreadable`. Use the same descriptor-bound read helper.

Decode the archive bytes as UTF-8. Parse the first physical record directly, allowing a trailing CR on that archive line for existing CRLF transcripts. Require a non-array JSON object with `type === "session"` and a string `id`. Missing, malformed, undecodable or headerless first content is `archive-header-invalid`. Require `header.id === record.sessionId`, otherwise `archive-session-id-mismatch`.

If `metadata.parentId === null`, parent binding succeeds. Otherwise collect string `id` values from every parseable object record in the archived bytes, including the header. Blank or malformed later lines contribute no ID. Require the parent string in that set, otherwise `archive-parent-id-mismatch`. Inspect the whole append-order archive. An earlier branch record is sufficient. A last-record-only check would reject a legitimate `branch()` orphan.

### Rule 7. Record/path binding

Require `record.originalPath` to be a non-empty absolute path and `resolve(candidatePath) === record.originalPath`. Failure is `record-original-path-mismatch`. Require a defined non-empty `record.archivePath`. Its absence already fails Rule 6 as `archive-missing`, so that is the single rejection reason for the missing archive-path condition. Successful Rule 6 supplies the non-empty archive path recorded in the returned candidate.

On success return the candidate containing the verified raw snapshot and checked metadata. This is shape-and-archive binding. Quarantine preserves the original bytes because a `session_info` record itself contains no session ID.

## 6. Filesystem state transitions

### 6.1 Shared exclusive publication

Use this primitive for archive copies, restored destinations and quarantine copies on every filesystem.

1. Create the containing directory as required by its caller. Restore/archive parents use `mkdir(parent, { recursive: true })`. Quarantine's attempt directory has already been exclusively created with non-recursive `mkdir`.
2. Choose exactly `<destinationPath>.pi-webui-<randomUUID()>.tmp` in the destination's containing directory.
3. Open that temp with `open(tempPath, "wx")`. Node's default file creation mode applies with the process umask. `wx` supplies `O_CREAT | O_EXCL | O_WRONLY`. Track ownership only after this open succeeds.
4. Write the snapshot's buffer through that handle with `handle.writeFile(snapshot.bytes)`. Call `handle.sync()`, then close it.
5. Reopen/read the temp with the descriptor-bound snapshot helper. Verify its byte length and SHA-256 against the source snapshot before linking. A discrepancy throws `SessionFileIntegrityError(tempPath, "publication-bytes-mismatch")`.
6. Call `link(tempPath, destinationPath)`. Both names are on the destination filesystem. `link` fails with `EEXIST` for any occupied destination, including a symlink. It never replaces an existing directory entry.
7. Call the operation's mutation hook immediately after a successful link when restoring. Remove the owned temp with `unlink(tempPath)` in cleanup. Its failure is surfaced with the established published state and the preserved source.
8. Read and verify the final destination's length and SHA-256, and require the final file's device/inode to match the published temp's identity. On mismatch preserve every final/source pathname and throw the integrity diagnostic. Only the owned temp is eligible for cleanup.
9. Open the destination read-only with the same non-following flags, call `sync()` and close it. Call `syncSessionDirectory(dirname(destinationPath))`.
10. Return the final destination snapshot. On any earlier failure, close handles and attempt to remove only the temp successfully created by this invocation. A failed `wx` acquisition grants no unlink ownership. Source files and final destination pathnames survive failed publication.

The primitive copies bytes into a destination-local temp, so a cross-device source never needs a hard link or rename across filesystems. The final hard link is always local to the destination directory.

### 6.2 Archive store commit

1. Enter the existing store `exclusive` queue and read the index once.
2. Preserve the existing record lookup, filename selection, record fields and `archivedAt` reuse.
3. For unequal source/archive paths, obtain a verified source snapshot. If the archive path is absent, publish that snapshot with section 6.1. If it already exists, read it as a regular, descriptor-bound file and require equal byte length and SHA-256 before reusing it. A differing file produces the archive-file conflict in section 7 and leaves both paths intact.
4. If a prior committed record and verified archive copy exist while the original source is already absent, reuse that record/copy without recreating the active source. A missing source without a committed record remains a pre-commit filesystem failure. Equal source/archive paths retain their legacy no-file-operation behavior.
5. Retain the prepared source/archive snapshots for later removal checks. Finish preparing all items before the index write. A preparation failure preserves every source, including those whose archive copy was already published.
6. Write the index with section 6.3. Only after its file and directory sync succeed may active source removal begin.
7. For each prepared source, verify the saved archive bytes still match the saved source length/hash. Reconfirm the source pathname's identity with `lstat` and call `removeVerifiedSessionFile` immediately. Synchronize the active file's containing directory after removal.
8. Wrap a failure after record publication in `SessionArchiveMutationError` with all committed record CWDs. Return records on complete success. Existing notification/unread and list-invalidation ownership remains in the service.
9. The service performs its bounded post-archive sweep while its marker is still acquired, then releases the marker in `finally`.

Archive copying also uses exclusive temp publication. Preserve a colliding archive path. Byte equality is used here to verify reuse of a retained archive copy against its still-present source. Restore's occupied-original-path rule always remains a conflict.

### 6.3 Durable archive index write

1. `mkdir(dirname(filePath), { recursive: true })`.
2. Retain the existing index temp-name template `.<basename>.<pid>.<Date.now()>.<randomUUID()>.tmp` in the index directory.
3. Open the temp with `"wx"`, write exactly `${JSON.stringify(data, null, 2)}\n` as UTF-8, call `sync()` and close.
4. `rename(tempPath, filePath)` atomically replaces this store-owned index. This is the intentional replacement operation in the protocol.
5. `syncSessionDirectory(dirname(filePath))` completes the index commit's durability boundary.
6. On failure, clean only an exclusively created temp if it still exists. The caller preserves source copies. The post-rename synchronization ambiguity is explicitly recorded under Resolved decisions.

Preserve the existing archive JSON shape and parser. The publication protocol applies to all callers of this private `write`, including delete and legacy record-only restore.

### 6.4 Restore

1. The service resolves the archived record, acquires its marker, and closes/retires any active runtime. The store enters `exclusive`, reads the index and selects the exact full ID. A store call for a missing record resolves successfully as today. A service call for a missing archive still throws the existing `Session not found`.
2. If `archivePath` is undefined, `originalPath` is undefined, or the two strings are equal, remove the record through the durable index write and return. Perform no transcript/quarantine operation. Index IO is the only IO for these legacy branches.
3. Use `lstat(originalPath)` for occupancy. If occupied, run the exact orphan predicate once. Rejection preserves the candidate and archive and throws the existing conflict unchanged, with a separate diagnostic carrying the reason. An ordinary quarantine IO failure also returns that same conflict with `reason: "quarantine-io-failed"` and its separate error diagnostic. An integrity error retains its distinct message/class.
4. A matched orphan goes through section 6.5. After success return to occupancy checking. If another file appears, preserve it and report the existing conflict. This loop has at most one quarantine attempt. A second occupant receives a conflict.
5. Read the archived source through the descriptor-bound snapshot helper. An absent/unreadable source is a restore filesystem error. Restore with an absent original path supports the existing opaque archive bytes. The header checks are required for orphan recognition.
6. Publish the archive snapshot at `originalPath` with section 6.1. Translate `EEXIST` from exclusive temp creation or destination linking into the existing conflict, preserving the archive record and every existing file. Verify the temp before linking and the final destination afterward. Complete destination file and directory sync before changing the index.
7. Durably write an index excluding this record. A failure before index replacement leaves the durable destination, archive source and record. Throw `SessionArchiveRestoreRecordError`, wrapped in `SessionArchiveMutationError` for the record's CWD. The message names the destination and index. The retry sees an occupied original path and returns the ordinary conflict even if its bytes equal the archive.
8. After record removal commits, recheck the archive source's saved identity, then unlink it with `removeVerifiedSessionFile`. Synchronize its containing directory. Any failure here leaves restore successful and reports `restore-unreferenced-archive`. Preserve any replacement archive pathname. A later restore for this removed record performs no re-link or removal.
9. The service completes its existing invalidation/unread handling and releases its marker on every exit.

A successful destination publication followed by an index failure leaves a deliberate, visible conflict for the operator. Automatic retry does not infer ownership from bytes or remove the published destination.

### 6.5 Quarantine

1. Work from `ArchiveOrphanCandidate.file.bytes` and its inspected identity. Create the configured `orphans` parent with `mkdir(orphanDirectory, { recursive: true })` and always `syncSessionDirectory(dirname(orphanDirectory))` **before any candidate removal**, not only on the call that created the root. A failed attempt can leave the root in place with an unsynchronised directory entry, so a retry or the next record must not assume a previous attempt established durability. A sync failure aborts with the candidate preserved.
2. Starting with suffix `1` for this attempt, form `join(orphanDirectory, `${safeArchiveOrphanId(sessionId)}-${sha256}-${suffix}`)`. Call `mkdir(attemptDirectory)` without `recursive`. Increment the suffix only on `EEXIST` and retry. This produces a new directory for each successful quarantine, including identical bytes from the same session. Synchronize `orphanDirectory` after exclusive directory creation and before candidate removal, covering the new attempt directory's entry.
3. The final quarantine filename is exactly `session-info.jsonl` inside that directory. Publish the previously inspected buffer with section 6.1. The exclusive temp is consequently `session-info.jsonl.pi-webui-<uuid>.tmp` in that same directory.
4. Read and verify the quarantine destination's length and SHA-256 against the inspected candidate. A mismatch becomes `ArchiveOrphanIntegrityError` with `quarantine-bytes-mismatch`. Preserve the copied file and the source pathname.
5. Immediately before removing the candidate, call `lstat(candidatePath, { bigint: true })` and require its inspected regular-file device/inode. If absent, non-regular or replaced, throw `ArchiveOrphanIntegrityError` with `candidate-identity-changed`. Preserve the copied quarantine file and every current candidate pathname. A replacement stays at the exact original location.
6. Unlink the identity-reconfirmed candidate. Call `syncSessionDirectory(dirname(candidatePath))` and `syncSessionDirectory(attemptDirectory)`. A failure of these final syncs occurs after candidate removal, with its verified copy retained. Report the failure and stop restore. A retry can proceed from the now-absent original path. The pre-removal sync of `orphanDirectory` has already preserved the attempt directory entry.
7. Return the quarantine path, original path, full session ID, byte length and SHA-256. Keep quarantine directories and final quarantine files on failed attempts for diagnosis. Cleanup is confined to the operation's owned temp.

Quarantine always uses this copying protocol. Source and quarantine device/inode equality is irrelevant. No rollback rename occurs. The only destructive candidate operation is the final identity-checked unlink after copied-byte verification.

### 6.6 Startup reclaim and backfill

1. Run the existing archive migration and its reporting.
2. A failed eligible migration retains its existing startup-stopping error and does not enter reclaim or runtime creation.
3. Await `steps.reclaimArchiveOrphans` or its production default.
4. For each archive record, use the same legacy short-circuit, predicate and quarantine implementation as restore. A successful reclaim preserves the archive record and archive file and removes the matching stub from the active sessions directory. An absent candidate is silent. A rejected candidate remains in place. Visit other records after an individual failure.
5. Report each recovered path and quarantine path. Report preserved conflicts and failures with their reason/path. A whole reclaim rejection warns and continues.
6. Construct the runtime, register routes, and listen in the current order.

The extension backfill reads the sessions directory independently. Removing the exact stub before any daemon-created runtime starts is the integration point that addresses its parse error. Gateway listing stays best-effort. An independently started Pi process can run backfill before this daemon's startup ordering. Restore still provides recovery when invoked later.

## 7. Failure and outcome contracts

### 7.1 Literal messages and typed failures

Placeholders in the following templates are interpolation slots. Preserve the rest byte-for-byte.

| Outcome or class | Exact message |
| --- | --- |
| Existing restore conflict from `restoreConflict` | `Cannot restore archived session because a session already exists at ${originalPath}` |
| Existing archived mutation rejection | `Archived sessions are read-only. Restore the session to continue.` |
| Marker admission rejection | `Session archive or restore is in progress. Try again when it finishes.` |
| Retired-object admission rejection | `Session runtime is retired. Open the session again to continue.` |
| Real SDK append surface mismatch | `Cannot guard SDK session writes because SessionManager._appendEntry is unavailable` |
| `SessionFileIntegrityError` with `source-identity-changed` | `Session file identity changed before removal at ${path}` |
| `SessionFileIntegrityError` with `publication-bytes-mismatch` | `Session file publication integrity check failed at ${path}` |
| Existing archive path with differing bytes | `Cannot archive session because a different file already exists at ${archivePath}` |
| `ArchiveOrphanIntegrityError` | `Archived session orphan integrity check failed at ${candidatePath}; preserved quarantine at ${quarantinePath} (${reason})` |
| `SessionArchiveRestoreRecordError` | `Restored session is durable at ${originalPath}, but the archive record could not be removed from ${archiveIndexPath}: ${causeText}` |
| `SessionArchiveMutationError` | Exact message of its cause, or `String(cause)` |

The two new integrity error classes and the restore-record error set `.name` to their class names. `SessionArchiveRestoreRecordError` passes the supplied cause to `super(message, { cause })` and computes `causeText` as `cause instanceof Error ? cause.message : String(cause)`. This retains existing filesystem error substrings such as `index rename failed`. Raw filesystem errors before publication remain the original thrown object, except an occupied restore destination maps to the existing conflict. A typed file-integrity error during quarantine is translated to the corresponding orphan-integrity reason while retaining the preserved paths.

Predicate rejection reasons are the exact union in section 3.3. They are diagnostic values and remain separate from the byte-identical conflict message. A metadata `suppressed` result is a normal outcome and creates no `session.error` event.

### 7.2 Existing strings retained byte-identically

The following existing messages remain exact at their current boundaries.

```text
Cannot restore archived session because a session already exists at ${originalPath}
Archived sessions are read-only. Restore the session to continue.
Stop current session activity before archiving
Stop current session activity before archiving ${sessionDisplayName(session)}
Stop current session activity before deleting archived session
Stop current session activity before replacing the session
Stop current session activity before reloading
Stop current session activity before you ${action}
Cannot ${action} while session tree navigation is active
Session not found
Archived session not found
Archive store does not support deletion
Archive operation did not produce a record
Invalid archive file
Invalid archived session record
Session is not persisted
Failed to abort session operations
Usage: /name <session name>
Session named: ${name}
Session created, but naming failed: ${message}
Cannot persist the session model policy: session persistence is unavailable
Cannot persist the session creation source: session persistence is unavailable
Cannot persist the session creation source without a session file
Cannot persist the session creation source for a mismatched session id
Cannot verify the complete initial session model policy
Cannot verify the session creation source
Complete session initialization failed and rollback was incomplete: ${initializationError.message}
Session initialization failed and cleanup was incomplete: ${initializationError.message}
Legacy session archive migration failed during ${result.phase}; session daemon startup stopped
```

Existing SDK exception messages and object identities escape the metadata helper unchanged. Existing command reload/fork/clone responses, policy validation/rollback errors, migration log messages, and route mappings retain their current text. The new write gate adds only its distinct lifecycle-admission errors to those paths.

### 7.3 Diagnostics

Use the following literal log messages.

| Boundary | Message | Required details |
| --- | --- | --- |
| Metadata helper and SDK wrapper suppression | `suppressed session metadata write` | `sessionId`, `reason`, `description` |
| SDK append suppression description | `SDK append ${entry.type}` | Same fields as above |
| Successful quarantine | `quarantined archived session metadata orphan` | `sessionId`, `originalPath`, `quarantinePath`, `byteLength`, `sha256` |
| Rejected or ordinary failed quarantine at restore | `preserved file blocking archived session restore` | `sessionId`, `originalPath`, `reason`, optional `err` |
| Reclaim failure | `could not reclaim archived session metadata orphan` | `sessionId`, available `originalPath` and `quarantinePath`, `err` |
| Successful restore with leftover source | `restored session left an unreferenced archive file` | `sessionId`, `originalPath`, `archivePath`, `err` |
| Whole startup reclaim rejection | `could not reclaim archived session metadata orphans; continuing session daemon startup` | `err`, `archiveIndexPath` |

Use `info` for a suppressed write and successful quarantine. Use `warn` where available for preserved restore conflicts, reclaim failures and leftover archive files. Startup has a required `warn` logger. The service's optional-warning fallback uses its existing `info` seam. Suppression emits one log at the boundary that declines the invocation. An early helper suppression never reaches the SDK wrapper and produces no duplicate SDK log.

### 7.4 Exhaustive filesystem outcomes

| Failure point | Preserved state and reported outcome |
| --- | --- |
| Predicate rejection | Candidate, archive and record remain, existing restore conflict plus separate rejection reason |
| Quarantine mkdir/open/write/sync/link failure before candidate removal | Candidate remains, any completed quarantine copy remains, owned temp cleanup attempted, existing conflict plus separate failure diagnostic |
| Quarantine final directory sync failure after candidate removal | Verified quarantine copy retained, source pathname absent after successful unlink, existing conflict plus separate `quarantine-io-failed` diagnostic, retry re-inspects the current path |
| Quarantine copied-byte verification or candidate identity mismatch | Distinct integrity error, copied bytes retained, current candidate pathname retained, restore stops |
| Occupied restore destination initially or at link | Existing conflict, record and archive retained, every occupied path retained |
| Restore temp write/verify/sync failure | Source and record retained, owned temp cleanup attempted, no partial destination published |
| Restore link failure other than `EEXIST` | Original filesystem error, source and record retained, owned temp cleanup attempted |
| Failure after destination link but before record write | Published destination retained along with archive and record, mutation error reports changed CWD, retry conflicts |
| Record write failure before index replacement | Durable destination plus archive and record retained, named restore-record error and mutation wrapper |
| Archive source removal/sync failure after record removal | Successful restore, leftover source or remaining directory durability issue reported as unreferenced archive warning |
| Pre-commit archive failure | Active source retained, no new durable archive record, marker released, fresh runtime may mutate |
| Post-commit archive removal failure | Archive record and copy retained, source may remain, mutation error, marker released, existing archived read-only behavior |
| Reclaim failure | Path-bearing outcome/diagnostic, processing continues, startup proceeds |

The index-directory sync failure after a successful index rename requires the explicit disposition described under Resolved decisions. Tests must exercise that boundary and report the observed state without asserting the contradictory pre-rename guarantee.

## 8. Test fixtures and harness contracts

All new cases use deferred promises and real temporary directories. No timing sleeps. Mock only the exact filesystem or SDK async boundary needed to control the schedule. Cleanup releases all deferred operations, disposes services, restores mocks and removes owned temporary roots in `finally`/`afterEach`.

### 8.1 Canonical archive/orphan fixture

Use a temporary root with these paths.

```text
<root>/workspace/
<root>/active/session-race.jsonl
<root>/state/archived-sessions.json
<root>/state/archived-sessions/session-race.jsonl
<root>/state/archived-sessions/orphans/
```

The archive index record uses these values, substituting absolute fixture paths for `cwd`, `originalPath` and `archivePath`.

```json
{
  "sessionId": "session-race",
  "cwd": "<root>/workspace",
  "archivedAt": "2026-11-21T12:00:02.000Z",
  "originalPath": "<root>/active/session-race.jsonl",
  "archivePath": "<root>/state/archived-sessions/session-race.jsonl",
  "created": "2026-11-21T12:00:00.000Z",
  "modified": "2026-11-21T12:00:01.000Z",
  "messageCount": 1,
  "firstMessage": "Please fix the login bug"
}
```

The canonical archive is UTF-8, each record followed by LF, in this order.

```jsonl
{"type":"session","version":3,"id":"session-race","timestamp":"2026-11-21T12:00:00.000Z","cwd":"<root>/workspace"}
{"type":"message","id":"user-entry","parentId":null,"timestamp":"2026-11-21T12:00:01.000Z","message":{"role":"user","content":"Please fix the login bug","timestamp":1795262401000}}
{"type":"custom","id":"later-entry","parentId":"user-entry","timestamp":"2026-11-21T12:00:01.500Z","customType":"test.marker","data":{}}
```

The canonical orphan is exactly one LF-terminated line.

```jsonl
{"type":"session_info","id":"orphan-entry","parentId":"later-entry","timestamp":"2026-11-21T12:00:03.000Z","name":"Generated session title"}
```

Use variants with `parentId: "user-entry"` for an earlier branch and `parentId: null` for a reset leaf. A separate fixture generates the line by calling real SDK `appendSessionInfo` on a flushed manager after unlinking its file. Its bytes prove compatibility with the installed SDK shape.

### 8.2 Safety fixture matrix

Every restore-preservation fixture asserts unchanged candidate bytes or link target/type, unchanged archive bytes, a retained index record, the exact conflict message, and a diagnostic reason. Section 9 names the tests that own each fixture, including explicit matrices within a named case.

Use valid headers with the same and different session IDs, unrelated JSON objects, arbitrary malformed bytes, empty bytes, two LF-terminated records, a valid-looking stub with an extra field, a missing parent, a byte-identical full archive copy, a symlink to another valid file, a broken symlink, a directory, a FIFO and a Unix socket. The non-regular source targets and their referenced files must survive. Use `mkfifo` and a local Unix `net.Server` only within disposable fixture paths. Platform-unavailable FIFO/socket controls may be skipped with an explicit reason while ordinary regular-file controls remain mandatory.

### 8.3 Interleaving and filesystem fault controls

Use a deferred title stream, related-name lookup, model catalog refresh, `checkAuth`, policy target validation, `bindExtensions`, runtime construction and SDK deferred settled action as independent barriers.

For a candidate replacement, pause after its verified snapshot and before the final candidate `lstat`, replace the original directory entry with another file, then continue. Assert the replacement stays at `originalPath`, both original inspected bytes and replacement bytes survive, and the integrity class/message identify both paths. The inspection snapshot's device/inode must differ from the replacement's.

For publication races, inject a competing file just before `link(temp, original)`. For temp faults, target the temp path or the temp handle's `writeFile`/`sync`. For index faults, target the index temp handle, the rename whose destination equals the index path, or that index directory's `sync`. For source removal faults, target exactly the source path, because successful publication now unlinks its own temp first.

The optional second-filesystem test searches available writable temporary roots and compares `stat.dev`. Run the same quarantine function with an archive/quarantine directory on a different device when found. Otherwise record an explicit skip. Mocking `EXDEV` alone does not prove the copy protocol.

### 8.4 Real SDK fixture

Use real `SessionManager`, `AgentSessionRuntime`, `createAgentSessionFromServices` and repository `fakeAgentSessionServices`. Use real persisted managers and a real first user message, leaving the file flushed before a retirement assertion. Seed only fixture credentials or defer `checkAuth`. Provider requests never reach the network.

The required append inventory is exactly the following eleven methods.

```text
appendMessage
appendThinkingLevelChange
appendModelChange
appendUsage
appendCompaction
appendCustomEntry
appendSessionInfo
appendCustomMessageEntry
appendContextEdit
appendLabelChange
branchWithSummary
```

For each method, seed a valid user-entry target and use a fresh manager per control. Supply valid arguments so SDK validation reaches `_appendEntry`. `appendUsage` receives complete zero-valued usage and cost fields. `appendContextEdit` targets that user entry with `{ content: "edited" }`. `appendLabelChange` targets that entry. `branchWithSummary` receives the user ID or `null` and a non-empty summary.

Every live control must change the actual file and contain the expected new entry. Every suppressed control must leave actual bytes byte-identical and preserve the manager's identity and `instanceof`. Also unlink the old file before a suppressed call and assert it remains absent. A counter spy alone is insufficient.

## 9. Exact named test inventory

Each quoted name below is the exact string passed to a top-level `it`/`test` within its file's existing or named `describe`. Use one test per listed name. A matrix inside a test may run several explicit variants. Retain all pre-existing tests in each touched file. The keep tables identify their literal names and assertions where this feature depends on them.

### 9.1 `src/server/sessions/sessionArchiveFiles.test.ts`

| Add exact name | Required assertion |
| --- | --- |
| `reads a regular session file through a matching non-following descriptor` | Flags, initial/final device-inode comparison, exact bytes/length/hash and closed handle |
| `rejects a symlink or non-regular file without following or blocking on it` | Symlink/directory/FIFO/socket map to unavailable and remain intact |
| `rejects a path replacement between lstat and open` | Replacement produces identity-changed and no publication/removal |
| `publishes through an exclusive sibling temp and a no-replace link` | `wx`, write, temp sync, pre-link verification, link, own-temp unlink, final verify, destination sync and directory sync ordering |
| `preserves an occupied publication destination including a broken symlink` | `EEXIST`, unchanged occupant and source, no unlink of destination |
| `removes only its own temp after a publication write failure` | Source intact, temp absent, final absent, original error identity |
| `preserves a temp collision that it did not create` | A failed `wx` performs no unlink of the pre-existing temp |
| `rejects corrupted temp bytes before linking the destination` | Length and hash faults independently fail before link, no final destination |
| `preserves a published destination when later verification or synchronization fails` | Final path and source retained, only owned temp cleaned |
| `removes a source only after rechecking its inspected device and inode` | Replaced/disappeared/non-regular source raises exact identity error and survives when present |
| `closes directory handles after successful and failed synchronization` | Close in both branches, original sync failure reaches caller |

### 9.2 `src/server/sessions/sessionArchiveOrphan.test.ts`

| Add exact name | Required assertion |
| --- | --- |
| `accepts the exact orphan line emitted by the installed SDK` | Real SDK-produced orphan matches and its bytes/hash are retained |
| `accepts the final archived record as the orphan parent` | Canonical `later-entry` matches |
| `accepts an earlier archived branch record as the orphan parent` | `user-entry` matches despite a later disk record |
| `accepts a null orphan parent after a leaf reset` | `null` matches |
| `accepts the archived header id as an any-record parent` | Header ID belongs to the approved any-record set |
| `accepts ISO timestamps with UTC and numeric offsets` | Valid fraction and offset variants pass, canonical SDK form passes |
| `rejects invalid UTF-8 without replacing its bytes` | `candidate-invalid-utf8`, source intact |
| `rejects carriage returns and a leading BOM` | Independent fixtures return their exact reasons |
| `rejects empty multiline and unterminated candidate files` | Empty/two-line/blank-line/double-final-LF/missing-LF return `candidate-line-shape` |
| `rejects non-JSON candidate content` | `candidate-invalid-json` |
| `rejects JSON arrays null and primitive candidates` | `candidate-not-object` |
| `rejects a candidate whose type is not session_info` | `candidate-wrong-type` |
| `rejects unknown candidate keys` | `candidate-unknown-key` |
| `rejects missing or empty candidate ids` | `candidate-invalid-id` |
| `rejects non-ISO impossible and non-string timestamps` | Exact timestamp reason, including February day overflow |
| `rejects missing empty whitespace-only and non-string names` | `candidate-invalid-name` |
| `rejects missing empty and non-string parent ids` | `candidate-invalid-parent-id` |
| `rejects a missing or unreadable archived file` | Missing versus unreadable reasons remain distinct |
| `rejects a headerless or malformed archived first record` | `archive-header-invalid` |
| `rejects an archived header for another session` | `archive-session-id-mismatch` |
| `rejects a parent absent from every archived record` | `archive-parent-id-mismatch` |
| `rejects a candidate outside the archived original path` | `record-original-path-mismatch` after valid earlier rules |
| `rejects candidate symlinks directories FIFOs and sockets before reading` | `candidate-not-regular`, no followed/blocking read |
| `reports descriptor and read failures with their exact rejection reasons` | lstat/open/fstat/read faults each map to their literal reason |
| `returns the first rejection in predicate order` | Multiple-defect fixture returns the earliest listed rule |
| `quarantines two identical candidates into different attempt directories` | Same bytes, distinct directories, both copies survive |
| `copies inspected bytes before checking and unlinking the candidate pathname` | Order proves source stays untouched until copy verification |
| `preserves a replacement candidate at its original path` | Exact integrity error, replacement remains, old bytes in quarantine, zero rename calls |
| `retains both paths after quarantine byte verification fails` | Exact integrity reason and source preserved |
| `preserves the source and retained attempt after quarantine IO fails` | Before-removal mkdir/write/link/sync faults retain the source, exact normal conflict conversion tested by store |
| `preserves quarantined bytes when final directory synchronization fails after source removal` | Successful candidate unlink, retained verified quarantine copy, original sync failure reported, retry inspects absent source |
| `quarantines across filesystems with the same copy protocol` | Different device control succeeds and verifies copied bytes, or explicit unavailable-device skip |

### 9.3 `src/server/sessions/sessionArchiveStore.test.ts`

Keep the following literal existing names and assertions.

| Keep exact name | Assertion |
| --- | --- |
| `uses PI_WEBUI_DATA_DIR when configured` | Default index path follows configured data directory |
| `preserves the ~/.pi-webui default when PI_WEBUI_DATA_DIR is unset` | Existing fallback path |
| `stores its default index and archived files under PI_WEBUI_DATA_DIR` | Existing archive storage layout |
| `moves archived session files out of the active session directory and restores them` | Existing opaque-byte round trip |
| `round trips creation source through the archive index and preserves its JSONL marker on restore` | Record and transcript provenance survive |
| `does not project an unknown creation source from the archive index` | Existing parser behavior |
| `permanently deletes archived session files and records` | Existing deletion semantics |
| `archives and permanently deletes sessions in batches` | Existing batch ID/result behavior |
| `prefers exact persisted session IDs over prefix matches and canonicalizes stored cwd` | Existing lookup and CWD behavior |

Add these exact names.

| Add exact name | Required assertion |
| --- | --- |
| `restores an archive when its original path is absent` | Exact archive bytes restored, record and archive source removed |
| `quarantines the historical metadata orphan before restoring its archive` | Orphan bytes preserved outside active tree, valid header restored, record removed |
| `refuses restore over a valid session for another id` | Different-ID file, archive and record intact, exact conflict |
| `refuses restore over a valid session for the archived id` | Same-ID file, archive and record intact, exact conflict |
| `refuses restore over unrelated valid JSONL` | Occupant intact, exact conflict |
| `refuses restore over a byte-identical archive copy` | Equality never authorizes recovery/removal |
| `refuses restore over malformed unknown empty and multiline content` | Each fixture intact, exact conflict and predicate diagnostic |
| `refuses restore over an unknown-key metadata stub` | Stub intact, exact conflict |
| `refuses restore over a metadata stub with an unbound parent` | Stub intact, exact conflict |
| `refuses restore over symlinks directories FIFOs and sockets` | Occupants and targets intact, exact conflict |
| `refuses restore over a broken symlink` | `lstat` detects occupant and link target text survives |
| `preserves a destination created after orphan quarantine` | Competing destination, archive and record survive `EEXIST`, quarantine bytes retained |
| `preserves all bytes when quarantine identity verification fails` | Distinct integrity class/message escapes, no destination publication |
| `reports the existing conflict when quarantine IO fails` | Conflict text byte-identical, diagnostic retains original error |
| `leaves no partial destination after temp write verification or sync fails` | Temp cleaned, archive/record intact, no linked partial file |
| `syncs restored bytes and their directory before removing the archive record` | Fault/ordering hooks prove both syncs precede index rename |
| `preserves a durable restored destination when record removal fails` | Destination and archive/record retained, exact named error and changed CWD |
| `returns the ordinary conflict when retrying a restore whose record write failed` | Retry makes no link/unlink despite equal bytes |
| `succeeds with an unreferenced archive warning when source removal fails` | Destination durable, record absent, source retained and diagnostic exact |
| `does not relink or delete an unreferenced source on a later restore` | Missing record is no-op after prior unlink warning |
| `preserves an archive source replaced before its final unlink` | Successful restore, replacement retained and warning |
| `restores a legacy record without archivePath by removing only its index entry` | Sentinel active bytes untouched, only index IO |
| `restores a legacy record without originalPath by removing only its index entry` | Sentinel archive bytes untouched, only index IO |
| `restores a legacy record with equal paths by removing only its index entry` | Shared file bytes/identity untouched, only index IO |
| `publishes archive copies exclusively and preserves a colliding file` | Different archive bytes never overwritten, active source retained |
| `reuses a verified archive copy after a pre-commit failure` | Retried archive commits preserved equal copy and removes verified active source |
| `reuses a committed archive whose active source is already absent` | Existing record/copy survives and no new active file appears |
| `syncs the archive index and directory before removing active files` | Index temp `wx`, sync, rename, directory sync precede active unlink |
| `preserves active files when index write sync or rename fails before publication` | Old record snapshot, archive copy may exist, sources intact |
| `preserves active files and archive copies when index directory sync fails` | No active unlink, observed index state and original sync error retained for Resolved decisions |
| `reports committed workspaces when active removal fails` | Record/copy retained, `SessionArchiveMutationError.changedCwds` exact |
| `reclaims only indexed matching orphans and reports every other candidate` | Match quarantined, unrelated/unknown/legacy paths preserved, exact outcome inventory |
| `continues orphan reclaim after an individual inspection or quarantine failure` | Later matching record still recovered, index and archives retained |
| `serializes restore and reclaim with other archive mutations` | Deferred filesystem boundary proves store queue order and release on rejection |

The three legacy record-shape tests are additions in this tree. Their assertion contract follows Revision 9's legacy behavior.

### 9.4 `src/server/sessions/piSessionService.archiveRestoreRace.test.ts`

The title fixture starts with a fresh session whose `messages` is empty. Materialize its header and initial metadata using the real gateway's `commitInitialEntries` before calling `service.prompt`, so the file is valid before title generation begins. Its injected host runtime delegates `setSessionName` to the real manager's `appendSessionInfo`, and its controllable prompt implementation appends the first user message through that manager and settles without an assistant response. The title stream remains deferred. This reaches `maybeGenerateSessionName` through its normal empty-message precondition and leaves a real user-only file eligible for archive. The real-SDK auth, settled-action and fork cases use actual SDK sessions and runtimes.

For each case that completes archive while a writer is pending, use the normal service entry point, a real archive store, a real session file and the normal gateway. After releasing deferred work, assert the original active path is absent, the archive record and archive bytes remain, no headerless active file exists, restore succeeds, the first restored record is `session`, and gateway listing finds the restored full ID. The backfill-shaped scan must accept the restored file. Cases that stop/dispose or reject archive assert the distinct retirement/admission outcome stated in their row.

| Add exact name | Required assertion beyond the common future-race checks |
| --- | --- |
| `restores a session archived before a deferred generated title completes` | Title stream resolves after completed archive, name append/event suppressed |
| `rejects a retired fork continuation after asynchronous related-name lookup` | `/fork` response pauses in names, archive finishes, no stale fork or rename |
| `rejects a retired clone continuation after asynchronous related-name lookup` | `/clone` pauses in names, archive finishes, no stale fork or rename |
| `rejects a deferred policy append after archive releases its marker` | Pause target validation before entry counter, retirement rejects resume |
| `rejects a deferred Exact model route after archive releases its marker` | Pause route model refresh, no setter reaches old runtime |
| `suppresses the SDK model append when deferred auth completes after archive` | Real SDK `setModel` awaits auth outside service counter, manager guard blocks append |
| `suppresses an SDK custom-message drain after teardown and marker release` | Real settled action is queued before archive, drained after `endArchive`, append guard still blocks |
| `suppresses a related-session rename whose replacement was retired` | Final command naming callback sees the retired replacement and emits no name event |
| `suppresses parent and child link writes after asynchronous subsession setup` | Hold setup/unread completion, archive affected object, helper blocks respective custom entries |
| `suppresses a parent notification after its asynchronous open was retired` | Parent lookup resumes after archive, no custom message delivered |
| `suppresses deferred tree work after its runtime is stopped` | Pending title/notification work cannot append after navigation completion |
| `suppresses late shell and compaction appends after runtime retirement` | Direct real SDK append paths during late completion leave removed file absent |
| `retires the registered session before closeActive awaits a pending open` | Old object append blocked while pending-open promise remains unresolved |
| `finishes retired runtime teardown when a pending open reveals busy archive work` | Busy error after abort/dispose, no archive copy, marker released, fresh runtime metadata write succeeds |
| `tracks an open before archive lookup and retires or refuses its late runtime` | Pause archive lookup before resolved open, archive admission sees pending reservation, no writable late runtime |
| `tracks a prefix lookup before session listing and refuses its late runtime` | Prefix pending reservation is included when closing resolved full ID |
| `keeps resolved single-flight opening across exact and prefix lookup reservations` | Exactly one manager/runtime constructed, failed reservations release for retry |
| `refuses status and runtime opens throughout restore publication` | Hold store restore, service status/open never opens `archivePath`, marker remains until completion |
| `refuses create binding while its id is being archived` | Pause runtime construction/binding, candidate retired/disposed, no active registration |
| `refuses archive while an entry mutation is active` | Deferred entry write keeps archive store uncalled and uses existing busy error |
| `refuses archive while a model-policy mutation is active` | Policy and entry counters prevent archive, then release normally |
| `archives successfully while holding its own tree-exclusive reservation` | Normal archive/restore succeeds, later busy recheck excludes its own exclusive count |
| `serializes detach-parent file rewriting before archive removal` | Deferred detach rewrite finishes inside existing order queue, archive reads resulting full file |
| `keeps the same session writable after in-place reload` | `/reload` retains object, subsequent `/name` and policy custom append persist |
| `retires the replaced object before an asynchronous rebind continues` | Old session append suppressed during rebind await, new object admitted |
| `retires both existing and pending sessions during service disposal` | Both sets blocked before teardown completes, no revived file |
| `guards initial and SDK-created replacement managers before their first append` | Actual reused runtime factory covers initial/fork/resume manager and pre-construction append |
| `guards a manager created by the real SDK fork path` | Use normal fork entry point, archive child, saved child's manager cannot recreate its path |
| `reserves a tracked-child open before its header read is released` | Start archive first and assert it stays pending on the reservation; release the held header read while the marker is still set; assert refusal and no runtime; then await archive completion |
| `reserves a parent-notification open before its session-list read is released` | Same order with the session-list read as the held barrier: archive pending, release read under the marker, refusal, then archive completes |
| `reports the affected-record state for each index write operation` | Archive/restore/delete failures each report intended, previous, mixed or unknown with the operation-specific message, including an in-place update of an existing record and a mixed batch |
| `preserves the candidate when the orphan root cannot be synchronized` | Root-directory fsync fault leaves the candidate at its original path and publishes no quarantine directory |
| `follows the replacement owner when the SDK reuses one manager for an in-memory fork` | Assert both runtime objects share one manager instance; after the replacement owns it, a manager-level append is admitted (matching OQ-5's stated limitation), while the retired earlier object's service-level metadata helper is still suppressed |
| `permits policy and creation-source appends before initial runtime binding` | Plus-root initialization writes both custom entries and durable commit before visibility |
| `rethrows genuine metadata persistence failures unchanged` | Same Error object escapes helper and triggers existing initialization/transition rollback |
| `quarantines a historical stub during the bounded post-archive sweep` | Exactly one targeted inspection, matching old-build stub moved aside |
| `preserves and reports a non-matching post-archive file` | Exactly one inspection, bytes retained, committed record read-only |
| `releases one archive marker reference without releasing another owner` | Two references, first release still blocks, final release admits fresh work |
| `releases restore markers after success and failure` | Fresh opens possible after successful restore, archived mutation rejected after failed restore, no residual marker |
| `releases deletion markers while keeping retired managers fenced` | Single/bulk delete success/failure release counts, retained old managers remain suppressed |

Add these exact marker-release tests individually. The four pre-commit controls inject a failure before the store's index publication and then prove a successful metadata mutation through a fresh runtime after release. The four post-commit controls fail active-source unlink and prove the archived read-only error. Bulk controls also assert each affected session's outcome and no marker leakage for unaffected IDs.

```text
releases the marker after a pre-commit single archive failure
releases the marker after a pre-commit bulk archive failure
releases the marker after a pre-commit tree archive failure
releases the marker after a pre-commit cleanup failure
keeps a session read-only after a post-commit single archive failure
keeps sessions read-only after a post-commit bulk archive failure
keeps sessions read-only after a post-commit tree archive failure
keeps sessions read-only after a post-commit cleanup failure
releases force-cleanup markers after failure while retaining archived read-only state
releases every marker when runtime teardown or unread cleanup fails
```

For force-cleanup, use an already committed record and fail deletion before its removal from the index. Its failure is an archived-state control. A counter decrement assertion alone does not satisfy any marker-release test.

### 9.5 `src/server/sessions/sessionManagerWriteGuard.test.ts`

| Add exact name | Required assertion |
| --- | --- |
| `guards every installed SDK append method after retirement` | All eleven methods change live control bytes and preserve retired control bytes and absent paths |
| `guards every installed SDK append method during archive admission` | All eleven methods suppressed during marker, live unretired manager appends after release |
| `preserves SDK instance identity and forwards non-appending methods` | Same object/prototype/instanceof, real `getEntries`, `getBranch`, `getSessionId`, `getSessionFile`, `getHeader`, `branch`, `resetLeaf` behavior |
| `installs one wrapper when a manager is decorated repeatedly` | One underlying append per live invocation, latest predicate consulted, one suppression diagnostic |
| `propagates a genuine SDK append exception unchanged` | Original thrown error identity and SDK's entry/leaf rollback |
| `fails explicitly when the real SDK append choke point is unavailable` | Exact compatibility message |
| `retains public append return shapes when an append is suppressed` | String return types and `appendUsage` object remain SDK-shaped, file unchanged |

The contract uses the real package import. Enumerate `append*` public prototype methods and `branchWithSummary` and compare the discovered inventory to section 8.4. A newly added public append path or an old path bypassing `_appendEntry` fails this contract.

### 9.6 `src/server/sessions/sessionCommandService.test.ts`

Keep all existing names. The following existing cases carry the relevant assertions.

| Keep exact name | Assertion |
| --- | --- |
| `renames sessions, publishes the name update, and returns updated client session metadata` | Default independent command-service path retains direct name behavior |
| `names forked sessions from the source title with the next available counter` | Existing fork suffix and event behavior |
| `names cloned sessions as copies of the source title` | Existing copy suffix and event behavior |
| `does not start a clone if tree navigation takes the gate during async name lookup` | Existing async recheck |
| `clones the leaf that is current after asynchronous name lookup` | Current-leaf contract |
| `blocks commands and pending command responses while a tree navigation owns the session gate` | Existing tree-error response |
| `reloads runtime resources through the injected lifecycle callback` | Existing reload callback and response |
| `rejects unknown commands and forwards runtime commands as prompts` | Existing runtime command expansion and bare done response |
| `formats session stats` | Existing stats message |
| `starts compaction, updates lifecycle hooks, and publishes completion` | Compaction start/end hooks and completion output |
| `reports an explicitly cancelled manual compaction without a session error` | Explicit cancellation output and later genuine error handling |
| `ignores cancellation after the compaction has already settled` | Late cancellation adds no event |
| `rejects runtime reload while the session has active work` | Busy reload response and absent callback |
| `returns an injected full tree snapshot for /tree without creating a select request` | Existing tree response |
| `rejects /tree for active, empty, and unavailable runtimes` | Existing three unsupported responses |
| `creates fork selection requests from newest message to oldest and responds with selected entry` | Ordering, fork arguments, prompt draft and request expiry |
| `rejects fork and clone while the session has active work` | Existing busy responses and no fork |
| `rejects fork responses if the session becomes active after choosing fork` | Existing late busy recheck |

Add these exact names.

| Add exact name | Required assertion |
| --- | --- |
| `routes direct and related names through the injected metadata writer` | Callback receives actual session, name and exact description, direct setter invoked only by callback |
| `returns bare done and publishes no name when direct naming is suppressed` | No name event or false named-session response |
| `publishes no related name when the metadata writer suppresses it` | No naming success/failure event on suppression |
| `propagates a direct naming persistence failure unchanged` | `/name` rejects with the same Error object |
| `preserves related naming failure output for a genuine persistence exception` | Exact existing `Session created, but naming failed: ...` output |

### 9.7 Retained service regressions

These existing tests remain in their existing files. Their bodies and literal names remain unchanged.

| File | Keep exact name | Assertion |
| --- | --- | --- |
| `piSessionService.promptQueue.test.ts` | `does not apply a late generated title to an archived session` | Existing title regression and no setter call |
| `piSessionService.promptQueue.test.ts` | `applies a late generated title while the session is still active` | Legitimate late active title succeeds |
| `piSessionService.promptQueue.test.ts` | `defers a generated title until tree navigation settles` | Exactly one deferred title application |
| `piSessionService.promptQueue.test.ts` | `contains and logs failures from asynchronous title bookkeeping` | Real persistence failure remains logged |
| `piSessionService.lifecycle.test.ts` | `shares one runtime when concurrent cold lookups resolve to the same session` | Exact/prefix resolved single-flight |
| `piSessionService.lifecycle.test.ts` | `clears a failed pending open so the session can be retried` | Failed-open reservation cleanup |
| `piSessionService.lifecycle.test.ts` | `waits for an in-flight open before disposing the service` | Existing pending-open disposal |
| `piSessionService.lifecycle.test.ts` | `runs /reload by refreshing the active runtime resources in place` | Same-object reload |
| `piSessionService.lifecycle.test.ts` | `reloads a session by closing the active runtime and re-opening it from disk` | Fresh object after route-level reload |
| `piSessionService.modelPolicy.test.ts` | `restores the prior model and thinking pair when policy persistence fails` | Policy rollback on real SDK failure |
| `piSessionService.modelPolicy.test.ts` | `cleans up an unseen plus root when full policy persistence fails` | Initialization cleanup |
| `piSessionService.modelPolicy.test.ts` | `keeps an unproven runtime block after the session is closed and reopened` | Block survives fresh runtime |
| `piSessionService.modelPolicy.test.ts` | `repairs a reopened blocked session through an explicit policy application` | Fresh-object policy repair remains possible |
| `piSessionService.tree.test.ts` | `blocks tree navigation throughout an asynchronous archive operation` | Existing tree-exclusive behavior |
| `piSessionService.tree.test.ts` | `does not republish stale navigation state after stopping and disposing its runtime` | Existing stale completion behavior |

Also retain all thirteen existing `piSessionService.archiveCleanup.test.ts` cases. They continue to prove archive notification clearing, subtree scope, archived read-only opening, single/bulk deletion, bulk failure isolation, cleanup recomputation, legacy movement and busy skipping.

### 9.8 `src/server/sessions/piSessionManagerGateway.test.ts`

Keep every existing test with these exact names and assertions.

| Keep exact name | Required assertion |
| --- | --- |
| `uses Pi default session storage when no Pi override is configured` | Existing default session directory |
| `uses Pi sessionDir settings and resolves relative paths against the session cwd` | Relative session path resolution |
| `lets project-local Pi sessionDir settings override global Pi settings for that cwd` | Existing settings precedence |
| `lets the Pi sessionDir environment override Pi settings` | Existing environment precedence |
| `uses PI WEBUI sessionDir environment overrides before settings` | Generic override precedence |
| `snapshots the daemon epoch's injected session-directory environment` | Later environment mutations leave resolver behavior stable |
| `durably commits initial custom entries and leaves the manager appendable` | Header/custom entries materialize and subsequent append persists |
| `removes a newly materialized file when manager reload fails during commit` | Existing initial-commit rollback |
| `keeps a copied plus origin bound to its parent after a real branched-session extraction` | Origin and parent identity preserved |
| `lists legacy id-only sessions from the default Pi session store` | Global discovery across CWDs |
| `includes an absolute env-configured session directory in global listing` | Configured/global discovery |
| `includes generic env session directories in global listing` | Both existing environment-key variants |
| `lists only sessions for the requested cwd when a custom Pi sessionDir is shared` | CWD filtering in shared directory |
| `lists sessions for cwds that differ from the server process cwd` | Caller CWD used for listing |
| `projects a valid persisted plus-session creation source` | Valid source metadata projected |
| `does not project a source when the newest persisted marker is malformed` | Malformed newest source omitted |
| `lists legacy sessions without rewriting their JSONL contents` | Exact legacy bytes preserved |
| `keeps a session listed when its JSONL contains a null entry` | Healthy session discovery survives null entry |
| `keeps healthy sessions listed when another listed file has an invalid header` | Invalid sibling file does not hide healthy session |
| `matches cwds that differ only by trailing separator or redundant segments` | Canonical CWD matching |
| `excludes sessions with an empty cwd instead of matching the process cwd` | Empty CWD excluded |
| `excludes sessions from other cwds` | Unrelated CWD excluded |
| `canonicalizes session header cwds written by external tools` | Header CWD canonicalization |

| Add exact name | Required assertion |
| --- | --- |
| `omits the exact headerless metadata stub on repeated listings without modifying it` | Two `gateway.list` calls omit stub, return healthy fixture, original stub bytes unchanged |
| `lists a historically recovered session after restore and after a second listing` | Real store restore/quarantine, both lists find restored ID, no headerless file |
| `preserves unrelated invalid files while listing healthy sessions` | Invalid file skipped and its bytes remain after repeated listing |

These tests distinguish best-effort listing from the startup reclamation that changes the active directory contents.

### 9.9 `src/server/sessiond/sessionDaemonStartup.test.ts`

Keep all five existing migration test names and their assertions.

| Keep exact name | Required assertion |
| --- | --- |
| `finishes an eligible migration before constructing PiSessionService, registering archive routes, or listening` | Migration's committed destination is visible at all three existing boundaries |
| `does not initialize archive consumers while a mutation-free eligibility check is pending` | Runtime, routes and listener remain uncalled until the deferred migration result |
| `warns and continues normal startup when eligibility inspection is inconclusive` | Existing inspection-failed warning, all startup boundaries called once |
| `logs an eligible migration failure and stops before archive consumers can mutate destination state` | Existing fatal message and rollback details, runtime/routes/listen uncalled |
| `warns but starts from the committed destination when legacy cleanup is incomplete` | Existing cleanup warning and startup from the destination |

Inject an empty reclaim callback in an existing test only if needed to isolate its archive fixture. That test-only adjustment is within this file's inventory and preserves its assertions.

Add these exact names.

| Add exact name | Required assertion |
| --- | --- |
| `runs archive orphan reclaim after migration and before runtime creation` | Exact boundary order migration, reclaim, create, routes, listen |
| `waits for orphan reclaim before creating any runtime` | Deferred reclaim keeps create/routes/listen uncalled |
| `uses the configured archive store for the default startup reclaim` | Omitted callback finds configured fixture index and quarantines matching stub |
| `warns and continues startup after archive orphan reclaim rejects` | Exact warning, path, original error, runtime/routes/listen run once |
| `reports individual reclaim failures and continues startup` | Failed record path retained in warning, next recovered outcome reported |
| `removes the historical orphan before a backfill-shaped directory scan` | Runtime callback enumerates active `*.jsonl`, requires first session header, zero parse failures in orphan-only case |
| `preserves unrelated invalid files and their backfill failure handling` | One unrelated bad file remains and scan reports exactly that file as invalid |
| `keeps a failed migration ahead of orphan reclaim and runtime creation` | Reclaim and runtime uncalled on existing fatal migration outcome |

The scan parses actual directory bytes. It neither stubs gateway results nor imports/modifies the external memory extension. Restore the recovered session and show the same scan and normal gateway accept it.

### 9.10 `src/server/sessions/piSessionService.sessionsChanged.test.ts`

Keep every existing name. Retain these exact names with boundary-specific fault injection.

| Keep exact name | Required assertion |
| --- | --- |
| `broadcasts all committed archive workspaces even when active-file cleanup fails` | Fail unlink only when path is the selected active source, committed records exist and all committed CWDs invalidate |
| `invalidates after restore moves a file but the index write fails` | Fail rename only when destination is the index, destination bytes present, archive source and record retained, one CWD invalidation |
| `does not broadcast if archive persistence never commits` | Fail index replacement before publication, old index snapshot and no invalidation |
| `broadcasts only workspaces whose files were deleted before a batch error` | Existing delete partial-mutation reporting |
| `retains invalidation when a fallback %s batch partially succeeds` | Both existing archive/delete parameter rows retain their current behavior |
| `broadcasts changed workspaces through %s` | Existing eight mutation-entry rows invalidate their affected CWDs |
| `preserves session.created and invalidates on start` | Existing start event order |
| `invalidates a session created through %s` | Existing forkFromHere, clone and fork rows |
| `does not broadcast for preview, empty/no-op batches, missing targets, stop, or dispose` | Existing no-mutation exclusions |
| `does not broadcast for a busy archive or cancelled fork` | Existing refused/cancelled behavior |
| `broadcasts only successful native batch results, deduplicated and canonicalized by cwd` | Existing native-batch result filtering |
| `invalidates before later unread cleanup fails` | Invalidation survives later unrelated cleanup failure |

The existing historical test name containing “moves” remains for continuity. Its assertions follow the specified copy-publication restore protocol. A blanket first-unlink fault would hit a new temp cleanup and would fail to exercise active-file cleanup.

## 10. Exact Changeset

Create `.changeset/fix-session-archive-restore-race.md` during implementation with exactly these bytes and one final LF.

```md
---
"@hyperdreamer/pi-webui": patch
---

Fix restoring sessions archived before their first assistant response when a delayed title or metadata update finishes afterward. Move leftover headerless metadata files into quarantine so they stop blocking restore or appearing as invalid sessions during startup backfill.
```

## 11. Verification and acceptance

Run focused files first, recording each exact command, exit status, test counts and any explicit environment skips in the implementation handoff. Run the full serial suite by itself. The specification drafting pass records document checks separately from later implementation verification.

```bash
npm test -- --run src/server/sessions/sessionArchiveFiles.test.ts
npm test -- --run src/server/sessions/sessionArchiveOrphan.test.ts
npm test -- --run src/server/sessions/sessionArchiveStore.test.ts
npm test -- --run src/server/sessions/sessionManagerWriteGuard.test.ts
npm test -- --run src/server/sessions/piSessionService.archiveRestoreRace.test.ts
npm test -- --run src/server/sessions/sessionCommandService.test.ts
npm test -- --run src/server/sessions/piSessionManagerGateway.test.ts
npm test -- --run src/server/sessiond/sessionDaemonStartup.test.ts
npm test -- --run src/server/sessions/piSessionService.sessionsChanged.test.ts
npm test -- --run src/server/sessions/piSessionService.promptQueue.test.ts src/server/sessions/piSessionService.lifecycle.test.ts src/server/sessions/piSessionService.archiveCleanup.test.ts src/server/sessions/piSessionService.modelPolicy.test.ts src/server/sessions/piSessionService.tree.test.ts src/server/sessions/piSessionService.forkCommit.test.ts src/server/sessions/sessionCleanup.test.ts
npm run typecheck
npm run lint
npm run knip
npm run test:serial
git diff --check
```

Acceptance requires all mandatory named tests to execute and pass, all four requirement groups to have direct observations, successful type/lint/unused checks, a successful full serial suite and a frontier implementation audit with zero defects. Preserve the installed SDK version and lockfile version in that evidence. A discovered inventory mismatch is a contract failure requiring review.

Use narrow mechanism-negative controls during implementation review. Removing the metadata helper's retirement check must fail a stale helper test. Removing the SDK wrapper must fail the late SDK drain and public-append contract. Removing full-ID markers must fail the restore-open and create-binding tests. Replacing exclusive link publication with a replacing rename must fail the competing-destination safety test. Weakening the orphan predicate must fail its corresponding reason/safety fixture. Mutation copies belong in disposable reviewer storage and are outside the implementation file inventory.

After implementation delivery, the long-lived session daemon requires a manual restart to load these server/runtime changes.

```bash
systemctl --user restart pi-webui-sessiond.service
```

## 12. What is NOT changed

- Archive index schema, archived record fields, archive layout, legacy migration eligibility and migration behavior.
- Stored session JSONL format, Pi SDK source, SDK package versions and dependency ranges.
- Best-effort gateway/SDK session listing, session directory resolution and configured CWD rules.
- External `pi-hermes-memory` parsing, backfill storage and unrelated malformed-file handling.
- Existing generated-title active-identity guard, its explanatory comment and its regression test.
- Same-object SDK resource reload semantics and successful post-reload metadata writes.
- Session ordering queues, reorder/pin metadata schema, cleanup thresholds and cleanup plan summaries.
- Public session/archive/restore HTTP request and response shapes and current route error mapping.
- Browser/UI implementation, session daemon wire protocol, notification and unread formats.
- Provider request cancellation or title-generation cancellation behavior.
- Automatic deletion, pruning, relinking or operator-driven cleanup of quarantine and unreferenced archive files.
- Recovery of headerless files containing messages, multiple metadata records, unknown fields or content outside the predicate.
- Coordination between independent Pi processes sharing one sessions directory.
- Generated `CHANGELOG.md`, package publication, release tags, Git history and service execution during this drafting task.

## Resolved decisions

The five questions raised during drafting are decided here by the run owner. They are
binding on the implementation and supersede any text above that contradicts them.

### OQ-1. SDK version baseline

`@earendil-works/pi-coding-agent` 1.5.0 is installed while `package-lock.json` pins 1.5.2.
Decision: the append-surface contract test **discovers** the surface from the manager
instance at runtime by walking the prototype chain and collecting every function-valued
property whose name starts with `append`, plus `branchWithSummary`. It does not use own-property
enumeration alone, because the installed SDK defines these methods on
`SessionManager.prototype`. It records the observed SDK version in its evidence. The guarantee therefore must hold on both versions, and the acceptance report
states the version that produced the evidence. No dependency files change in this work.

### OQ-2. SDK persistence background

Corrected: an append recreates the removed **file** inside the still-existing session
directory; it does not recreate the directory. The reported failure is unchanged, and the
required regression archives a real user-only session file before its first assistant
response.

### OQ-3. Post-rename index synchronization failure

`write()` resolves only when the index `rename` **and** the following directory `fsync`
succeeded. If the directory `fsync` fails after the `rename`, the store re-reads the index,
compares each affected record with the value this write intended, and reports one of
`intended`, `previous`, `mixed`, or `unknown` together with the error. Pre-commit and
post-commit classification is derived from that comparison, never from where the exception
was thrown and never from a hardcoded present/absent meaning. No rollback write is attempted,
no success is inferred, and the active/restored file and archive copy are preserved in every
case. A targeted fault test covers this exact boundary.

### OQ-4. Legacy-shape controls

"Keep their behaviour" means preserve the current handling of records with an absent
`archivePath`, an absent `originalPath`, or equal paths. This checkout has no dedicated
restore tests for those shapes, so the three cases in section 9.3 are **added** as new
controls, not retained ones.

### OQ-5. Shared manager on in-memory SDK replacement

The append guard is bound to the manager instance pi-webui hands the SDK. On the SDK's
in-memory replacement branch one manager is shared by two runtime objects, so there the guard
follows the current owner and the permanent per-object retirement guarantee does not
distinguish the earlier object. This is a stated, tested limitation: persisted archive and
restore use a distinct manager per session (the reported failure mode), and the in-memory
branch is covered by a test asserting the guard follows the replacement owner. The
documentation must not claim universal old-object append suppression on that branch.
