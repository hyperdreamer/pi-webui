import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { piWebUiDataDir } from "../../config.js";
import { parseActiveAgentProfileDescriptor } from "../../shared/activeAgentProfile.js";
import type {
  ActiveAgentProfileDescriptor,
  SkillCatalogCommitEvidence,
  SkillCatalogInvalidationRequest,
  SkillCatalogInvalidationResponse,
  SkillCatalogMutationIdentity,
  SkillCatalogMutationOperation,
  SkillCatalogPackageIdentity,
} from "../../shared/apiTypes.js";
import { canonicalJson, type CheckedSettingsAdapterContract, type CheckedSettingsObservation } from "./checkedSettingsAdapter.js";

const OUTBOX_SCHEMA_VERSION = 1;
const OUTBOX_FILENAME = "skill-catalog-invalidation-outbox.json";
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_RETRY_MS = 25;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
const MUTATION_OPERATIONS: ReadonlySet<string> = new Set([
  "skill-install",
  "skill-update",
  "skill-toggle",
  "pi-package-install",
  "pi-package-remove",
  "pi-package-update",
  "pi-package-enable",
  "pi-package-disable",
]);

export interface SkillCatalogInvalidationFileHandle {
  writeFile(data: string, encoding: BufferEncoding): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface SkillCatalogInvalidationFileOperations {
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  open(path: string, flags: string, mode?: number): Promise<SkillCatalogInvalidationFileHandle>;
  readFile(path: string, encoding: BufferEncoding): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface SkillCatalogInvalidationLockDatabase {
  exec(sql: string): void;
  close(): void;
}

export interface SkillCatalogMutationExecution<T> {
  identity: SkillCatalogMutationIdentity;
  mutate: () => Promise<T>;
}

export type SkillCatalogInvalidationRecordState =
  | "NOT_STARTED"
  | "INVOKING"
  | "FLUSHED"
  | "UNKNOWN_COMMITTED"
  | "ABANDONED_BEFORE_MUTATION";

export interface SkillCatalogInvalidationRecordInspection {
  mutationId: string;
  state: SkillCatalogInvalidationRecordState;
  configurationScope: "global" | "project";
  cwd: string;
  invocationStartedAt?: string;
}

export interface SkillCatalogInvalidationDrainFilter {
  cwd?: string;
  configurationScope?: "global" | "project";
}

export interface SkillCatalogInvalidationOutboxOptions {
  filePath?: string;
  dataDir?: string;
  checkedSettingsAdapter: CheckedSettingsAdapterContract;
  acknowledge: (request: SkillCatalogInvalidationRequest) => Promise<SkillCatalogInvalidationResponse>;
  fileOperations?: Partial<SkillCatalogInvalidationFileOperations>;
  openLockDatabase?: (path: string) => SkillCatalogInvalidationLockDatabase;
  now?: () => Date;
  scheduleRetry?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearRetry?: (timer: ReturnType<typeof setTimeout>) => void;
  /** If supplied, recover and drain this profile as soon as construction completes. */
  startupProfile?: ActiveAgentProfileDescriptor;
}

interface PreparedState { kind: "PREPARED"; invocationState: "NOT_STARTED" | "INVOKING"; }
type StoredState = PreparedState | "FLUSHED" | "UNKNOWN_COMMITTED" | "ABANDONED_BEFORE_MUTATION";

interface StoredMutationRecord {
  identity: SkillCatalogMutationIdentity;
  state: StoredState;
  invocationStartedAt?: string;
  commitEvidence?: SkillCatalogCommitEvidence;
}

interface OutboxEnvelope {
  schemaVersion: typeof OUTBOX_SCHEMA_VERSION;
  records: StoredMutationRecord[];
}

type MutationExecutionOutcome<T> =
  | { kind: "manager-error"; error: unknown }
  | { kind: "unknown"; cause: unknown }
  | { kind: "value"; value: T };

interface MutationTransactionResult<T> {
  outcome: MutationExecutionOutcome<T>;
  retryPending: boolean;
}

interface ScheduledWorker {
  timer: ReturnType<typeof setTimeout>;
}

export class SkillCatalogInvalidationOutboxPersistenceError extends Error {
  readonly code = "SKILLS_CATALOG_OUTBOX_PERSIST_FAILED";
  readonly retryable = true;
  readonly statusCode = 503;

  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SkillCatalogInvalidationOutboxPersistenceError";
  }
}

class SkillCatalogMutationIdentityConflictError extends Error {
  readonly code = "SKILLS_CATALOG_MUTATION_ID_CONFLICT";
  readonly retryable = false;
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = "SkillCatalogMutationIdentityConflictError";
  }
}

export class SkillCatalogMutationUnknownError extends Error {
  readonly code = "PI_PACKAGE_MUTATION_UNKNOWN";
  readonly retryable = true;
  readonly statusCode = 503;

