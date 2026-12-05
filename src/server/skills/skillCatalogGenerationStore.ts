import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { piWebUiDataDir } from "../../config.js";
import { parseActiveAgentProfileDescriptor } from "../../shared/activeAgentProfile.js";
import type {
  ActiveAgentProfileDescriptor,
  SkillCatalogCommitEvidence,
  SkillCatalogInvalidationRequest,
  SkillCatalogInvalidationResponse,
  SkillCatalogMutationIdentity,
  SkillCatalogPackageIdentity,
} from "../../shared/apiTypes.js";
import { canonicalJson, configurationScopeForPackageScope, type CheckedSettingsAdapterContract } from "./checkedSettingsAdapter.js";

const ENVELOPE_VERSION = 1;
const INVALIDATION_OPERATIONS = new Set([
  "skill-install",
  "skill-update",
  "skill-toggle",
  "pi-package-install",
  "pi-package-remove",
  "pi-package-update",
  "pi-package-enable",
  "pi-package-disable",
]);
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

export interface CatalogGenerationFileHandle {
  writeFile(data: string, encoding: BufferEncoding): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface CatalogGenerationFileOperations {
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  open(path: string, flags: string, mode?: number): Promise<CatalogGenerationFileHandle>;
  readFile(path: string, encoding: BufferEncoding): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface CatalogGenerationStore {
  current(profile: ActiveAgentProfileDescriptor): Promise<number>;
  advanceDirectMutation(profile: ActiveAgentProfileDescriptor): Promise<number>;
  acknowledge(request: SkillCatalogInvalidationRequest): Promise<SkillCatalogInvalidationResponse>;
}

export interface FileCatalogGenerationStoreOptions {
  filePath?: string;
  dataDir?: string;
  checkedSettingsAdapter: CheckedSettingsAdapterContract;
  fileOperations?: Partial<CatalogGenerationFileOperations>;
}

export class CatalogGenerationConflictError extends Error {
  readonly statusCode = 409;
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" | "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE", message: string, retryable = false) {
    super(message);
    this.name = "CatalogGenerationConflictError";
    this.code = code;
    this.retryable = retryable;
  }
}

export class CatalogGenerationPersistenceError extends Error {
  readonly statusCode = 503;
  readonly code = "SKILLS_CATALOG_GENERATION_PERSIST_FAILED";
  readonly retryable = true;

  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CatalogGenerationPersistenceError";
  }
}

interface StoredMutationRecord {
  identity: SkillCatalogMutationIdentity;
  lifecycle: "PENDING" | "ACKNOWLEDGED";
  state: SkillCatalogInvalidationRequest["state"];
  evidenceRevision: number;
  invocationStartedAt: string;
  observedAt: string;
  configurationDigest: string;
  catalogGeneration?: number;
}

interface StoredProfileState {
  profileIdentity: ActiveAgentProfileDescriptor;
  generation: number;
  mutations: Record<string, StoredMutationRecord>;
}

interface CatalogGenerationEnvelope {
  schemaVersion: typeof ENVELOPE_VERSION;
  profiles: Record<string, StoredProfileState>;
}

const fileSystem: CatalogGenerationFileOperations = {
  mkdir,
  open: async (path, flags, mode) => await open(path, flags, mode),
  readFile: async (path, encoding) => await readFile(path, encoding),
  rename,
  unlink,
};

/**
 * Durable generation authority owned by one session daemon. Every operation
 * enters the same FIFO transaction queue, reloads the complete file, and only
 * releases the queue after publication has crossed both fsync barriers.
 */
export function parseSkillCatalogInvalidationRequest(value: unknown): SkillCatalogInvalidationRequest {
  return parseInvalidationRequest(value);
}

export class FileCatalogGenerationStore implements CatalogGenerationStore {
  private readonly filePath: string;
  private readonly operations: CatalogGenerationFileOperations;
  private transactionTail: Promise<void> = Promise.resolve();
  private recoveryDirectorySynced = false;

