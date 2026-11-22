import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { extname } from "node:path";
import type { PiWebUiPathAccessConfig } from "../shared/apiTypes.js";
import { PathAccessRootError, PathAccessTargetNotFoundError, resolveWorkspacePathAccessTarget } from "./workspaces/pathAccessPolicy.js";

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
const DENIED_MESSAGE = "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.";
const UNSUPPORTED_MESSAGE = "This target cannot be displayed as a text graph.";
const MALFORMED_MESSAGE = "The request is malformed.";

export type SessionArtifactReadErrorCode = "denied" | "not-found" | "unsupported" | "too-large" | "malformed";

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
  openFile: (target: string) => Promise<ArtifactReadHandle> = (target) => open(target, "r"),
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

  const byteLength = maxBytes === undefined ? fileStats.size : Math.min(fileStats.size, maxBytes);
  throwIfArtifactReadAborted(signal);
  const handle = await openFile(resolved.target);
  try {
    throwIfArtifactReadAborted(signal);
    const bytes = await readFileBytes(handle, byteLength, signal);
    throwIfArtifactReadAborted(signal);
    if (bytes.includes(0)) throw new SessionArtifactReadError("unsupported", UNSUPPORTED_MESSAGE);
    const content = decodeText(bytes);
    throwIfArtifactReadAborted(signal);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    throwIfArtifactReadAborted(signal);
    return {
      path: resolved.displayPath,
      content,
      size: bytes.byteLength,
      modifiedAt: fileStats.mtime.toISOString(),
      sha256,
      mediaType: mediaTypeForPath(resolved.displayPath),
      truncated: maxBytes !== undefined && fileStats.size > maxBytes,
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