  constructor(readonly mutationId: string, cause?: unknown) {
    super(`The outcome of package mutation ${mutationId} is unknown; catalog invalidation will be retried.`,
      cause === undefined ? undefined : { cause });
    this.name = "SkillCatalogMutationUnknownError";
  }
}

export class SkillCatalogReadBlockedError extends Error {
  readonly code: "SKILLS_CATALOG_MUTATION_PENDING" | "PI_PACKAGE_MUTATION_UNKNOWN";
  readonly retryable = true;
  readonly statusCode = 503;

  constructor(readonly mutationId: string | undefined, unknownOutcome: boolean, message?: string) {
    super(message ?? (unknownOutcome
      ? `The outcome of package mutation ${mutationId ?? "the selected mutation"} is unknown; catalog reads will be retried.`
      : `Skill catalog mutation ${mutationId ?? "the selected mutation"} is pending acknowledgement; catalog reads will be retried.`));
    this.code = unknownOutcome ? "PI_PACKAGE_MUTATION_UNKNOWN" : "SKILLS_CATALOG_MUTATION_PENDING";
    this.name = "SkillCatalogReadBlockedError";
  }
}

export interface SkillCatalogInvalidationOutboxContract {
  executeMutation<T>(input: SkillCatalogMutationExecution<T>): Promise<T>;
  drain(profile: ActiveAgentProfileDescriptor, filter?: SkillCatalogInvalidationDrainFilter): Promise<void>;
  listMutations(profile: ActiveAgentProfileDescriptor): Promise<SkillCatalogInvalidationRecordInspection[]>;
  withCatalogReadPublication(verify: () => Promise<void>): Promise<void>;
  hasUnresolvedMutations(): Promise<boolean>;
  dispose(): void;
}

export class SkillCatalogInvalidationOutbox implements SkillCatalogInvalidationOutboxContract, Disposable {
  private readonly filePath: string;
  private readonly lockPath: string;
  private readonly publicationLockPath: string;
  private readonly operations: SkillCatalogInvalidationFileOperations;
  private readonly openLockDatabase: (path: string) => SkillCatalogInvalidationLockDatabase;
  private readonly now: () => Date;
  private readonly scheduleTimer: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private operationTail: Promise<void> = Promise.resolve();
  private readonly workers = new Map<string, ScheduledWorker>();
  private readonly retryAttempts = new Map<string, number>();
  private cachedEnvelope: OutboxEnvelope = emptyEnvelope();
  private isHydrated = false;
  private disposed = false;
  private mutationExecutions = 0;