  constructor(private readonly options: FileCatalogGenerationStoreOptions) {
    if (options.filePath !== undefined && options.dataDir !== undefined) {
      throw new Error("Provide either filePath or dataDir, not both");
    }
    const dataDir = options.dataDir ?? piWebUiDataDir();
    this.filePath = options.filePath ?? join(dataDir, "skill-catalog-generations.json");
    this.operations = { ...fileSystem, ...options.fileOperations };
  }

  async current(profile: ActiveAgentProfileDescriptor): Promise<number> {
    const validProfile = requireProfile(profile);
    return await this.transact(async () => {
      const envelope = await this.readEnvelope();
      return envelope.profiles[profileKey(validProfile)]?.generation ?? 0;
    });
  }

  async advanceDirectMutation(profile: ActiveAgentProfileDescriptor): Promise<number> {
    const validProfile = requireProfile(profile);
    return await this.transact(async () => {
      const envelope = await this.readEnvelope();
      const key = profileKey(validProfile);
      const current = envelope.profiles[key] ?? emptyProfileState(validProfile);
      const generation = nextGeneration(current.generation);
      const next: CatalogGenerationEnvelope = {
        schemaVersion: ENVELOPE_VERSION,
        profiles: { ...envelope.profiles, [key]: { ...current, generation } },
      };
      await this.writeEnvelope(next);
      return generation;
    });
  }

  async acknowledge(value: SkillCatalogInvalidationRequest): Promise<SkillCatalogInvalidationResponse> {
    const request = parseInvalidationRequest(value);
    return await this.transact(async () => {
      const envelope = await this.readEnvelope();
      const key = profileKey(request.profileIdentity);
      const current = envelope.profiles[key] ?? emptyProfileState(request.profileIdentity);
      const previous = current.mutations[request.mutationId];
      if (previous !== undefined) {
        if (!sameIdentity(previous.identity, request)) throw mutationConflict("mutation ID was reused with a different identity");
        if (previous.invocationStartedAt !== request.commitEvidence.invocationStartedAt) {
          throw mutationConflict("invocationStartedAt is immutable for a mutation ID");
        }
        if (previous.lifecycle === "ACKNOWLEDGED") {
          if (previous.catalogGeneration === undefined) throw this.corrupt("acknowledged mutation has no generation receipt");
          return acknowledgement(request.mutationId, previous.catalogGeneration);
        }
        if (request.commitEvidence.evidenceRevision < previous.evidenceRevision) {
          throw new CatalogGenerationConflictError(
            "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE",
            "Commit evidence is older than the latest durable observation",
            true,
          );
        }
        if (request.commitEvidence.evidenceRevision === previous.evidenceRevision) {
          if (sameEvidence(previous, request)) return pending(request.mutationId);
          throw mutationConflict("evidence changed without increasing evidenceRevision");
        }
      }

      const matchesCurrentSettings = await this.evidenceMatchesSettings(request);
      if (!matchesCurrentSettings) {
        const nextPending = pendingRecord(request);
        const next: CatalogGenerationEnvelope = {
          schemaVersion: ENVELOPE_VERSION,
          profiles: {
            ...envelope.profiles,
            [key]: {
              ...current,
              mutations: { ...current.mutations, [request.mutationId]: nextPending },
            },
          },
        };
        await this.writeEnvelope(next);
        return pending(request.mutationId);
      }

      const generation = nextGeneration(current.generation);
      const acknowledgedRecord: StoredMutationRecord = {
        ...pendingRecord(request),
        lifecycle: "ACKNOWLEDGED",
        catalogGeneration: generation,
      };
      const next: CatalogGenerationEnvelope = {
        schemaVersion: ENVELOPE_VERSION,
        profiles: {
          ...envelope.profiles,
          [key]: {
            ...current,
            generation,
            mutations: { ...current.mutations, [request.mutationId]: acknowledgedRecord },
          },
        },
      };
      await this.writeEnvelope(next);
      return acknowledgement(request.mutationId, generation);
    });
  }

