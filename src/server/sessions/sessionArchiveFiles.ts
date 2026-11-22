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

interface FailureState {
  failed: boolean;
  error?: unknown;
}

function recordFailure(state: FailureState, error: unknown): void {
  if (!state.failed) {
    state.failed = true;
    state.error = error;
  }
}

function throwFailure(state: FailureState): void {
  if (state.failed) throw state.error;
}

async function closeCapturingFailure(handle: FileHandle, state: FailureState): Promise<void> {
  try {
    await handle.close();
  } catch (error) {
    recordFailure(state, error);
  }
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
  let result: SessionFileReadResult | undefined;
  const failure: FailureState = { failed: false };
  try {
    try {
      handle = await open(path, FILE_READ_FLAGS);
    } catch (error) {
      if (errno(error) === "ENOENT" || errno(error) === "ELOOP" || errno(error) === "ENOTDIR") {
        result = unavailable("identity-changed", integrityError(path, "source-identity-changed"));
      } else {
        result = unavailable("open-failed", error);
      }
    }

    if (result === undefined) {
      const openedHandle = handle;
      if (openedHandle === undefined) throw new Error(`Session file handle was not opened: ${path}`);

      let measured;
      try {
        measured = await openedHandle.stat({ bigint: true });
      } catch (error) {
        result = unavailable("fstat-failed", error);
      }

      if (result === undefined) {
        if (measured === undefined) throw new Error(`Session file descriptor was not measured: ${path}`);
        const measuredIdentity = identityOf(measured);
        if (!measured.isFile() || !sameIdentity(identityOf(inspected), measuredIdentity)) {
          result = unavailable("identity-changed", integrityError(path, "source-identity-changed"));
        } else {
          let bytes: Buffer | undefined;
          try {
            bytes = Buffer.from(await openedHandle.readFile());
          } catch (error) {
            result = unavailable("read-failed", error);
          }

          if (result === undefined) {
            if (bytes === undefined) throw new Error(`Session file bytes were not read: ${path}`);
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
          }
        }
      }
    }
  } catch (error) {
    recordFailure(failure, error);
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch (error) {
        if (!failure.failed && !(result?.status === "unavailable" && result.error !== undefined)) {
          recordFailure(failure, error);
        }
      }
    }
  }

  throwFailure(failure);
  if (result === undefined) throw new Error(`Unable to read session file: ${path}`);
  return result;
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
  const failure: FailureState = { failed: false };
  try {
    await handle.sync();
  } catch (error) {
    recordFailure(failure, error);
  }
  await closeCapturingFailure(handle, failure);
  throwFailure(failure);
}

export async function publishSessionFile(
  snapshot: SessionFileSnapshot,
  destinationPath: string,
  onPublished?: () => void,
): Promise<SessionFileSnapshot> {
  const tempPath = `${destinationPath}.pi-webui-${randomUUID()}.tmp`;
  let ownsTemp = false;
  let publishedSnapshot: SessionFileSnapshot | undefined;
  const failure: FailureState = { failed: false };
  try {
    const tempHandle = await open(tempPath, "wx");
    ownsTemp = true;
    try {
      await tempHandle.writeFile(snapshot.bytes);
      await tempHandle.sync();
    } catch (error) {
      recordFailure(failure, error);
    }
    await closeCapturingFailure(tempHandle, failure);
    throwFailure(failure);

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
    publishedSnapshot = requireSnapshot(finalResult);
    verifyPublishedBytes(publishedSnapshot, snapshot, destinationPath);
    verifyPublishedIdentity(publishedSnapshot, tempSnapshot, destinationPath);
    await syncFile(destinationPath, FILE_READ_FLAGS);
    await syncSessionDirectory(dirname(destinationPath));
  } catch (error) {
    recordFailure(failure, error);
  } finally {
    if (ownsTemp) {
      try {
        await unlink(tempPath);
        ownsTemp = false;
      } catch (error) {
        recordFailure(failure, error);
      }
    }
  }

  throwFailure(failure);
  if (publishedSnapshot === undefined) throw new Error(`Unable to publish session file: ${destinationPath}`);
  return publishedSnapshot;
}

export async function removeVerifiedSessionFile(snapshot: SessionFileSnapshot): Promise<void> {
  let current;
  try {
    current = await lstat(snapshot.path, { bigint: true });
  } catch (error) {
    if (errno(error) === "ENOENT") throw integrityError(snapshot.path, "source-identity-changed");
    throw error;
  }
  if (!current.isFile() || !sameIdentity(identityOf(current), snapshot.identity)) {
    throw integrityError(snapshot.path, "source-identity-changed");
  }
  await unlink(snapshot.path);
}

export async function syncSessionDirectory(path: string): Promise<void> {
  await syncFile(path, DIRECTORY_SYNC_FLAGS);
}
