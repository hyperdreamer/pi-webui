import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { piWebUiDataDir } from "../../config.js";
import type { SessionCreationSource } from "../../shared/apiTypes.js";
import { canonicalizeStoredCwd } from "../workingDirectory.js";
import {
  publishSessionFile,
  readSessionFileSnapshot,
  removeVerifiedSessionFile,
  syncSessionDirectory,
  type SessionFileReadResult,
  type SessionFileSnapshot,
} from "./sessionArchiveFiles.js";
import {
  ArchiveOrphanIntegrityError,
  inspectArchiveOrphan,
  quarantineArchiveOrphan,
  type ArchiveOrphanReclaimOutcome,
  type ArchiveOrphanReclaimResult,
  type ArchiveOrphanRejectionReason,
} from "./sessionArchiveOrphan.js";

export interface ArchiveSessionInput {
  sessionId: string;
  cwd: string;
  path: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  name?: string;
  parentSessionPath?: string;
  creationSource?: SessionCreationSource;
}

export interface ArchivedSessionRecord {
  sessionId: string;
  cwd: string;
  archivedAt: string;
  originalPath?: string;
  archivePath?: string;
  created?: string;
  modified?: string;
  messageCount?: number;
  firstMessage?: string;
  name?: string;
  parentSessionPath?: string;
  creationSource?: SessionCreationSource;
}

export interface SessionArchiveFile {
  sessions: ArchivedSessionRecord[];
}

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

export type SessionArchiveIndexState = "intended" | "previous" | "mixed" | "unknown";
export type SessionArchiveIndexOperation = "archive" | "restore" | "delete";

/** A failed replacement is classified by the affected records re-read from disk. */
export class SessionArchiveIndexWriteError extends Error {
  constructor(
    readonly operation: SessionArchiveIndexOperation,
    readonly affectedSessionIds: readonly string[],
    readonly originalPath: string | undefined,
    readonly archiveIndexPath: string,
    readonly observedIndexState: SessionArchiveIndexState,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "SessionArchiveIndexWriteError";
  }
}

export class SessionArchiveRestoreRecordError extends Error {
  constructor(originalPath: string, archiveIndexPath: string, cause: unknown) {
    const causeText = cause instanceof Error ? cause.message : String(cause);
    super(`Restored session is durable at ${originalPath}, but the archive record could not be removed from ${archiveIndexPath}: ${causeText}`, { cause });
    this.name = "SessionArchiveRestoreRecordError";
  }
}

interface PreparedArchiveFile {
  source?: SessionFileSnapshot;
  archive?: SessionFileSnapshot;
}

export function defaultSessionArchiveFilePath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return join(piWebUiDataDir(env, cwd), "archived-sessions.json");
}

/** A rejected operation can still have changed durable history. */
export class SessionArchiveMutationError extends Error {
  constructor(readonly changedCwds: readonly string[], cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "SessionArchiveMutationError";
  }
}