  private async evidenceMatchesSettings(request: SkillCatalogInvalidationRequest): Promise<boolean> {
    try {
      const observation = await this.options.checkedSettingsAdapter.observeChecked(
        request.configurationScope,
        request.cwd,
        request.profileIdentity.dir,
      );
      return observation.configurationScope === request.configurationScope
        && observation.cwd === request.cwd
        && observation.configurationDigest === request.commitEvidence.configurationDigest;
    } catch (error) {
      if (error instanceof CatalogGenerationPersistenceError || isHttpFailure(error)) throw error;
      throw new CatalogGenerationPersistenceError("Could not validate skill catalog commit evidence against Pi settings", error);
    }
  }

  private async transact<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.transactionTail;
    let release!: () => void;
    this.transactionTail = new Promise<void>((resolvePromise) => { release = resolvePromise; });
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  }

  private async readEnvelope(): Promise<CatalogGenerationEnvelope> {
    let serialized: string;
    try {
      serialized = await this.operations.readFile(this.filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return emptyEnvelope();
      throw new CatalogGenerationPersistenceError("Could not read skill catalog generation state", error);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.corrupt("generation state is not valid JSON", error);
    }
    const envelope = parseEnvelope(parsed);
    if (!this.recoveryDirectorySynced) {
      await this.syncDirectory();
      this.recoveryDirectorySynced = true;
    }
    return envelope;
  }

  private async writeEnvelope(envelope: CatalogGenerationEnvelope): Promise<void> {
    const directory = dirname(this.filePath);
    await this.operations.mkdir(directory, { recursive: true }).catch((error: unknown) => {
      throw new CatalogGenerationPersistenceError("Could not create skill catalog generation directory", error);
    });
    const tempPath = join(directory, `${basename(this.filePath)}.${String(process.pid)}.${randomUUID()}.tmp`);
    let handle: CatalogGenerationFileHandle | undefined;
    try {
      handle = await this.operations.open(tempPath, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(envelope)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      // A rename may replace the envelope even when its promise rejects.
      this.recoveryDirectorySynced = false;
      await this.operations.rename(tempPath, this.filePath);
      await this.syncDirectory();
      this.recoveryDirectorySynced = true;
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await this.operations.unlink(tempPath).catch(() => undefined);
      if (error instanceof CatalogGenerationPersistenceError) throw error;
      throw new CatalogGenerationPersistenceError("Could not durably publish skill catalog generation state", error);
    }
  }

  private async syncDirectory(): Promise<void> {
    let directoryHandle: CatalogGenerationFileHandle | undefined;
    try {
      directoryHandle = await this.operations.open(dirname(this.filePath), "r");
      await directoryHandle.sync();
    } catch (error) {
      throw new CatalogGenerationPersistenceError("Could not sync skill catalog generation directory", error);
    } finally {
      await directoryHandle?.close().catch((error: unknown) => {
        throw new CatalogGenerationPersistenceError("Could not close skill catalog generation directory", error);
      });
    }
  }

  private corrupt(message: string, cause?: unknown): CatalogGenerationPersistenceError {
    return new CatalogGenerationPersistenceError(`Invalid skill catalog generation state: ${message}`, cause);
  }
}

function parseInvalidationRequest(value: unknown): SkillCatalogInvalidationRequest {
  if (!isRecord(value)) throw mutationConflict("request must be an object");
  assertAllowedKeys(value, ["mutationId", "profileIdentity", "packageIdentity", "operation", "cwd", "configurationScope", "state", "commitEvidence"]);
  const mutationId = requiredString(value, "mutationId", 256);
  const profileIdentity = requireProfile(value["profileIdentity"]);
  const packageIdentity = parsePackageIdentity(value["packageIdentity"]);
  const operation = requiredString(value, "operation", 64);
  if (!isSkillCatalogMutationOperation(operation)) throw mutationConflict("unsupported mutation operation");
  if ((operation.startsWith("skill-") && packageIdentity.kind !== "skill")
    || (operation.startsWith("pi-package-") && packageIdentity.kind !== "pi-package")) {
    throw mutationConflict("package identity kind does not match the operation");
  }
  const cwd = requiredString(value, "cwd", 4096);
  if (resolve(cwd) !== cwd) throw mutationConflict("cwd must be canonical");
  const configurationScope = value["configurationScope"];
  if (configurationScope !== "global" && configurationScope !== "project") throw mutationConflict("invalid configurationScope");
  const expectedScope = configurationScopeForPackageScope(packageIdentity.scope);
  if (expectedScope !== undefined && expectedScope !== configurationScope) throw mutationConflict("configurationScope does not match the package scope");
  const state = value["state"];
  if (state !== "FLUSHED" && state !== "UNKNOWN_COMMITTED") throw mutationConflict("only committed mutation states may be acknowledged");
  const commitEvidence = parseCommitEvidence(value["commitEvidence"]);
  return { mutationId, profileIdentity, packageIdentity, operation, cwd, configurationScope, state, commitEvidence };
}

function parsePackageIdentity(value: unknown): SkillCatalogPackageIdentity {
  if (!isRecord(value)) throw mutationConflict("packageIdentity must be an object");
  assertAllowedKeys(value, ["kind", "id", "scope"]);
  const kind = value["kind"];
  if (kind !== "skill" && kind !== "pi-package") throw mutationConflict("invalid package identity kind");
  const id = requiredString(value, "id", 4096);
  const scope = value["scope"];
  if (scope === undefined) return { kind, id };
  if (scope !== "global" && scope !== "project" && scope !== "user") throw mutationConflict("invalid package identity scope");
  return { kind, id, scope };
}

function parseCommitEvidence(value: unknown): SkillCatalogCommitEvidence {
  if (!isRecord(value)) throw mutationConflict("commitEvidence must be an object");
  assertAllowedKeys(value, ["kind", "evidenceRevision", "invocationStartedAt", "observedAt", "configurationDigest"]);
  if (value["kind"] !== "profile-configuration") throw mutationConflict("invalid commit evidence kind");
  const evidenceRevision = value["evidenceRevision"];
  if (typeof evidenceRevision !== "number" || !Number.isSafeInteger(evidenceRevision) || evidenceRevision < 0) {
    throw mutationConflict("evidenceRevision must be a non-negative safe integer");
  }
  const invocationStartedAt = requiredString(value, "invocationStartedAt", 128);
  const observedAt = requiredString(value, "observedAt", 128);
  const invocationInstant = Date.parse(invocationStartedAt);
  const observedInstant = Date.parse(observedAt);
  if (!ISO_TIMESTAMP_PATTERN.test(invocationStartedAt) || !ISO_TIMESTAMP_PATTERN.test(observedAt)
    || !Number.isFinite(invocationInstant) || !Number.isFinite(observedInstant) || observedInstant < invocationInstant) {
    throw mutationConflict("commit evidence timestamps must be parseable and observedAt must not precede invocationStartedAt");
  }
  const configurationDigest = requiredString(value, "configurationDigest", 64);
  if (!SHA256_PATTERN.test(configurationDigest)) throw mutationConflict("configurationDigest must be a lowercase SHA-256 digest");
  return { kind: "profile-configuration", evidenceRevision, invocationStartedAt, observedAt, configurationDigest };
}

function parseEnvelope(value: unknown): CatalogGenerationEnvelope {
  if (!isRecord(value) || value["schemaVersion"] !== ENVELOPE_VERSION || !isRecord(value["profiles"])) {
    throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: envelope schema is invalid");
  }
  assertStoredKeys(value, ["schemaVersion", "profiles"]);
  const profiles: Record<string, StoredProfileState> = {};
  for (const [key, entry] of Object.entries(value["profiles"])) {
    if (!isRecord(entry)) throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: profile entry is invalid");
    assertStoredKeys(entry, ["profileIdentity", "generation", "mutations"]);
    const profileIdentity = parseActiveAgentProfileDescriptor(entry["profileIdentity"]);
    const generation = entry["generation"];
    const mutationsValue = entry["mutations"];
    if (profileIdentity === undefined || profileKey(profileIdentity) !== key
      || typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0
      || !isRecord(mutationsValue)) {
      throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: profile identity, generation, or mutation map is invalid");
    }
    const mutations: Record<string, StoredMutationRecord> = {};
    for (const [mutationId, recordValue] of Object.entries(mutationsValue)) {
      let record: StoredMutationRecord;
      try {
        record = parseStoredMutation(recordValue, profileIdentity);
      } catch (error) {
        throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation record failed validation", error);
      }
      if (record.identity.mutationId !== mutationId) throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation key does not match its identity");
      if (record.lifecycle === "ACKNOWLEDGED" && (record.catalogGeneration === undefined || record.catalogGeneration > generation)) {
        throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: acknowledgement receipt is inconsistent");
      }
      mutations[mutationId] = record;
    }
    profiles[key] = { profileIdentity, generation, mutations };
  }
  return { schemaVersion: ENVELOPE_VERSION, profiles };
}

function parseStoredMutation(value: unknown, profile: ActiveAgentProfileDescriptor): StoredMutationRecord {
  if (!isRecord(value)) throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation record is invalid");
  assertStoredKeys(value, ["identity", "lifecycle", "state", "evidenceRevision", "invocationStartedAt", "observedAt", "configurationDigest", "catalogGeneration"]);
  const identity = parseStoredIdentity(value["identity"]);
  if (canonicalJson(identity.profileIdentity) !== canonicalJson(profile)) {
    throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation profile does not match its bucket");
  }
  const lifecycle = value["lifecycle"];
  if (lifecycle !== "PENDING" && lifecycle !== "ACKNOWLEDGED") throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation lifecycle is invalid");
  const evidence: SkillCatalogCommitEvidence = parseCommitEvidence({
    kind: "profile-configuration",
    evidenceRevision: value["evidenceRevision"],
    invocationStartedAt: value["invocationStartedAt"],
    observedAt: value["observedAt"],
    configurationDigest: value["configurationDigest"],
  });
  const state = value["state"];
  if (state !== "FLUSHED" && state !== "UNKNOWN_COMMITTED") throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation state is invalid");
  const catalogGenerationValue = value["catalogGeneration"];
  if (lifecycle === "PENDING" && catalogGenerationValue !== undefined) throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: pending record has a generation receipt");
  if (lifecycle === "ACKNOWLEDGED" && (typeof catalogGenerationValue !== "number" || !Number.isSafeInteger(catalogGenerationValue) || catalogGenerationValue < 1)) {
    throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: acknowledged record has an invalid generation receipt");
  }
  const catalogGeneration = typeof catalogGenerationValue === "number" ? catalogGenerationValue : undefined;
      return {
        identity,
        lifecycle,
        state,
        evidenceRevision: evidence.evidenceRevision,
        invocationStartedAt: evidence.invocationStartedAt,
        observedAt: evidence.observedAt,
        configurationDigest: evidence.configurationDigest,
        ...(catalogGeneration === undefined ? {} : { catalogGeneration }),
      };
}

function parseStoredIdentity(value: unknown): SkillCatalogMutationIdentity {
  if (!isRecord(value)) throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: mutation identity is invalid");
  const request = parseInvalidationRequest({
    ...value,
    state: "FLUSHED",
    commitEvidence: {
      kind: "profile-configuration",
      evidenceRevision: 0,
      invocationStartedAt: "2026-01-01T00:00:00.000Z",
      observedAt: "2026-01-01T00:00:00.000Z",
      configurationDigest: "0".repeat(64),
    },
  });
  return {
    mutationId: request.mutationId,
    profileIdentity: request.profileIdentity,
    packageIdentity: request.packageIdentity,
    operation: request.operation,
    cwd: request.cwd,
    configurationScope: request.configurationScope,
  };
}

function pendingRecord(request: SkillCatalogInvalidationRequest): StoredMutationRecord {
  return {
    identity: identityOf(request),
    lifecycle: "PENDING",
    state: request.state,
    evidenceRevision: request.commitEvidence.evidenceRevision,
    invocationStartedAt: request.commitEvidence.invocationStartedAt,
    observedAt: request.commitEvidence.observedAt,
    configurationDigest: request.commitEvidence.configurationDigest,
  };
}

function sameEvidence(record: StoredMutationRecord, request: SkillCatalogInvalidationRequest): boolean {
  return record.state === request.state
    && record.evidenceRevision === request.commitEvidence.evidenceRevision
    && record.invocationStartedAt === request.commitEvidence.invocationStartedAt
    && record.observedAt === request.commitEvidence.observedAt
    && record.configurationDigest === request.commitEvidence.configurationDigest;
}

function sameIdentity(left: SkillCatalogMutationIdentity, right: SkillCatalogMutationIdentity): boolean {
  return canonicalJson(left) === canonicalJson(identityOf(right));
}

function identityOf(identity: SkillCatalogMutationIdentity): SkillCatalogMutationIdentity {
  return {
    mutationId: identity.mutationId,
    profileIdentity: identity.profileIdentity,
    packageIdentity: identity.packageIdentity,
    operation: identity.operation,
    cwd: identity.cwd,
    configurationScope: identity.configurationScope,
  };
}

function emptyEnvelope(): CatalogGenerationEnvelope {
  return { schemaVersion: ENVELOPE_VERSION, profiles: {} };
}

function emptyProfileState(profileIdentity: ActiveAgentProfileDescriptor): StoredProfileState {
  return { profileIdentity, generation: 0, mutations: {} };
}

function acknowledgement(mutationId: string, catalogGeneration: number): SkillCatalogInvalidationResponse {
  return { acknowledged: true, mutationId, catalogGeneration };
}

function pending(mutationId: string): SkillCatalogInvalidationResponse {
  return { acknowledged: false, mutationId, pending: true, retryable: true, code: "SKILLS_CATALOG_MUTATION_PENDING" };
}

function nextGeneration(current: number): number {
  if (current >= Number.MAX_SAFE_INTEGER) throw new CatalogGenerationPersistenceError("Skill catalog generation is exhausted");
  return current + 1;
}

function requireProfile(value: unknown): ActiveAgentProfileDescriptor {
  const profile = parseActiveAgentProfileDescriptor(value);
  if (profile === undefined) throw mutationConflict("profileIdentity is invalid");
  return profile;
}

function profileKey(profile: ActiveAgentProfileDescriptor): string {
  return createHash("sha256").update(canonicalJson(profile), "utf8").digest("hex");
}

function requiredString(record: Record<string, unknown>, name: string, maxLength: number): string {
  const value = record[name];
  if (typeof value !== "string" || value.trim() === "" || value.length > maxLength || value !== value.trim()) {
    throw mutationConflict(`${name} must be a non-empty trimmed string`);
  }
  return value;
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  const set = new Set(allowed);
  const unknownKey = Object.keys(record).find((key) => !set.has(key));
  if (unknownKey !== undefined) throw mutationConflict(`unexpected field ${JSON.stringify(unknownKey)}`);
}

function assertStoredKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  const set = new Set(allowed);
  if (Object.keys(record).some((key) => !set.has(key))) throw new CatalogGenerationPersistenceError("Invalid skill catalog generation state: unexpected record field");
}

function mutationConflict(message: string): CatalogGenerationConflictError {
  return new CatalogGenerationConflictError("SKILLS_CATALOG_MUTATION_ID_CONFLICT", message);
}

function isSkillCatalogMutationOperation(value: string): value is SkillCatalogInvalidationRequest["operation"] {
  return INVALIDATION_OPERATIONS.has(value);
}

function isHttpFailure(error: unknown): error is { statusCode: number; code: string; retryable?: boolean } {
  return isRecord(error) && typeof error["statusCode"] === "number" && typeof error["code"] === "string";
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error["code"] === "ENOENT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
