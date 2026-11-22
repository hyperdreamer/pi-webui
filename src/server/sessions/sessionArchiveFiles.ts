import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { dirname } from "node:path";
import { link, lstat, open, unlink, type FileHandle } from "node:fs/promises";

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

export type SessionFileIntegrityReason = "source-identity-changed" | "publication-bytes-mismatch";

export class SessionFileIntegrityError extends Error {
  readonly path: string;
  readonly reason: SessionFileIntegrityReason;

  constructor(path: string, reason: SessionFileIntegrityReason) {
    const message = reason === "source-identity-changed"
      ? `Session file identity changed before removal at ${path}`
      : `Session file publication integrity check failed at ${path}`;
    super(message);
    this.name = "SessionFileIntegrityError";
    this.path = path;
    this.reason = reason;
  }
}

const FILE_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const DIRECTORY_SYNC_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY;

function errno(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function identityOf(stat: { dev: bigint; ino: bigint }): SessionFileIdentity {
  return { dev: stat.dev, ino: stat.ino };
}

function sameIdentity(left: SessionFileIdentity, right: SessionFileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function unavailable(reason: SessionFileReadReason, error?: unknown): SessionFileReadResult {
  return error === undefined ? { status: "unavailable", reason } : { status: "unavailable", reason, error };
}

function hashBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function integrityError(path: string, reason: SessionFileIntegrityReason): SessionFileIntegrityError {
  return new SessionFileIntegrityError(path, reason);
}

export async function readSessionFileSnapshot(path: string): Promise<SessionFileReadResult> {
  let inspected;
  try {
    inspected = await lstat(path, { bigint: true });
  } catch (error) {
    return unavailable(errno(error) === "ENOENT" ? "missing" : "lstat-failed", error);
  }

  if (!inspected.isFile()) return unavailable("not-regular", integrityError(path, "source-identity-changed"));

  let handle: FileHandle | undefined;
  let result: SessionFileReadResult;
  try {
    try {
      handle = await open(path, FILE_READ_FLAGS);
    } catch (error) {
      if (errno(error) === "ENOENT" || errno(error) === "ELOOP" || errno(error) === "ENOTDIR") {
        result = unavailable("identity-changed", integrityError(path, "source-identity-changed"));
      } else {
        result = unavailable("open-failed", error);
      }
      return result;
    }

    let measured;
    try {
      measured = await handle.stat({ bigint: true });
    } catch (error) {
      result = unavailable("fstat-failed", error);
      return result;
    }

    const measuredIdentity = identityOf(measured);
    if (!measured.isFile() || !sameIdentity(identityOf(inspected), measuredIdentity)) {
      result = unavailable("identity-changed", integrityError(path, "source-identity-changed"));
      return result;
    }

    let bytes: Buffer;
    try {
      bytes = Buffer.from(await handle.readFile());
    } catch (error) {
      result = unavailable("read-failed", error);
      return result;
    }

    result = {
      status: "read",
      snapshot: {
        path,
        identity: measuredIdentity,
        bytes,
        byteLength: bytes.length,
        sha256: hashBytes(bytes),
      },
    };
    return result;
  } finally {
    if (handle !== undefined) await handle.close();
  }
}

function requireSnapshot(result: SessionFileReadResult): SessionFileSnapshot {
  if (result.status === "read") return result.snapshot;
  if (result.error instanceof Error) throw result.error;
  if (result.error !== undefined) throw new Error("Session file read failed", { cause: result.error });
  throw new Error(`Unable to read session file: ${result.reason}`);
}

function verifyPublishedBytes(actual: SessionFileSnapshot, expected: SessionFileSnapshot, path: string): void {
  if (actual.byteLength !== expected.byteLength || actual.sha256 !== expected.sha256) {
    throw integrityError(path, "publication-bytes-mismatch");
  }
}

function verifyPublishedIdentity(actual: SessionFileSnapshot, expected: SessionFileSnapshot, path: string): void {
  if (!sameIdentity(actual.identity, expected.identity)) {
    throw integrityError(path, "publication-bytes-mismatch");
  }
}

async function syncFile(path: string, flags: number): Promise<void> {
  const handle = await open(path, flags);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function publishSessionFile(
  snapshot: SessionFileSnapshot,
  destinationPath: string,
  onPublished?: () => void,
): Promise<SessionFileSnapshot> {
  const tempPath = `${destinationPath}.pi-webui-${randomUUID()}.tmp`;
  let ownsTemp = false;
  let handle: FileHandle | undefined;
  try {
    handle = await open(tempPath, "wx");
    ownsTemp = true;
    try {
      await handle.writeFile(snapshot.bytes);
      await handle.sync();
    } finally {
      await handle.close();
      handle = undefined;
    }

    const tempResult = await readSessionFileSnapshot(tempPath);
    const tempSnapshot = requireSnapshot(tempResult);
    if (tempSnapshot.byteLength !== snapshot.byteLength || tempSnapshot.sha256 !== snapshot.sha256) {
      throw integrityError(tempPath, "publication-bytes-mismatch");
    }

    await link(tempPath, destinationPath);
    onPublished?.();

    await unlink(tempPath);
    ownsTemp = false;

    const finalResult = await readSessionFileSnapshot(destinationPath);
    const finalSnapshot = requireSnapshot(finalResult);
    verifyPublishedBytes(finalSnapshot, snapshot, destinationPath);
    verifyPublishedIdentity(finalSnapshot, tempSnapshot, destinationPath);
    await syncFile(destinationPath, FILE_READ_FLAGS);
    await syncSessionDirectory(dirname(destinationPath));
    return finalSnapshot;
  } finally {
    if (handle !== undefined) await handle.close();
    if (ownsTemp) await unlink(tempPath);
  }
}

export async function removeVerifiedSessionFile(snapshot: SessionFileSnapshot): Promise<void> {
  let current;
  try {
    current = await lstat(snapshot.path, { bigint: true });
  } catch {
    throw integrityError(snapshot.path, "source-identity-changed");
  }
  if (!current.isFile() || !sameIdentity(identityOf(current), snapshot.identity)) {
    throw integrityError(snapshot.path, "source-identity-changed");
  }
  await unlink(snapshot.path);
}

export async function syncSessionDirectory(path: string): Promise<void> {
  await syncFile(path, DIRECTORY_SYNC_FLAGS);
}
