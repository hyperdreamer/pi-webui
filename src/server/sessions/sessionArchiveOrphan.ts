import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ArchivedSessionRecord } from "./sessionArchiveStore.js";
import {
  publishSessionFile,
  readSessionFileSnapshot,
  removeVerifiedSessionFile,
  SessionFileIntegrityError,
  syncSessionDirectory,
  type SessionFileReadResult,
  type SessionFileSnapshot,
} from "./sessionArchiveFiles.js";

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
    reason: ArchiveOrphanIntegrityReason,
  ) {
    super(`Archived session orphan integrity check failed at ${candidatePath}; preserved quarantine at ${quarantinePath} (${reason})`);
    this.name = "ArchiveOrphanIntegrityError";
    this.candidatePath = candidatePath;
    this.quarantinePath = quarantinePath;
    this.reason = reason;
  }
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

const CANDIDATE_READ_REASON: Record<string, ArchiveOrphanRejectionReason> = {
  "not-regular": "candidate-not-regular",
  "identity-changed": "candidate-identity-changed",
  "lstat-failed": "candidate-lstat-failed",
  "open-failed": "candidate-open-failed",
  "fstat-failed": "candidate-fstat-failed",
  "read-failed": "candidate-read-failed",
};

const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/u;
const ALLOWED_METADATA_KEYS = new Set(["type", "id", "parentId", "timestamp", "name"]);

export async function inspectArchiveOrphan(
  record: ArchivedSessionRecord,
  candidatePath: string,
): Promise<ArchiveOrphanInspection> {
  const candidateResult = await readSnapshotForInspection(candidatePath);
  if (candidateResult.status === "unavailable") {
    if (candidateResult.reason === "missing") return { status: "absent", candidatePath };
    return {
      status: "rejected",
      candidatePath,
      reason: candidateReadRejectionReason(candidateResult.reason),
      ...(candidateResult.error === undefined ? {} : { error: candidateResult.error }),
    };
  }

  const metadataResult = parseCandidateMetadata(candidateResult.snapshot.bytes);
  if (metadataResult.status === "rejected") {
    return {
      status: "rejected",
      candidatePath,
      reason: metadataResult.reason,
      ...(metadataResult.error === undefined ? {} : { error: metadataResult.error }),
    };
  }

  const archivePath = record.archivePath;
  if (archivePath === undefined || archivePath.length === 0) {
    return { status: "rejected", candidatePath, reason: "archive-missing" };
  }

  const archiveResult = await readSnapshotForInspection(archivePath);
  if (archiveResult.status === "unavailable") {
    return {
      status: "rejected",
      candidatePath,
      reason: archiveResult.reason === "missing" ? "archive-missing" : "archive-unreadable",
      ...(archiveResult.error === undefined ? {} : { error: archiveResult.error }),
    };
  }

  const archiveBinding = inspectArchiveBinding(record, metadataResult.metadata, archiveResult.snapshot.bytes);
  if (archiveBinding !== undefined) return { status: "rejected", candidatePath, reason: archiveBinding.reason, ...(archiveBinding.error === undefined ? {} : { error: archiveBinding.error }) };

  if (
    record.originalPath === undefined ||
    record.originalPath.length === 0 ||
    !isAbsolute(record.originalPath) ||
    resolve(candidatePath) !== record.originalPath
  ) {
    return { status: "rejected", candidatePath, reason: "record-original-path-mismatch" };
  }

  return {
    status: "match",
    candidate: {
      sessionId: record.sessionId,
      originalPath: record.originalPath,
      archivePath,
      metadata: metadataResult.metadata,
      file: candidateResult.snapshot,
    },
  };
}

