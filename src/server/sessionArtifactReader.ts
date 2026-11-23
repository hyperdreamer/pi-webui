import { constants, type Stats } from "node:fs";
import { createHash } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, sep } from "node:path";
import type { PiWebUiPathAccessConfig } from "../shared/apiTypes.js";
import { PathAccessRootError, PathAccessTargetNotFoundError, resolveWorkspacePathAccessTarget } from "./workspaces/pathAccessPolicy.js";

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
const DENIED_MESSAGE = "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.";
const UNSUPPORTED_MESSAGE = "This target cannot be displayed as a text graph.";
const MALFORMED_MESSAGE = "The request is malformed.";

export type SessionArtifactReadErrorCode = "denied" | "not-found" | "unsupported" | "too-large" | "malformed" | "unavailable";

export class SessionArtifactReadError extends Error {
  readonly code: SessionArtifactReadErrorCode;

  constructor(code: SessionArtifactReadErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "SessionArtifactReadError";
    this.code = code;
  }
}

export class AbortedError extends Error {
  constructor() {
    super("The artifact read was aborted");
    this.name = "AbortedError";
  }
}

export interface SessionArtifactResponse {
  path: string;
  content: string;
  size: number;
  modifiedAt: string;
  sha256: string;
  mediaType?: string;
  truncated: boolean;
}

export interface SessionArtifactErrorResponse {
  error: {
    code: "denied" | "not-found" | "unsupported" | "too-large" | "malformed" | "session-mismatch" | "unavailable";
    message: string;
    status?: number;
  };
}

export interface ArtifactReadHandle {
  readonly fd?: number;
  stat(): Promise<Pick<Stats, "dev" | "ino" | "size" | "mtime" | "mtimeMs" | "ctimeMs" | "isFile">>;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

export async function readExactSessionArtifact(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
  signal?: AbortSignal,
): Promise<SessionArtifactResponse> {
  return readSessionArtifact(cwd, path, pathAccess, undefined, signal);
}

export async function readSessionArtifactPrefix(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<SessionArtifactResponse> {
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_ARTIFACT_BYTES) {
    throw new SessionArtifactReadError("malformed", MALFORMED_MESSAGE);
  }
  return readSessionArtifact(cwd, path, pathAccess, maxBytes, signal);
}

export async function readFileBytes(handle: ArtifactReadHandle, byteLength: number, signal?: AbortSignal): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(byteLength);
  let offset = 0;
  while (offset < byteLength) {
    throwIfArtifactReadAborted(signal);
    const result = await handle.read(buffer, offset, byteLength - offset, offset);
    throwIfArtifactReadAborted(signal);
    if (result.bytesRead <= 0) break;
    offset += result.bytesRead;
  }
  return buffer.subarray(0, offset);
}

export async function readWithInjectedOpen(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
  signal: AbortSignal | undefined,
  handle: ArtifactReadHandle,
): Promise<SessionArtifactResponse> {
  return readSessionArtifact(cwd, path, pathAccess, undefined, signal, () => Promise.resolve(handle));
}

export function throwIfArtifactReadAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new AbortedError();
}