export class SessionArchiveStore {
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath = defaultSessionArchiveFilePath(),
    private readonly archiveDir = join(dirname(filePath), "archived-sessions"),
    private readonly options: SessionArchiveStoreOptions = {},
  ) {}

  async list(): Promise<ArchivedSessionRecord[]> {
    return (await this.read()).sessions;
  }

  async get(sessionId: string): Promise<ArchivedSessionRecord | undefined> {
    const sessions = (await this.read()).sessions;
    return sessions.find((session) => session.sessionId === sessionId) ?? sessions.find((session) => session.sessionId.startsWith(sessionId));
  }

  async archive(session: ArchiveSessionInput): Promise<ArchivedSessionRecord> {
    const [record] = await this.archiveMany([session]);
    if (record === undefined) throw new Error("Archive operation did not produce a record");
    return record;
  }

  async archiveMany(sessions: readonly ArchiveSessionInput[]): Promise<ArchivedSessionRecord[]> {
    if (sessions.length === 0) return [];
    return this.exclusive(async () => {
      const data = await this.read();
      const records: ArchivedSessionRecord[] = [];
      const filesToRemove = new Map<string, PreparedArchiveFile>();
      const previousCwds = new Set<string>();

      for (const session of sessions) {
        const existingIndex = data.sessions.findIndex((record) => record.sessionId === session.sessionId);
        const existing = existingIndex === -1 ? undefined : data.sessions[existingIndex];
        if (existing !== undefined) previousCwds.add(existing.cwd);
        const archivePath = existing?.archivePath ?? this.archivePathFor(session);
        const prepared = await copySessionFileToArchive(session.path, archivePath, existing);
        const record = existing !== undefined && prepared.source === undefined && session.path !== archivePath
          ? existing
          : archiveRecordFromInput(session, {
              archivedAt: existing?.archivedAt ?? new Date().toISOString(),
              originalPath: existing?.originalPath ?? session.path,
              archivePath,
            });

        if (existingIndex === -1) data.sessions.push(record);
        else data.sessions[existingIndex] = record;
        records.push(record);
        filesToRemove.set(session.path, prepared);
      }

      const changedCwds = [...new Set([
        ...records.map((record) => record.cwd),
        ...previousCwds,
      ])];
      const singleFileMovingOriginalPath = sessions.length === 1 && records[0] !== undefined
        && filesToRemove.get(sessions[0]?.path ?? "")?.source !== undefined
        ? records[0].originalPath
        : undefined;
      try {
        await this.write(data, {
          operation: "archive",
          affectedSessionIds: records.map((record) => record.sessionId),
          ...(singleFileMovingOriginalPath === undefined ? {} : { originalPath: singleFileMovingOriginalPath }),
        });
      } catch (error: unknown) {
        if (error instanceof SessionArchiveIndexWriteError &&
          (error.observedIndexState === "intended" || error.observedIndexState === "mixed")) {
          throw new SessionArchiveMutationError(changedCwds, error);
        }
        throw error;
      }
      try {
        for (const file of filesToRemove.values()) await removeActiveSessionFile(file);
      } catch (error: unknown) {
        throw new SessionArchiveMutationError(changedCwds, error);
      }
      return records;
    });
  }

  async restore(sessionId: string): Promise<void> {
    await this.exclusive(async () => {
      const data = await this.read();
      const record = data.sessions.find((session) => session.sessionId === sessionId);
      if (record === undefined) return;

      await this.trackMutation(async (changed) => {
        const sessions = data.sessions.filter((session) => session.sessionId !== sessionId);
        const context = { operation: "restore" as const, affectedSessionIds: [sessionId] };
        const { originalPath, archivePath } = record;
        if (archivePath === undefined || originalPath === undefined || archivePath === originalPath) {
          await this.write({ sessions }, context);
          return;
        }

        const source = await restoreSessionFile(
          record, join(this.archiveDir, "orphans"), () => { changed(record.cwd); },
          (diagnostic) => { this.reportDiagnostic(diagnostic); },
        );
        try {
          await this.write({ sessions }, { ...context, originalPath });
        } catch (error: unknown) {
          throw new SessionArchiveRestoreRecordError(originalPath, this.filePath, error);
        }

        try {
          await removeVerifiedSessionFile(source);
          await syncSessionDirectory(dirname(archivePath));
        } catch (error: unknown) {
          this.reportDiagnostic({
            code: "restore-unreferenced-archive", sessionId, originalPath, archivePath, error,
          });
        }
      });
    });
  }

  async reclaimOrphan(sessionId: string): Promise<ArchiveOrphanReclaimOutcome> {
    return this.exclusive(async () => {
      const record = (await this.read()).sessions.find((session) => session.sessionId === sessionId);
      if (record === undefined) return { status: "preserved", sessionId, reason: "legacy-record" };
      return this.reclaimRecordOrphan(record);
    });
  }

  async reclaimOrphans(): Promise<ArchiveOrphanReclaimResult> {
    return this.exclusive(async () => {
      const data = await this.read();
      const outcomes: ArchiveOrphanReclaimOutcome[] = [];
      for (const record of data.sessions) outcomes.push(await this.reclaimRecordOrphan(record));
      return { outcomes };
    });
  }

  private async reclaimRecordOrphan(record: ArchivedSessionRecord): Promise<ArchiveOrphanReclaimOutcome> {
    const { sessionId, originalPath, archivePath } = record;
    if (originalPath === undefined || archivePath === undefined || originalPath === archivePath) {
      return { status: "preserved", sessionId, ...(originalPath === undefined ? {} : { originalPath }), reason: "legacy-record" };
    }
    try {
      const inspection = await inspectArchiveOrphan(record, originalPath);
      if (inspection.status === "absent") return { status: "absent", sessionId, originalPath };
      if (inspection.status === "rejected") {
        this.reportDiagnostic({
          code: "orphan-preserved", sessionId, originalPath, reason: inspection.reason,
          ...(inspection.error === undefined ? {} : { error: inspection.error }),
        });
        return { status: "preserved", sessionId, originalPath, reason: inspection.reason };
      }
      const orphan = await quarantineArchiveOrphan(inspection.candidate, join(this.archiveDir, "orphans"));
      this.reportDiagnostic({ code: "orphan-quarantined", ...orphan });
      return { status: "quarantined", orphan };
    } catch (error: unknown) {
      const quarantinePath = error instanceof ArchiveOrphanIntegrityError ? error.quarantinePath : undefined;
      const failure = { sessionId, originalPath, ...(quarantinePath === undefined ? {} : { quarantinePath }), error };
      this.reportDiagnostic({ code: "orphan-reclaim-failed", ...failure });
      return { status: "failed", ...failure };
    }
  }

  private reportDiagnostic(diagnostic: SessionArchiveDiagnostic): void {
    try {
      this.options.onDiagnostic?.(diagnostic);
    } catch {
      // Logging cannot change an established filesystem outcome.
    }
  }

  async deleteArchived(sessionId: string): Promise<void> {
    await this.deleteArchivedMany([sessionId]);
  }

  async deleteArchivedMany(sessionIds: readonly string[]): Promise<string[]> {
    const targetIds = uniqueStrings(sessionIds);
    if (targetIds.length === 0) return [];
    return this.exclusive(async () => {
      const data = await this.read();
      const targetIdSet = new Set(targetIds);
      const records = data.sessions.filter((session) => targetIdSet.has(session.sessionId));
      if (records.length === 0) return [];

      await this.trackMutation(async (changed) => {
        for (const record of records) {
          if (record.archivePath !== undefined && await pathExists(record.archivePath)) {
            await unlink(record.archivePath);
            changed(record.cwd);
          }
        }
        const sessions = data.sessions.filter((session) => !targetIdSet.has(session.sessionId));
        await this.write({ sessions }, { operation: "delete", affectedSessionIds: records.map((record) => record.sessionId) });
      });
      const deletedIds = new Set(records.map((record) => record.sessionId));
      return targetIds.filter((sessionId) => deletedIds.has(sessionId));
    });
  }

  async isArchived(sessionId: string): Promise<boolean> {
    return (await this.get(sessionId)) !== undefined;
  }

  private async trackMutation(operation: (changed: (cwd: string) => void) => Promise<void>): Promise<void> {
    const changedCwds = new Set<string>();
    try {
      await operation((cwd) => { changedCwds.add(cwd); });
    } catch (error: unknown) {
      if (changedCwds.size > 0) throw new SessionArchiveMutationError([...changedCwds], error);
      throw error;
    }
  }

  private archivePathFor(session: ArchiveSessionInput): string {
    const sourceName = basename(session.path);
    const fileName = sourceName === "" ? `${safeFileName(session.sessionId)}.jsonl` : sourceName;
    return join(this.archiveDir, fileName);
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationQueue;
    let release = (): void => undefined;
    this.operationQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async read(): Promise<SessionArchiveFile> {
    try {
      const value: unknown = JSON.parse(await readFile(this.filePath, "utf8"));
      return parseSessionArchiveFile(value);
    } catch (error: unknown) {
      if (isNodeErrorWithCode(error, "ENOENT")) return { sessions: [] };
      throw error;
    }
  }

  private async write(
    data: SessionArchiveFile,
    context: {
      operation: SessionArchiveIndexOperation;
      affectedSessionIds: readonly string[];
      originalPath?: string;
    },
  ): Promise<void> {
    const tempPath = join(dirname(this.filePath), `.${basename(this.filePath)}.${String(process.pid)}.${Date.now().toString()}.${randomUUID()}.tmp`);
    let previous: SessionArchiveFile | undefined;
    let ownsTemp = false;
    try {
      previous = await this.read();
      await mkdir(dirname(this.filePath), { recursive: true });
      const handle = await open(tempPath, "wx");
      ownsTemp = true;
      try {
        await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`, "utf8");
        await handle.sync();
      } catch (error: unknown) {
        await handle.close().catch(() => undefined);
        throw error;
      }
      await handle.close();
      await rename(tempPath, this.filePath);
      ownsTemp = false;
      await syncSessionDirectory(dirname(this.filePath));
    } catch (error: unknown) {
      if (ownsTemp) await unlink(tempPath).catch(() => undefined);
      let observedIndexState: SessionArchiveIndexState = "unknown";
      let observationFailure: string | undefined;
      try {
        const observed = await this.read();
        observedIndexState = compareAffectedRecords(observed, data, previous, context.affectedSessionIds);
      } catch (readError: unknown) {
        observationFailure = readError instanceof Error ? readError.message : String(readError);
      }
      const failure = new SessionArchiveIndexWriteError(
        context.operation, context.affectedSessionIds, context.originalPath, this.filePath, observedIndexState, error,
      );
      if (observationFailure !== undefined) failure.message += ` (archive index re-read failed: ${observationFailure})`;
      throw failure;
    }
  }
}

function archiveRecordFromInput(session: ArchiveSessionInput, archive: { archivedAt: string; originalPath: string; archivePath: string }): ArchivedSessionRecord {
  return {
    sessionId: session.sessionId,
    cwd: canonicalizeStoredCwd(session.cwd),
    archivedAt: archive.archivedAt,
    originalPath: archive.originalPath,
    archivePath: archive.archivePath,
    created: session.created,
    modified: session.modified,
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
    ...(session.name === undefined ? {} : { name: session.name }),
    ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
    ...(session.creationSource === undefined ? {} : { creationSource: session.creationSource }),
  };
}

async function copySessionFileToArchive(
  source: string,
  archivePath: string,
  existingRecord: ArchivedSessionRecord | undefined,
): Promise<PreparedArchiveFile> {
  if (source === archivePath) return {};
  const sourceResult = await readSessionFileSnapshot(source);
  if (sourceResult.status === "unavailable" && sourceResult.reason === "missing" && existingRecord !== undefined) {
    return { archive: requireSessionSnapshot(await readSessionFileSnapshot(archivePath)) };
  }
  const sourceSnapshot = requireSessionSnapshot(sourceResult);
  const archived = await readSessionFileSnapshot(archivePath);
  if (archived.status === "read") {
    verifyArchiveCopy(sourceSnapshot, archived.snapshot, archivePath);
    return { source: sourceSnapshot, archive: archived.snapshot };
  }
  if (archived.reason !== "missing") throw archiveConflict(archivePath);
  await mkdir(dirname(archivePath), { recursive: true });
  let archiveSnapshot: SessionFileSnapshot;
  try {
    archiveSnapshot = await publishSessionFile(sourceSnapshot, archivePath);
  } catch (error: unknown) {
    if (!isNodeErrorWithCode(error, "EEXIST")) throw error;
    const collision = await readSessionFileSnapshot(archivePath);
    if (collision.status !== "read") throw archiveConflict(archivePath);
    verifyArchiveCopy(sourceSnapshot, collision.snapshot, archivePath);
    archiveSnapshot = collision.snapshot;
  }
  return { source: sourceSnapshot, archive: archiveSnapshot };
}

async function removeActiveSessionFile(prepared: PreparedArchiveFile): Promise<void> {
  if (prepared.source === undefined || prepared.archive === undefined) return;
  const currentArchive = requireSessionSnapshot(await readSessionFileSnapshot(prepared.archive.path));
  verifyArchiveCopy(prepared.source, currentArchive, prepared.archive.path);
  await removeVerifiedSessionFile(prepared.source);
  await syncSessionDirectory(dirname(prepared.source.path));
}

async function restoreSessionFile(
  record: ArchivedSessionRecord,
  orphanDirectory: string,
  changed: () => void,
  report: (diagnostic: SessionArchiveDiagnostic) => void,
): Promise<SessionFileSnapshot> {
  const { originalPath, archivePath, sessionId } = record;
  if (originalPath === undefined || archivePath === undefined || originalPath === archivePath) {
    throw new Error("Restore file operation requires distinct archive and original paths");
  }
  if (await restorePathOccupied(originalPath)) {
    const inspection = await inspectArchiveOrphan(record, originalPath);
    if (inspection.status === "rejected") {
      report({ code: "orphan-preserved", sessionId, originalPath, reason: inspection.reason,
        ...(inspection.error === undefined ? {} : { error: inspection.error }) });
      throw restoreConflict(originalPath);
    }
    if (inspection.status === "match") {
      try {
        const orphan = await quarantineArchiveOrphan(inspection.candidate, orphanDirectory);
        report({ code: "orphan-quarantined", ...orphan });
      } catch (error: unknown) {
        if (error instanceof ArchiveOrphanIntegrityError) throw error;
        report({ code: "orphan-preserved", sessionId, originalPath, reason: "quarantine-io-failed", error });
        throw restoreConflict(originalPath);
      }
    }
    if (await restorePathOccupied(originalPath)) {
      report({ code: "orphan-preserved", sessionId, originalPath, reason: "candidate-identity-changed" });
      throw restoreConflict(originalPath);
    }
  }
  const source = requireSessionSnapshot(await readSessionFileSnapshot(archivePath));
  await mkdir(dirname(originalPath), { recursive: true });
  try {
    await publishSessionFile(source, originalPath, changed);
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "EEXIST")) throw restoreConflict(originalPath);
    throw error;
  }
  return source;
}

async function restorePathOccupied(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return false;
    throw error;
  }
}

function restoreConflict(originalPath: string): Error {
  return new Error(`Cannot restore archived session because a session already exists at ${originalPath}`);
}

function archiveConflict(archivePath: string): Error {
  return new Error(`Cannot archive session because a different file already exists at ${archivePath}`);
}

function requireSessionSnapshot(result: SessionFileReadResult): SessionFileSnapshot {
  if (result.status === "read") return result.snapshot;
  if (result.error instanceof Error) throw result.error;
  if (result.error !== undefined) throw new Error("Session file read failed", { cause: result.error });
  throw new Error(`Unable to read session file: ${result.reason}`);
}

function verifyArchiveCopy(source: SessionFileSnapshot, archive: SessionFileSnapshot, archivePath: string): void {
  if (source.byteLength !== archive.byteLength || source.sha256 !== archive.sha256) throw archiveConflict(archivePath);
}

function compareAffectedRecords(
  observed: SessionArchiveFile,
  intended: SessionArchiveFile,
  previous: SessionArchiveFile | undefined,
  sessionIds: readonly string[],
): SessionArchiveIndexState {
  const matches = (expected: SessionArchiveFile): boolean => sessionIds.every((sessionId) =>
    JSON.stringify(observed.sessions.find((record) => record.sessionId === sessionId)) ===
    JSON.stringify(expected.sessions.find((record) => record.sessionId === sessionId)));
  if (matches(intended)) return "intended";
  if (previous === undefined) return "unknown";
  if (matches(previous)) return "previous";
  return "mixed";
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return false;
    throw error;
  }
}

export function parseSessionArchiveFile(value: unknown): SessionArchiveFile {
  if (!isRecord(value) || !Array.isArray(value["sessions"])) throw new Error("Invalid archive file");
  return { sessions: value["sessions"].map(parseArchivedSessionRecord) };
}

function parseArchivedSessionRecord(value: unknown): ArchivedSessionRecord {
  if (!isRecord(value)) throw new Error("Invalid archived session record");
  const sessionId = value["sessionId"];
  const cwd = value["cwd"];
  const archivedAt = value["archivedAt"];
  if (typeof sessionId !== "string" || typeof cwd !== "string" || typeof archivedAt !== "string") throw new Error("Invalid archived session record");
  const canonicalCwd = canonicalizeStoredCwd(cwd);
  const originalPath = optionalString(value, "originalPath");
  const archivePath = optionalString(value, "archivePath");
  const created = optionalString(value, "created");
  const modified = optionalString(value, "modified");
  const messageCount = optionalNumber(value, "messageCount");
  const firstMessage = optionalString(value, "firstMessage");
  const name = optionalString(value, "name");
  const parentSessionPath = optionalString(value, "parentSessionPath");
  const creationSource = optionalSessionCreationSource(value["creationSource"]);
  return {
    sessionId,
    cwd: canonicalCwd,
    archivedAt,
    ...(originalPath === undefined ? {} : { originalPath }),
    ...(archivePath === undefined ? {} : { archivePath }),
    ...(created === undefined ? {} : { created }),
    ...(modified === undefined ? {} : { modified }),
    ...(messageCount === undefined ? {} : { messageCount }),
    ...(firstMessage === undefined ? {} : { firstMessage }),
    ...(name === undefined ? {} : { name }),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
    ...(creationSource === undefined ? {} : { creationSource }),
  };
}

function optionalSessionCreationSource(
  value: unknown
): SessionCreationSource | undefined {
  return value === "session-list-plus" ? value : undefined;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("Invalid archived session record");
  return value;
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new Error("Invalid archived session record");
  return value;
}

function safeFileName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_") || "session";
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNodeErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}