  constructor(private readonly options: SkillCatalogInvalidationOutboxOptions) {
    if (options.filePath !== undefined && options.dataDir !== undefined) {
      throw new Error("Provide either filePath or dataDir, not both");
    }
    const dataDir = resolve(options.dataDir ?? piWebUiDataDir());
    this.filePath = resolve(options.filePath ?? join(dataDir, OUTBOX_FILENAME));
    this.lockPath = `${this.filePath}.lock.sqlite`;
    this.publicationLockPath = `${this.filePath}.publication.lock.sqlite`;
    this.operations = { ...fileSystem, ...options.fileOperations };
    this.openLockDatabase = options.openLockDatabase ?? ((path) => new DatabaseSync(path));
    this.now = options.now ?? (() => new Date());
    this.scheduleTimer = options.scheduleRetry ?? ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref();
      return timer;
    });
    this.clearTimer = options.clearRetry ?? clearTimeout;

    if (options.startupProfile !== undefined) {
      const startupProfile = cloneProfile(options.startupProfile);
      queueMicrotask(() => { void this.drain(startupProfile).catch(() => undefined); });
    }
  }

  async executeMutation<T>(input: SkillCatalogMutationExecution<T>): Promise<T> {
    this.assertActive();
    const identity = validateIdentity(input.identity);
    this.mutationExecutions += 1;
    const invocationState = { fencePublished: false };
    let transaction: MutationTransactionResult<T>;
    try {
      transaction = await this.exclusive(async () => {
        let retryPending: boolean;
        let envelope = await this.readEnvelope();
        envelope = await this.recover(envelope);
        const existing = envelope.records.find((record) => record.identity.mutationId === identity.mutationId);
        if (existing !== undefined) {
          if (!sameIdentity(existing.identity, identity)) {
            throw new SkillCatalogMutationIdentityConflictError(
              `Skill catalog mutation ID ${identity.mutationId} is already associated with a different identity`,
            );
          }
          await this.deliverEligible(envelope, identity.profileIdentity);
          retryPending = this.hasPendingFromCache(identity.profileIdentity);
          return {
            outcome: { kind: "unknown", cause: new Error("A durable mutation record already exists; the package operation was not replayed") },
            retryPending,
          };
        }

        const prepared: StoredMutationRecord = {
          identity,
          state: { kind: "PREPARED", invocationState: "NOT_STARTED" },
        };
        envelope = { ...envelope, records: [...envelope.records, prepared] };
        await this.publish(envelope);

        const invocationStartedAt = this.timestamp();
        const invoking: StoredMutationRecord = {
          ...prepared,
          state: { kind: "PREPARED", invocationState: "INVOKING" },
          invocationStartedAt,
        };
        envelope = replaceRecord(envelope, invoking);
        // Final catalog validation shares this lock with the durable invocation
        // transition. Release it before starting the package-manager call.
        await this.withCrossProcessLock(async () => {
          await this.publish(envelope);
          invocationState.fencePublished = true;
        }, this.publicationLockPath);

        let value: T;
        try {
          value = await input.mutate();
        } catch (managerError) {
          try {
            const unknown: StoredMutationRecord = { ...invoking, state: "UNKNOWN_COMMITTED" };
            envelope = replaceRecord(envelope, unknown);
            await this.publish(envelope);
            envelope = await this.observeAndPublish(envelope, unknown);
            const confirmed = findRecord(envelope, identity.mutationId);
            const delivery = await this.deliverRecord(envelope, confirmed);
            retryPending = delivery !== "acknowledged";
            retryPending ||= this.hasPendingFromCache(identity.profileIdentity);
            return {
              outcome: delivery === "acknowledged"
                ? { kind: "manager-error", error: managerError }
                : { kind: "unknown", cause: managerError },
              retryPending,
            };
          } catch (error) {
            if (error instanceof SkillCatalogInvalidationOutboxPersistenceError) throw error;
            retryPending = true;
            return { outcome: { kind: "unknown", cause: managerError }, retryPending };
          }
        }

        let flushSucceeded = true;
        let mutationAcknowledged = false;
        try {
          await this.options.checkedSettingsAdapter.flushChecked();
        } catch {
          flushSucceeded = false;
        }

        if (flushSucceeded) {
          try {
            envelope = await this.observeAndPublish(envelope, { ...invoking, state: "FLUSHED" });
            const confirmed = findRecord(envelope, identity.mutationId);
            const delivery = await this.deliverRecord(envelope, confirmed);
            mutationAcknowledged = delivery === "acknowledged";
            retryPending = !mutationAcknowledged;
          } catch (error) {
            if (error instanceof SkillCatalogInvalidationOutboxPersistenceError) throw error;
            retryPending = true;
          }
        } else {
          let unknown: StoredMutationRecord = { ...invoking, state: "UNKNOWN_COMMITTED" };
          envelope = replaceRecord(envelope, unknown);
          await this.publish(envelope);
          try {
            envelope = await this.observeAndPublish(envelope, unknown);
            unknown = findRecord(envelope, identity.mutationId);
            const delivery = await this.deliverRecord(envelope, unknown);
            mutationAcknowledged = delivery === "acknowledged";
            retryPending = !mutationAcknowledged;
          } catch (error) {
            if (error instanceof SkillCatalogInvalidationOutboxPersistenceError) throw error;
            retryPending = true;
          }
        }
        retryPending ||= this.hasPendingFromCache(identity.profileIdentity);
        return {
          outcome: mutationAcknowledged
            ? { kind: "value", value }
            : { kind: "unknown", cause: new Error("The package mutation succeeded but catalog invalidation acknowledgement is pending") },
          retryPending,
        };
      });
    } catch (error) {
      if (error instanceof SkillCatalogInvalidationOutboxPersistenceError || this.hasPendingFromCache(identity.profileIdentity)) {
        this.scheduleWorker(identity.profileIdentity, 0);
      }
      if (invocationState.fencePublished && error instanceof SkillCatalogInvalidationOutboxPersistenceError) {
        throw new SkillCatalogMutationUnknownError(identity.mutationId, error);
      }
      throw error;
    } finally {
      this.mutationExecutions -= 1;
    }

    if (transaction.retryPending) this.scheduleWorker(identity.profileIdentity, 0);
    if (transaction.outcome.kind === "manager-error") throw transaction.outcome.error;
    if (transaction.outcome.kind === "unknown") {
      throw new SkillCatalogMutationUnknownError(identity.mutationId, transaction.outcome.cause);
    }
    return transaction.outcome.value;
  }

  async drain(profile: ActiveAgentProfileDescriptor, filter?: SkillCatalogInvalidationDrainFilter): Promise<void> {
    this.assertActive();
    const validProfile = requireProfile(profile);
    if (filter !== undefined && this.mutationExecutions > 0) {
      this.scheduleWorker(validProfile, 0);
      return;
    }
    let retryPending = false;
    try {
      retryPending = await this.exclusive(async () => {
        let envelope = await this.readEnvelope();
        envelope = await this.recover(envelope);
        const matching = envelope.records.filter((record) => sameProfile(record.identity.profileIdentity, validProfile)
          && matchesDrainFilter(record, filter));
        for (let record of matching) {
          if (isPrepared(record.state) || record.state === "ABANDONED_BEFORE_MUTATION") continue;
          try {
            if (record.state === "UNKNOWN_COMMITTED") {
              envelope = await this.observeAndPublish(envelope, record);
              record = findRecord(envelope, record.identity.mutationId);
            } else if (record.commitEvidence === undefined) {
              envelope = await this.observeAndPublish(envelope, record);
              record = findRecord(envelope, record.identity.mutationId);
            }
            const delivery = await this.deliverRecord(envelope, record);
            envelope = await this.readEnvelope();
            if (delivery !== "acknowledged" && envelope.records.some((item) => item.identity.mutationId === record.identity.mutationId)) {
              retryPending = true;
            }
          } catch {
            retryPending = true;
          }
        }
        this.updateCache(await this.readEnvelope());
        return retryPending || this.cachedEnvelope.records.some((record) =>
          this.isPendingFor(record, validProfile) && matchesDrainFilter(record, filter));
      });
    } catch (error) {
      this.scheduleWorker(validProfile, 0);
      throw error;
    }

    if (retryPending) this.scheduleWorker(validProfile, 0);
    else if (!this.hasPendingFromCache(validProfile)) this.cancelWorker(validProfile);
  }

  async listMutations(profile: ActiveAgentProfileDescriptor): Promise<SkillCatalogInvalidationRecordInspection[]> {
    this.assertActive();
    const validProfile = requireProfile(profile);
    // Atomic rename lets readers observe a complete published envelope without
    // waiting behind the package-manager call guarded by the SQLite lock.
    const envelope = await this.readEnvelope(false);
    return envelope.records
      .filter((record) => sameProfile(record.identity.profileIdentity, validProfile))
      .map((record) => ({
        mutationId: record.identity.mutationId,
        state: inspectionState(record.state),
        configurationScope: record.identity.configurationScope,
        cwd: record.identity.cwd,
        ...(record.invocationStartedAt === undefined ? {} : { invocationStartedAt: record.invocationStartedAt }),
      }));
  }

  async withCatalogReadPublication(verify: () => Promise<void>): Promise<void> {
    this.assertActive();
    await this.operations.mkdir(dirname(this.filePath), { recursive: true });
    await this.withCrossProcessLock(verify, this.publicationLockPath);
  }

  async hasUnresolvedMutations(): Promise<boolean> {
    this.assertActive();
    const envelope = await this.readEnvelope(false);
    return envelope.records.some((record) => record.state === "FLUSHED"
      || record.state === "UNKNOWN_COMMITTED"
      || isPrepared(record.state));
  }

  hasPending(profile: ActiveAgentProfileDescriptor): boolean {
    const validProfile = requireProfile(profile);
    if (!this.isHydrated) return true;
    return this.cachedEnvelope.records.some((record) => this.isPendingFor(record, validProfile));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const worker of this.workers.values()) this.clearTimer(worker.timer);
    this.workers.clear();
    this.retryAttempts.clear();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  private async observeAndPublish(envelope: OutboxEnvelope, record: StoredMutationRecord): Promise<OutboxEnvelope> {
    const observation = await this.options.checkedSettingsAdapter.observeChecked(
      record.identity.configurationScope,
      resolve(record.identity.cwd),
      record.identity.profileIdentity.dir,
    );
    const validObservation = validateObservation(observation, record.identity);
    const invocationStartedAt = record.invocationStartedAt;
    if (invocationStartedAt === undefined) throw new SkillCatalogInvalidationOutboxPersistenceError("Mutation record is missing invocationStartedAt");
    const previousRevision = record.commitEvidence?.evidenceRevision ?? 0;
    const evidenceRevision = previousRevision + 1;
    if (!Number.isSafeInteger(evidenceRevision)) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog evidence revision exceeded its durable integer range");
    }
    const updated: StoredMutationRecord = {
      ...record,
      commitEvidence: {
        kind: "profile-configuration",
        evidenceRevision,
        invocationStartedAt,
        observedAt: validObservation.observedAt,
        configurationDigest: validObservation.configurationDigest,
      },
    };
    const next = replaceRecord(envelope, updated);
    await this.publish(next);
    return next;
  }

  private async deliverEligible(envelope: OutboxEnvelope, profile: ActiveAgentProfileDescriptor): Promise<OutboxEnvelope> {
    for (const record of [...envelope.records]) {
      if (!sameProfile(record.identity.profileIdentity, profile) || isPrepared(record.state) || record.state === "ABANDONED_BEFORE_MUTATION") continue;
      try {
        if (record.state === "UNKNOWN_COMMITTED" || record.commitEvidence === undefined) {
          envelope = await this.observeAndPublish(envelope, record);
        }
        const latest = findRecord(envelope, record.identity.mutationId);
        await this.deliverRecord(envelope, latest);
        envelope = await this.readEnvelope();
      } catch {
        // The durable record remains an admission barrier and is retried by the worker.
      }
    }
    return envelope;
  }

  private async deliverRecord(envelope: OutboxEnvelope, record: StoredMutationRecord): Promise<"acknowledged" | "pending"> {
    if (record.state !== "FLUSHED" && record.state !== "UNKNOWN_COMMITTED") return "pending";
    let current = record;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (current.commitEvidence === undefined) return "pending";
      const request = toInvalidationRequest(current);
      let response: SkillCatalogInvalidationResponse;
      try {
        response = await this.options.acknowledge(request);
      } catch (error) {
        if (attempt === 0 && isRetryableStaleEvidence(error)) {
          const latestEnvelope = await this.readEnvelope();
          const latest = findOptionalRecord(latestEnvelope, current.identity.mutationId);
          if (latest === undefined) return "acknowledged";
          assertSameRecordIdentity(latest, current);
          if ((latest.commitEvidence?.evidenceRevision ?? 0) > request.commitEvidence.evidenceRevision) {
            current = latest;
          } else {
            envelope = await this.observeAndPublish(latestEnvelope, latest);
            current = findRecord(envelope, latest.identity.mutationId);
          }
          continue;
        }
        return "pending";
      }

      if (response.mutationId !== current.identity.mutationId) return "pending";
      if (response.acknowledged) {
        const latestEnvelope = await this.readEnvelope();
        const latest = findOptionalRecord(latestEnvelope, current.identity.mutationId);
        if (latest === undefined) return "acknowledged";
        assertSameRecordIdentity(latest, current);
        const next = {
          ...latestEnvelope,
          records: latestEnvelope.records.filter((item) => item.identity.mutationId !== current.identity.mutationId),
        };
        await this.publish(next);
        return "acknowledged";
      }

      if (attempt === 0) {
        const latestEnvelope = await this.readEnvelope();
        const latest = findOptionalRecord(latestEnvelope, current.identity.mutationId);
        if (latest === undefined) return "acknowledged";
        assertSameRecordIdentity(latest, current);
        envelope = await this.observeAndPublish(latestEnvelope, latest);
        current = findRecord(envelope, latest.identity.mutationId);
        continue;
      }
      return "pending";
    }
    return "pending";
  }

  private async recover(envelope: OutboxEnvelope): Promise<OutboxEnvelope> {
    let next = envelope;
    let changed = false;
    for (const record of envelope.records) {
      if (!isPrepared(record.state)) continue;
      const recovered: StoredMutationRecord = record.state.invocationState === "NOT_STARTED"
        ? { ...record, state: "ABANDONED_BEFORE_MUTATION" }
        : { ...record, state: "UNKNOWN_COMMITTED" };
      next = replaceRecord(next, recovered);
      changed = true;
    }
    if (changed) await this.publish(next);
    return next;
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationTail;
    let release!: () => void;
    this.operationTail = new Promise<void>((resolvePromise) => { release = resolvePromise; });
    await previous.catch(() => undefined);
    try {
      await this.operations.mkdir(dirname(this.filePath), { recursive: true });
      return await this.withCrossProcessLock(operation);
    } catch (error) {
      if (error instanceof SkillCatalogInvalidationOutboxPersistenceError || error instanceof SkillCatalogMutationIdentityConflictError) throw error;
      throw new SkillCatalogInvalidationOutboxPersistenceError("Could not coordinate skill catalog invalidation outbox access", error);
    } finally {
      release();
    }
  }

  private async withCrossProcessLock<T>(operation: () => Promise<T>, lockPath = this.lockPath): Promise<T> {
    const deadline = performance.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      const database = this.openLockDatabase(lockPath);
      let acquired = false;
      try {
        database.exec("PRAGMA busy_timeout = 0");
        database.exec("BEGIN IMMEDIATE");
        acquired = true;
        const value = await operation();
        database.exec("COMMIT");
        return value;
      } catch (error) {
        if (acquired) {
          try { database.exec("ROLLBACK"); } catch { /* preserve the operation error */ }
        }
        if (!acquired && isSqliteBusy(error)) {
          if (performance.now() >= deadline) {
            throw new SkillCatalogInvalidationOutboxPersistenceError("Timed out waiting for the skill catalog invalidation outbox lock", error);
          }
          await delay(Math.min(LOCK_RETRY_MS, Math.max(0, deadline - performance.now())));
          continue;
        }
        throw error;
      } finally {
        database.close();
      }
    }
  }

  private async readEnvelope(updateCache = true): Promise<OutboxEnvelope> {
    let serialized: string;
    try {
      serialized = await this.operations.readFile(this.filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) {
        const empty = emptyEnvelope();
        if (updateCache) this.updateCache(empty);
        return empty;
      }
      throw new SkillCatalogInvalidationOutboxPersistenceError("Could not read skill catalog invalidation outbox", error);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog invalidation outbox is not valid JSON", error);
    }
    const envelope = parseEnvelope(parsed);
    if (updateCache) this.updateCache(envelope);
    return envelope;
  }

  private async publish(envelope: OutboxEnvelope): Promise<void> {
    const directory = dirname(this.filePath);
    const tempPath = join(directory, `.${basename(this.filePath)}.${String(process.pid)}.${randomUUID()}.tmp`);
    let handle: SkillCatalogInvalidationFileHandle | undefined;
    try {
      await this.operations.mkdir(directory, { recursive: true });
      handle = await this.operations.open(tempPath, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(envelope)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await this.operations.rename(tempPath, this.filePath);
      await this.syncDirectory(directory);
      this.updateCache(envelope);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await this.operations.unlink(tempPath).catch(() => undefined);
      try {
        const serialized = await this.operations.readFile(this.filePath, "utf8");
        this.updateCache(parseEnvelope(JSON.parse(serialized)));
      } catch {
        // A pre-rename failure leaves the previous cached envelope authoritative.
      }
      if (error instanceof SkillCatalogInvalidationOutboxPersistenceError) throw error;
      throw new SkillCatalogInvalidationOutboxPersistenceError("Could not durably publish skill catalog invalidation outbox", error);
    }
  }

  private async syncDirectory(directory: string): Promise<void> {
    let handle: SkillCatalogInvalidationFileHandle | undefined;
    try {
      handle = await this.operations.open(directory, "r");
      await handle.sync();
    } catch (error) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("Could not sync skill catalog invalidation outbox directory", error);
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private updateCache(envelope: OutboxEnvelope): void {
    this.cachedEnvelope = envelope;
    this.isHydrated = true;
  }

  private isPendingFor(record: StoredMutationRecord, profile: ActiveAgentProfileDescriptor): boolean {
    return sameProfile(record.identity.profileIdentity, profile)
      && record.state !== "ABANDONED_BEFORE_MUTATION";
  }

  private hasPendingFromCache(profile: ActiveAgentProfileDescriptor): boolean {
    return this.cachedEnvelope.records.some((record) => this.isPendingFor(record, profile));
  }

  private scheduleWorker(profile: ActiveAgentProfileDescriptor, previousAttempt: number): void {
    const key = keyForProfile(profile);
    if (this.disposed || this.workers.has(key)) return;
    const attempt = Math.min(this.retryAttempts.get(key) ?? previousAttempt, RETRY_DELAYS_MS.length - 1);
    const delayMs = RETRY_DELAYS_MS[attempt] ?? 30_000;
    this.retryAttempts.set(key, Math.min(attempt + 1, RETRY_DELAYS_MS.length - 1));
    const timer = this.scheduleTimer(() => {
      this.workers.delete(key);
      if (this.disposed) return;
      void this.drain(profile).catch(() => {
        this.scheduleWorker(profile, Math.min(attempt + 1, RETRY_DELAYS_MS.length - 1));
      });
    }, delayMs);
    this.workers.set(key, { timer });
  }

  private cancelWorker(profile: ActiveAgentProfileDescriptor): void {
    const key = keyForProfile(profile);
    const worker = this.workers.get(key);
    if (worker !== undefined) {
      this.clearTimer(worker.timer);
      this.workers.delete(key);
    }
    this.retryAttempts.delete(key);
  }

  private timestamp(): string {
    const value = this.now().toISOString();
    if (!isTimestamp(value)) throw new SkillCatalogInvalidationOutboxPersistenceError("Outbox clock returned an invalid timestamp");
    return value;
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("Skill catalog invalidation outbox has been disposed");
  }
}

const fileSystem: SkillCatalogInvalidationFileOperations = {
  mkdir: async (path, options) => await mkdir(path, options),
  open: async (path, flags, mode) => await open(path, flags, mode),
  readFile: async (path, encoding) => await readFile(path, encoding),
  rename: async (from, to) => { await rename(from, to); },
  unlink: async (path) => { await unlink(path); },
};

function emptyEnvelope(): OutboxEnvelope {
  return { schemaVersion: OUTBOX_SCHEMA_VERSION, records: [] };
}

function validateIdentity(value: unknown): SkillCatalogMutationIdentity {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["mutationId", "profileIdentity", "packageIdentity", "operation", "cwd", "configurationScope"])
    || typeof value["mutationId"] !== "string"
    || value["mutationId"].trim() === "") {
    throw new Error("Skill catalog mutation identity requires a non-empty mutationId");
  }
  const profile = parseActiveAgentProfileDescriptor(value["profileIdentity"]);
  if (profile === undefined) throw new Error("Skill catalog mutation identity has an invalid active agent profile");
  const packageIdentity = parsePackageIdentity(value["packageIdentity"]);
  const operation = value["operation"];
  if (!isMutationOperation(operation)) throw new Error("Skill catalog mutation identity has an invalid operation");
  const cwd = value["cwd"];
  if (typeof cwd !== "string" || cwd === "" || resolve(cwd) !== cwd) {
    throw new Error("Skill catalog mutation identity requires a canonical absolute cwd");
  }
  const configurationScope = value["configurationScope"];
  if (configurationScope !== "global" && configurationScope !== "project") {
    throw new Error("Skill catalog mutation identity has an invalid configuration scope");
  }
  return {
    mutationId: value["mutationId"],
    profileIdentity: profile,
    packageIdentity,
    operation,
    cwd,
    configurationScope,
  };
}