async function readSessionArtifact(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
  maxBytes: number | undefined,
  signal: AbortSignal | undefined,
  openFile: (target: string, flags: number) => Promise<ArtifactReadHandle> = (target, flags) => open(target, flags),
): Promise<SessionArtifactResponse> {
  if (path.includes("\u0000")) throw new SessionArtifactReadError("malformed", MALFORMED_MESSAGE);
  throwIfArtifactReadAborted(signal);
  const resolved = await resolveArtifactTarget(cwd, path, pathAccess);
  throwIfArtifactReadAborted(signal);

  const fileStats = await stat(resolved.target);
  throwIfArtifactReadAborted(signal);
  if (!fileStats.isFile()) {
    throw new SessionArtifactReadError("unsupported", "The target is not a regular file.");
  }
  if (maxBytes === undefined && fileStats.size > MAX_ARTIFACT_BYTES) {
    throw new SessionArtifactReadError("too-large", "The target is too large to display.");
  }

  throwIfArtifactReadAborted(signal);
  const handle = await openFile(resolved.target, process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    throwIfArtifactReadAborted(signal);
    const openedStats = await handle.stat();
    throwIfArtifactReadAborted(signal);
    if (!openedStats.isFile() || !sameFileIdentity(fileStats, openedStats)) {
      throw new SessionArtifactReadError("denied", DENIED_MESSAGE);
    }
    if (maxBytes === undefined && openedStats.size > MAX_ARTIFACT_BYTES) {
      throw new SessionArtifactReadError("too-large", "The target is too large to display.");
    }
    await verifyOpenedDescriptor(resolved.root, handle, signal);
    const byteLength = maxBytes === undefined ? openedStats.size : Math.min(openedStats.size, maxBytes);
    const bytes = await readFileBytes(handle, byteLength, signal);
    throwIfArtifactReadAborted(signal);
    const afterRead = await handle.stat();
    throwIfArtifactReadAborted(signal);
    if (!afterRead.isFile() || !sameFileIdentity(openedStats, afterRead) || afterRead.size !== openedStats.size
      || afterRead.mtimeMs !== openedStats.mtimeMs || afterRead.ctimeMs !== openedStats.ctimeMs || bytes.length !== byteLength) {
      throw new SessionArtifactReadError("unavailable", "The target changed while it was being read.");
    }
    if (bytes.includes(0)) throw new SessionArtifactReadError("unsupported", UNSUPPORTED_MESSAGE);
    const acceptedBytes = maxBytes !== undefined && openedStats.size > maxBytes ? trimIncompleteUtf8Suffix(bytes) : bytes;
    throwIfArtifactReadAborted(signal);
    const content = decodeText(acceptedBytes);
    throwIfArtifactReadAborted(signal);
    const sha256 = createHash("sha256").update(acceptedBytes).digest("hex");
    throwIfArtifactReadAborted(signal);
    return {
      path: resolved.displayPath,
      content,
      size: acceptedBytes.byteLength,
      modifiedAt: openedStats.mtime.toISOString(),
      sha256,
      mediaType: mediaTypeForPath(resolved.displayPath),
      truncated: maxBytes !== undefined && openedStats.size > maxBytes,
    };
  } finally {
    await handle.close();
  }
}

async function resolveArtifactTarget(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
) {
  try {
    return await resolveWorkspacePathAccessTarget(cwd, path, pathAccess);
  } catch (error) {
    if (error instanceof PathAccessRootError || error instanceof PathAccessTargetNotFoundError) throw error;
    throw new SessionArtifactReadError("denied", DENIED_MESSAGE);
  }
}

async function verifyOpenedDescriptor(root: string, handle: ArtifactReadHandle, signal: AbortSignal | undefined): Promise<void> {
  if (process.platform !== "linux" || handle.fd === undefined) return;
  let openedPath: string;
  try {
    openedPath = await realpath(`/proc/self/fd/${String(handle.fd)}`);
  } catch {
    throw new SessionArtifactReadError("denied", DENIED_MESSAGE);
  }
  throwIfArtifactReadAborted(signal);
  const relativePath = relative(root, openedPath);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new SessionArtifactReadError("denied", DENIED_MESSAGE);
  }
}

function sameFileIdentity(before: Pick<Stats, "dev" | "ino">, after: Pick<Stats, "dev" | "ino">): boolean {
  const values = [before.dev, before.ino, after.dev, after.ino];
  return values.every((value) => Number.isSafeInteger(value) && value >= 0)
    && before.ino > 0
    && before.dev === after.dev
    && before.ino === after.ino;
}

function trimIncompleteUtf8Suffix(bytes: Buffer): Buffer {
  let sequenceStart = bytes.length - 1;
  while (sequenceStart >= 0 && isUtf8ContinuationByte(bytes[sequenceStart] ?? 0)) sequenceStart -= 1;
  if (sequenceStart < 0) return bytes;
  const expectedLength = utf8SequenceLength(bytes[sequenceStart] ?? 0);
  if (expectedLength === undefined || expectedLength <= bytes.length - sequenceStart) return bytes;
  return bytes.subarray(0, sequenceStart);
}

function isUtf8ContinuationByte(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

function utf8SequenceLength(byte: number): number | undefined {
  if (byte >= 0xc2 && byte <= 0xdf) return 2;
  if (byte >= 0xe0 && byte <= 0xef) return 3;
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  return undefined;
}

function decodeText(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SessionArtifactReadError("unsupported", UNSUPPORTED_MESSAGE);
  }
}

function mediaTypeForPath(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".md" || extension === ".markdown") return "text/markdown";
  if (extension === ".json" || extension === ".jsonl") return "application/json";
  return "text/plain";
}

export { DENIED_MESSAGE, MALFORMED_MESSAGE, MAX_ARTIFACT_BYTES, UNSUPPORTED_MESSAGE };
