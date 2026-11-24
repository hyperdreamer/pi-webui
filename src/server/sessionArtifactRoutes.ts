import type { FastifyInstance, FastifyReply } from "fastify";
import type { SessionLocatorResponse } from "../shared/apiTypes.js";
import { SESSION_REORDER_CWD_MAX_LENGTH, SESSION_REORDER_SESSION_ID_MAX_LENGTH } from "../shared/apiTypes.js";
import { createReplyDisconnectScope } from "./http/replyDisconnect.js";
import { SessionDaemonClient } from "../sessiond/sessionDaemonClient.js";
import type { SessionProxyDaemon } from "./sessiond/sessionProxyRoutes.js";
import { normalizeRequestCwd } from "./workingDirectory.js";
import type { ProjectService } from "./projects/projectService.js";
import type { WorkspaceService } from "./workspaces/workspaceService.js";
import { pathAccessForCwd } from "./workspaces/effectivePathAccess.js";
import { PathAccessRootError, PathAccessTargetNotFoundError } from "./workspaces/pathAccessPolicy.js";
import {
  AbortedError,
  DENIED_MESSAGE,
  MALFORMED_MESSAGE,
  SessionArtifactReadError,
  readExactSessionArtifact,
  readSessionArtifactPrefix,
} from "./sessionArtifactReader.js";
import type { PiWebUiConfigService } from "./configRoutes.js";
import type { SessionArtifactErrorResponse } from "./sessionArtifactReader.js";

const NOT_FOUND_MESSAGE = "The linked file was not found.";
const SESSION_NOT_FOUND_MESSAGE = "The session was not found.";
const SESSION_MISMATCH_MESSAGE = "This link belongs to a session that is no longer selected.";
const UNAVAILABLE_MESSAGE = "The session or file service is unavailable.";
const MAX_PATH_LENGTH = 32 * 1024;

type ReadExact = typeof readExactSessionArtifact;
type ReadPrefix = typeof readSessionArtifactPrefix;
type PathAccessLookup = typeof pathAccessForCwd;

export interface SessionArtifactRouteOptions {
  pathAccessForCwd?: PathAccessLookup;
  readExact?: ReadExact;
  readPrefix?: ReadPrefix;
}

type SessionArtifactQuery =
  | { cwd: string; path: string; mode: "read" }
  | { cwd: string; path: string; mode: "probe"; maxBytes: number };

type SessionArtifactRouteError = SessionArtifactErrorResponse["error"] & { status: number };

export function registerSessionArtifactRoutes(
  app: FastifyInstance,
  projects: ProjectService,
  workspaces: WorkspaceService,
  daemon: SessionProxyDaemon = new SessionDaemonClient(),
  config: Pick<PiWebUiConfigService, "read"> | undefined,
  prefix: string | readonly string[] = "/api",
  options: SessionArtifactRouteOptions = {},
): void {
  const lookupPathAccess = options.pathAccessForCwd ?? pathAccessForCwd;
  const readExact = options.readExact ?? readExactSessionArtifact;
  const readPrefix = options.readPrefix ?? readSessionArtifactPrefix;
  const prefixes = typeof prefix === "string" ? [prefix] : prefix;

  for (const routePrefix of prefixes) {
    app.get<{ Params: { sessionId: string } }>(`${routePrefix}/session-artifacts/:sessionId`, async (request, reply) => {
      const disconnect = createReplyDisconnectScope(reply);
      try {
        const query = parseSessionArtifactQuery(request.url, request.params.sessionId);
        if (isDisconnected(disconnect.signal, reply)) return await reply;

        const locator = await locateSession(daemon, request.params.sessionId, query.cwd, disconnect.signal);
        if (isDisconnected(disconnect.signal, reply)) return await reply;

        const pathAccess = await lookupPathAccess(locator.cwd, projects, workspaces, config);
        if (isDisconnected(disconnect.signal, reply)) return await reply;

        const artifact = query.mode === "probe"
          ? await readPrefix(locator.cwd, query.path, pathAccess, query.maxBytes, disconnect.signal)
          : await readExact(locator.cwd, query.path, pathAccess, disconnect.signal);
        if (isDisconnected(disconnect.signal, reply)) return await reply;
        return await reply.code(200).send(artifact);
      } catch (error) {
        if (error instanceof AbortedError || isDisconnected(disconnect.signal, reply)) return await reply;
        const mapped = mapArtifactRouteError(error);
        return await reply.code(mapped.status).send({ error: { code: mapped.code, message: mapped.message } });
      } finally {
        disconnect.dispose();
      }
    });
  }
}