function parsePackageIdentity(value: unknown): SkillCatalogPackageIdentity {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["kind", "id", "scope"])
    || typeof value["id"] !== "string" || value["id"].trim() === "") {
    throw new Error("Skill catalog mutation identity has an invalid package identity");
  }
  const scope = value["scope"];
  if (scope !== undefined && scope !== "global" && scope !== "project" && scope !== "user") {
    throw new Error("Skill catalog mutation identity has an invalid package scope");
  }
  if (value["kind"] === "skill") {
    return { kind: "skill", id: value["id"], ...(scope === undefined ? {} : { scope }) };
  }
  if (value["kind"] === "pi-package") {
    return { kind: "pi-package", id: value["id"], ...(scope === undefined ? {} : { scope }) };
  }
  throw new Error("Skill catalog mutation identity has an invalid package kind");
}

function isMutationOperation(value: unknown): value is SkillCatalogMutationOperation {
  return typeof value === "string" && MUTATION_OPERATIONS.has(value);
}

function requireProfile(value: ActiveAgentProfileDescriptor): ActiveAgentProfileDescriptor {
  const profile = parseActiveAgentProfileDescriptor(value);
  if (profile === undefined) throw new Error("Active agent profile descriptor is invalid");
  return profile;
}

function cloneProfile(profile: ActiveAgentProfileDescriptor): ActiveAgentProfileDescriptor {
  return requireProfile(structuredClone(profile));
}