export async function quarantineArchiveOrphan(
  candidate: ArchiveOrphanCandidate,
  orphanDirectory: string,
): Promise<QuarantinedArchiveOrphan> {
  await mkdir(orphanDirectory, { recursive: true });
  await syncSessionDirectory(dirname(orphanDirectory));

  const attemptDirectory = await createAttemptDirectory(orphanDirectory, candidate.sessionId, candidate.file.sha256);
  await syncSessionDirectory(orphanDirectory);
  const quarantinePath = join(attemptDirectory, "session-info.jsonl");

  let published: SessionFileSnapshot;
  try {
    published = await publishSessionFile(candidate.file, quarantinePath);
  } catch (error: unknown) {
    throw translatePublicationIntegrityError(candidate.file.path, quarantinePath, error);
  }

  let copied: SessionFileSnapshot;
  try {
    const copiedResult = await readSessionFileSnapshot(quarantinePath);
    if (copiedResult.status !== "read") {
      if (copiedResult.reason === "missing" || copiedResult.reason === "not-regular" || copiedResult.reason === "identity-changed") {
        throw new ArchiveOrphanIntegrityError(candidate.file.path, quarantinePath, "quarantine-bytes-mismatch");
      }
      if (copiedResult.error instanceof Error) throw copiedResult.error;
      throw new Error(`Unable to verify quarantine file: ${copiedResult.reason}`);
    }
    copied = copiedResult.snapshot;
  } catch (error: unknown) {
    if (error instanceof SessionFileIntegrityError) {
      throw new ArchiveOrphanIntegrityError(candidate.file.path, quarantinePath, "quarantine-bytes-mismatch");
    }
    throw error;
  }
  if (
    published.byteLength !== candidate.file.byteLength ||
    published.sha256 !== candidate.file.sha256 ||
    copied.byteLength !== candidate.file.byteLength ||
    copied.sha256 !== candidate.file.sha256
  ) {
    throw new ArchiveOrphanIntegrityError(candidate.file.path, quarantinePath, "quarantine-bytes-mismatch");
  }

  try {
    await removeVerifiedSessionFile(candidate.file);
  } catch (error: unknown) {
    if (isSourceIdentityError(error)) {
      throw new ArchiveOrphanIntegrityError(candidate.file.path, quarantinePath, "candidate-identity-changed");
    }
    throw error;
  }

  await syncSessionDirectory(dirname(candidate.file.path));
  await syncSessionDirectory(attemptDirectory);

  return {
    sessionId: candidate.sessionId,
    originalPath: candidate.originalPath,
    quarantinePath,
    byteLength: candidate.file.byteLength,
    sha256: candidate.file.sha256,
  };
}

async function createAttemptDirectory(
  orphanDirectory: string,
  sessionId: string,
  sha256: string,
): Promise<string> {
  const safeId = safeArchiveOrphanId(sessionId);
  for (let suffix = 1; ; suffix += 1) {
    const attemptDirectory = join(orphanDirectory, `${safeId}-${sha256}-${String(suffix)}`);
    try {
      await mkdir(attemptDirectory);
      return attemptDirectory;
    } catch (error: unknown) {
      if (!isNodeErrorWithCode(error, "EEXIST")) throw error;
    }
  }
}

function parseCandidateMetadata(bytes: Buffer):
  | { status: "match"; metadata: ArchiveOrphanMetadata }
  | { status: "rejected"; reason: ArchiveOrphanRejectionReason; error?: unknown } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error: unknown) {
    return { status: "rejected", reason: "candidate-invalid-utf8", error };
  }

  if (text.includes("\r")) return { status: "rejected", reason: "candidate-has-carriage-return" };
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { status: "rejected", reason: "candidate-has-bom" };
  }
  if (bytes.at(-1) !== 0x0a || text.length === 0 || text.at(-1) !== "\n" || countOccurrences(text, "\n") !== 1) {
    return { status: "rejected", reason: "candidate-line-shape" };
  }
  const jsonText = text.slice(0, -1);
  if (jsonText.length === 0) return { status: "rejected", reason: "candidate-line-shape" };

  let value: unknown;
  try {
    value = JSON.parse(jsonText);
  } catch (error: unknown) {
    return { status: "rejected", reason: "candidate-invalid-json", error };
  }
  if (!isObject(value) || Array.isArray(value)) return { status: "rejected", reason: "candidate-not-object" };
  if (value["type"] !== "session_info") return { status: "rejected", reason: "candidate-wrong-type" };
  if (Object.keys(value).some((key) => !ALLOWED_METADATA_KEYS.has(key))) {
    return { status: "rejected", reason: "candidate-unknown-key" };
  }

  const id = value["id"];
  if (typeof id !== "string" || id.length === 0) return { status: "rejected", reason: "candidate-invalid-id" };
  const timestamp = value["timestamp"];
  if (!isIso8601Timestamp(timestamp)) return { status: "rejected", reason: "candidate-invalid-timestamp" };
  const name = value["name"];
  if (typeof name !== "string" || name.trim().length === 0) return { status: "rejected", reason: "candidate-invalid-name" };
  const parentId = value["parentId"];
  if (parentId !== null && (typeof parentId !== "string" || parentId.length === 0)) {
    return { status: "rejected", reason: "candidate-invalid-parent-id" };
  }

  return {
    status: "match",
    metadata: { type: "session_info", id, parentId, timestamp, name },
  };
}