async function locateSession(
  daemon: SessionProxyDaemon,
  sessionId: string,
  cwd: string,
  signal: AbortSignal,
): Promise<SessionLocatorResponse> {
  let response: { statusCode: number; headers: Record<string, string>; body: string };
  try {
    const query = new URLSearchParams({ cwd });
    response = await daemon.request("GET", `/sessions/${encodeURIComponent(sessionId)}/locator?${query.toString()}`, undefined, signal);
  } catch (error) {
    if (error instanceof AbortedError || signal.aborted) throw error;
    throw new SessionArtifactRouteFailure("unavailable", UNAVAILABLE_MESSAGE, 502);
  }

  if (response.statusCode === 404) throw new SessionArtifactRouteFailure("not-found", SESSION_NOT_FOUND_MESSAGE, 404);
  if (response.statusCode === 409) throw new SessionArtifactRouteFailure("session-mismatch", SESSION_MISMATCH_MESSAGE, 409);
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new SessionArtifactRouteFailure("unavailable", UNAVAILABLE_MESSAGE, 502);
  }

  let value: unknown;
  try {
    value = JSON.parse(response.body);
  } catch {
    throw new SessionArtifactRouteFailure("unavailable", UNAVAILABLE_MESSAGE, 502);
  }
  if (!isSessionLocatorResponse(value)) throw new SessionArtifactRouteFailure("unavailable", UNAVAILABLE_MESSAGE, 502);
  if (value.sessionId !== sessionId) throw new SessionArtifactRouteFailure("session-mismatch", SESSION_MISMATCH_MESSAGE, 409);
  return value;
}

function parseSessionArtifactQuery(rawUrl: string, sessionId: string): SessionArtifactQuery {
  requireBoundedString(sessionId, SESSION_REORDER_SESSION_ID_MAX_LENGTH);
  const url = new URL(rawUrl, "http://pi-webui.invalid");
  const values = new Map<string, string>();
  const allowed = new Set(["cwd", "path", "mode", "maxBytes"]);
  for (const [key, value] of url.searchParams) {
    if (!allowed.has(key) || values.has(key) || value === "") throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
    values.set(key, value);
  }

  const cwdValue = values.get("cwd");
  const path = values.get("path");
  if (cwdValue === undefined || path === undefined || path.includes("\u0000")) {
    throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
  }
  if (cwdValue.length > SESSION_REORDER_CWD_MAX_LENGTH || path.length > MAX_PATH_LENGTH) {
    throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
  }
  let cwd: string;
  try {
    cwd = normalizeRequestCwd(cwdValue);
  } catch {
    throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
  }
  const modeValue = values.get("mode") ?? "read";
  if (modeValue !== "read" && modeValue !== "probe") throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);

  const maxBytesValue = values.get("maxBytes");
  if (modeValue === "read" && maxBytesValue !== undefined) throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
  if (modeValue === "probe" && maxBytesValue === undefined) throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);

  let maxBytes: number | undefined;
  if (maxBytesValue !== undefined) {
    if (!/^\d+$/.test(maxBytesValue)) throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
    maxBytes = Number(maxBytesValue);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024) {
      throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
    }
  }
  if (modeValue === "probe") {
    if (maxBytes === undefined) throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
    return { cwd, path, mode: "probe", maxBytes };
  }
  return { cwd, path, mode: "read" };
}

function mapArtifactRouteError(error: unknown): SessionArtifactRouteError {
  if (error instanceof SessionArtifactRouteFailure) return error;
  if (error instanceof SessionArtifactReadError) {
    switch (error.code) {
      case "denied": return { code: "denied", message: DENIED_MESSAGE, status: 403 };
      case "not-found": return { code: "not-found", message: NOT_FOUND_MESSAGE, status: 404 };
      case "unsupported": return { code: "unsupported", message: "This target cannot be displayed as a text graph.", status: 415 };
      case "too-large": return { code: "too-large", message: "The linked file is larger than the 2 MiB readable limit.", status: 413 };
      case "malformed": return { code: "malformed", message: MALFORMED_MESSAGE, status: 400 };
      case "unavailable": return { code: "unavailable", message: UNAVAILABLE_MESSAGE, status: 500 };
    }
  }
  if (error instanceof PathAccessRootError) {
    return { code: "unavailable", message: UNAVAILABLE_MESSAGE, status: 500 };
  }
  if (error instanceof PathAccessTargetNotFoundError || isNodeError(error, "ENOENT") || isNodeError(error, "ENOTDIR")) {
    return { code: "not-found", message: NOT_FOUND_MESSAGE, status: 404 };
  }
  if (isNodeError(error, "EACCES") || isNodeError(error, "EPERM")) {
    return { code: "denied", message: DENIED_MESSAGE, status: 403 };
  }
  return { code: "unavailable", message: UNAVAILABLE_MESSAGE, status: 500 };
}

class SessionArtifactRouteFailure extends Error implements SessionArtifactRouteError {
  readonly code: SessionArtifactRouteError["code"];
  readonly status: number;

  constructor(code: SessionArtifactRouteError["code"], message: string, status: number) {
    super(message);
    this.name = "SessionArtifactRouteFailure";
    this.code = code;
    this.status = status;
  }
}

function isSessionLocatorResponse(value: unknown): value is SessionLocatorResponse {
  if (!isRecord(value)) return false;
  return value["contractVersion"] === 1 && typeof value["sessionId"] === "string" && typeof value["cwd"] === "string" && value["cwd"] !== "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requireBoundedString(value: unknown, maxLength: number): string {
  if (typeof value !== "string" || value === "" || value.includes("\u0000") || value.length > maxLength) {
    throw new SessionArtifactRouteFailure("malformed", MALFORMED_MESSAGE, 400);
  }
  return value;
}

function isDisconnected(signal: AbortSignal, reply: FastifyReply): boolean {
  return signal.aborted || reply.raw.destroyed;
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