function validateObservation(value: CheckedSettingsObservation, identity: SkillCatalogMutationIdentity): CheckedSettingsObservation {
  if (value.configurationScope !== identity.configurationScope
    || value.cwd !== identity.cwd
    || !SHA256_PATTERN.test(value.configurationDigest)
    || !isTimestamp(value.observedAt)) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Fresh Pi settings observation did not match the immutable mutation owner");
  }
  return value;
}

function parseEnvelope(value: unknown): OutboxEnvelope {
  if (!isRecord(value) || !hasOnlyKeys(value, ["schemaVersion", "records"]) || value["schemaVersion"] !== OUTBOX_SCHEMA_VERSION || !Array.isArray(value["records"])) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog invalidation outbox has an invalid envelope");
  }
  const records = value["records"].map(parseStoredRecord);
  const ids = new Set<string>();
  for (const record of records) {
    if (ids.has(record.identity.mutationId)) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog invalidation outbox contains duplicate mutation IDs");
    }
    ids.add(record.identity.mutationId);
  }
  return { schemaVersion: OUTBOX_SCHEMA_VERSION, records };
}

function parseStoredRecord(value: unknown): StoredMutationRecord {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["identity", "state", "invocationStartedAt", "commitEvidence"])) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog outbox record is invalid");
  }
  let identity: SkillCatalogMutationIdentity;
  try {
    identity = validateIdentity(value["identity"]);
  } catch (error) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog outbox record has an invalid identity", error);
  }
  const stateValue = value["state"];
  let state: StoredState;
  if (isRecord(stateValue) && hasOnlyKeys(stateValue, ["kind", "invocationState"]) && stateValue["kind"] === "PREPARED"
    && (stateValue["invocationState"] === "NOT_STARTED" || stateValue["invocationState"] === "INVOKING")) {
    state = { kind: "PREPARED", invocationState: stateValue["invocationState"] };
  } else if (stateValue === "FLUSHED" || stateValue === "UNKNOWN_COMMITTED" || stateValue === "ABANDONED_BEFORE_MUTATION") {
    state = stateValue;
  } else {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Skill catalog outbox record has an invalid state");
  }

  const invocationStartedAtValue = value["invocationStartedAt"];
  let invocationStartedAt: string | undefined;
  if (invocationStartedAtValue !== undefined) {
    if (!isTimestamp(invocationStartedAtValue)) throw new SkillCatalogInvalidationOutboxPersistenceError("Outbox record has an invalid invocationStartedAt");
    invocationStartedAt = invocationStartedAtValue;
  }
  const commitEvidenceValue = value["commitEvidence"];
  if (isPrepared(state)) {
    if (state.invocationState === "NOT_STARTED" && (invocationStartedAt !== undefined || commitEvidenceValue !== undefined)) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("NOT_STARTED outbox record cannot contain invocation evidence");
    }
    if (state.invocationState === "INVOKING" && (invocationStartedAt === undefined || commitEvidenceValue !== undefined)) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("Invoking outbox record has invalid invocation evidence");
    }
  } else if (state === "ABANDONED_BEFORE_MUTATION") {
    if (invocationStartedAt !== undefined || commitEvidenceValue !== undefined) {
      throw new SkillCatalogInvalidationOutboxPersistenceError("Abandoned outbox record cannot contain invocation evidence");
    }
  } else if (invocationStartedAt === undefined) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Committed outbox record has no valid invocationStartedAt");
  }

  const commitEvidence = commitEvidenceValue === undefined ? undefined : parseCommitEvidence(commitEvidenceValue, invocationStartedAt);
  if (state === "FLUSHED" && commitEvidence === undefined) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Flushed outbox record has no checked configuration evidence");
  }
  return {
    identity,
    state,
    ...(invocationStartedAt === undefined ? {} : { invocationStartedAt }),
    ...(commitEvidence === undefined ? {} : { commitEvidence }),
  };
}