function inspectArchiveBinding(
  record: ArchivedSessionRecord,
  metadata: ArchiveOrphanMetadata,
  bytes: Buffer,
): { reason: ArchiveOrphanRejectionReason; error?: unknown } | undefined {
  const firstLineEnd = bytes.indexOf(0x0a);
  const firstLineBytes = firstLineEnd === -1 ? bytes : bytes.subarray(0, firstLineEnd);
  let firstLine: string;
  try {
    firstLine = decodeArchiveRecord(firstLineBytes);
  } catch (error: unknown) {
    return { reason: "archive-header-invalid", error };
  }
  if (firstLine.length === 0) return { reason: "archive-header-invalid" };

  let header: unknown;
  try {
    header = JSON.parse(firstLine);
  } catch (error: unknown) {
    return { reason: "archive-header-invalid", error };
  }
  if (!isObject(header) || Array.isArray(header) || header["type"] !== "session" || typeof header["id"] !== "string") {
    return { reason: "archive-header-invalid" };
  }
  if (header["id"] !== record.sessionId) return { reason: "archive-session-id-mismatch" };

  if (metadata.parentId !== null) {
    const ids = new Set<string>([header["id"]]);
    let lineStart = firstLineEnd === -1 ? bytes.length : firstLineEnd + 1;
    while (lineStart < bytes.length) {
      const lineEnd = bytes.indexOf(0x0a, lineStart);
      const end = lineEnd === -1 ? bytes.length : lineEnd;
      const lineBytes = bytes.subarray(lineStart, end);
      if (lineBytes.length > 0) {
        try {
          const line = decodeArchiveRecord(lineBytes);
          if (line.length > 0) {
            const value: unknown = JSON.parse(line);
            if (isObject(value) && !Array.isArray(value) && typeof value["id"] === "string") ids.add(value["id"]);
          }
        } catch {
          // Later malformed records do not invalidate the archive or contribute an ID.
        }
      }
      if (lineEnd === -1) break;
      lineStart = lineEnd + 1;
    }
    if (!ids.has(metadata.parentId)) return { reason: "archive-parent-id-mismatch" };
  }
  return undefined;
}

function decodeArchiveRecord(bytes: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return text.endsWith("\r") ? text.slice(0, -1) : text;
}

async function readSnapshotForInspection(path: string): Promise<SessionFileReadResult> {
  try {
    return await readSessionFileSnapshot(path);
  } catch (error: unknown) {
    return { status: "unavailable", reason: "read-failed", error };
  }
}

function candidateReadRejectionReason(reason: string): ArchiveOrphanRejectionReason {
  return CANDIDATE_READ_REASON[reason] ?? "candidate-read-failed";
}

function translatePublicationIntegrityError(
  candidatePath: string,
  quarantinePath: string,
  error: unknown,
): unknown {
  if (error instanceof SessionFileIntegrityError) {
    return new ArchiveOrphanIntegrityError(candidatePath, quarantinePath, "quarantine-bytes-mismatch");
  }
  return error;
}

function isSourceIdentityError(error: unknown): boolean {
  return error instanceof SessionFileIntegrityError && error.reason === "source-identity-changed";
}

function isIso8601Timestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ISO_TIMESTAMP.exec(value);
  if (match === null) return false;
  const yearText = match[1];
  const monthText = match[2];
  const dayText = match[3];
  const hourText = match[4];
  const minuteText = match[5];
  const secondText = match[6];
  const offsetText = match[8];
  if (
    yearText === undefined ||
    monthText === undefined ||
    dayText === undefined ||
    hourText === undefined ||
    minuteText === undefined ||
    secondText === undefined ||
    offsetText === undefined
  ) return false;

  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (!Number.isFinite(Date.parse(value)) || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) return false;
  if (offsetText !== "Z") {
    const offsetHour = Number(offsetText.slice(1, 3));
    const offsetMinute = Number(offsetText.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  return true;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function safeArchiveOrphanId(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe === "" || safe === "." || safe === ".." ? "session" : safe;
}

function countOccurrences(value: string, character: string): number {
  let count = 0;
  for (const current of value) if (current === character) count += 1;
  return count;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNodeErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}