function parseCommitEvidence(value: unknown, invocationStartedAt: unknown): SkillCatalogCommitEvidence {
  if (!isRecord(value) || !hasOnlyKeys(value, ["kind", "evidenceRevision", "invocationStartedAt", "observedAt", "configurationDigest"])) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Outbox record has invalid commit evidence");
  }
  const evidenceRevision = value["evidenceRevision"];
  const observedAt = value["observedAt"];
  const configurationDigest = value["configurationDigest"];
  if (value["kind"] !== "profile-configuration"
    || typeof evidenceRevision !== "number"
    || !Number.isSafeInteger(evidenceRevision)
    || evidenceRevision < 1
    || typeof invocationStartedAt !== "string"
    || value["invocationStartedAt"] !== invocationStartedAt
    || !isTimestamp(observedAt)
    || typeof configurationDigest !== "string"
    || !SHA256_PATTERN.test(configurationDigest)) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Outbox record has invalid commit evidence");
  }
  return {
    kind: "profile-configuration",
    evidenceRevision,
    invocationStartedAt,
    observedAt,
    configurationDigest,
  };
}

function toInvalidationRequest(record: StoredMutationRecord): SkillCatalogInvalidationRequest {
  if ((record.state !== "FLUSHED" && record.state !== "UNKNOWN_COMMITTED") || record.commitEvidence === undefined) {
    throw new SkillCatalogInvalidationOutboxPersistenceError("Outbox record is not eligible for acknowledgement");
  }
  return { ...structuredClone(record.identity), state: record.state, commitEvidence: { ...record.commitEvidence } };
}

function replaceRecord(envelope: OutboxEnvelope, record: StoredMutationRecord): OutboxEnvelope {
  const index = envelope.records.findIndex((item) => item.identity.mutationId === record.identity.mutationId);
  if (index < 0) throw new SkillCatalogInvalidationOutboxPersistenceError("Outbox mutation record disappeared during update");
  const records = [...envelope.records];
  records[index] = record;
  return { ...envelope, records };
}

function findRecord(envelope: OutboxEnvelope, mutationId: string): StoredMutationRecord {
  const record = findOptionalRecord(envelope, mutationId);
  if (record === undefined) throw new SkillCatalogInvalidationOutboxPersistenceError(`Outbox mutation ${mutationId} disappeared`);
  return record;
}

function findOptionalRecord(envelope: OutboxEnvelope, mutationId: string): StoredMutationRecord | undefined {
  return envelope.records.find((record) => record.identity.mutationId === mutationId);
}

function assertSameRecordIdentity(actual: StoredMutationRecord, expected: StoredMutationRecord): void {
  if (!sameIdentity(actual.identity, expected.identity)) {
    throw new SkillCatalogMutationIdentityConflictError(
      `Skill catalog mutation ID ${expected.identity.mutationId} changed its immutable identity`,
    );
  }
}

function sameIdentity(left: SkillCatalogMutationIdentity, right: SkillCatalogMutationIdentity): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function sameProfile(left: ActiveAgentProfileDescriptor, right: ActiveAgentProfileDescriptor): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function keyForProfile(profile: ActiveAgentProfileDescriptor): string {
  return canonicalJson(profile);
}

function matchesDrainFilter(record: StoredMutationRecord, filter: SkillCatalogInvalidationDrainFilter | undefined): boolean {
  if (filter === undefined) return true;
  if (filter.configurationScope !== undefined && record.identity.configurationScope !== filter.configurationScope) return false;
  if (filter.cwd !== undefined
    && record.identity.configurationScope !== "global"
    && record.identity.cwd !== filter.cwd) return false;
  return true;
}

function inspectionState(state: StoredState): SkillCatalogInvalidationRecordState {
  if (typeof state === "object") return state.invocationState;
  return state;
}

function isPrepared(state: StoredState): state is PreparedState {
  return typeof state === "object";
}

function isRetryableStaleEvidence(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = error["code"];
  return code === "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE" && error["retryable"] === true;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && TIMESTAMP_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error["code"] === "ENOENT";
}

function isSqliteBusy(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = typeof error["code"] === "string" ? error["code"] : "";
  const message = typeof error["message"] === "string" ? error["message"] : "";
  return code.includes("SQLITE_BUSY") || /database is (?:locked|busy)/iu.test(message);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = new Set(allowed);
  return Object.keys(value).every((key) => keys.has(key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
