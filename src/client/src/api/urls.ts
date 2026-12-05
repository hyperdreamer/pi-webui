import type { SessionRef } from "../../../shared/apiTypes";
import { resolveAppUrl } from "../appUrl";

type SessionLookup = SessionRef | string;

function sessionId(session: SessionLookup): string {
  return typeof session === "string" ? session : session.id;
}

function sessionCwd(session: SessionLookup): string | undefined {
  return typeof session === "string" ? undefined : session.cwd;
}

export function sessionLinksPath(machineId: string, sessionId: string, cwd: string): string {
  const params = new URLSearchParams({ cwd });
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId)}/links?${params.toString()}`;
}

export function sessionSkillResourcesPath(machineId: string, sessionId: string, cwd: string): string {
  const params = new URLSearchParams({ cwd });
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId)}/skill-resources?${params.toString()}`;
}

export function sessionLocatorPath(machineId: string, sessionId: string, cwd: string): string {
  const params = new URLSearchParams({ cwd });
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId)}/locator?${params.toString()}`;
}

export function sessionArtifactPath(
  machineId: string,
  sessionId: string,
  path: string,
  options?: { cwd: string; mode?: "read" | "probe"; maxBytes?: number },
): string {
  const params = new URLSearchParams({ cwd: options?.cwd ?? "", path });
  if (options?.mode !== undefined) params.set("mode", options.mode);
  if (options?.maxBytes !== undefined) params.set("maxBytes", String(options.maxBytes));
  return `api/machines/${encodeURIComponent(machineId)}/session-artifacts/${encodeURIComponent(sessionId)}?${params.toString()}`;
}

export function machineGitDiffPath(machineId: string, projectId: string, workspaceId: string, options?: { path?: string; staged?: boolean }): string {
  const params = new URLSearchParams();
  if (options?.path !== undefined) params.set("path", options.path);
  if (options?.staged === true) params.set("staged", "true");
  const query = params.toString();
  return `api/machines/${encodeURIComponent(machineId)}/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/git/diff${query ? `?${query}` : ""}`;
}

export function messagePath(session: SessionLookup, options?: { limit?: number; before?: number }, machineId = "local"): string {
  const params = new URLSearchParams();
  const cwd = sessionCwd(session);
  if (cwd !== undefined && cwd !== "") params.set("cwd", cwd);
  if (options?.limit !== undefined) params.set("limit", String(options.limit));
  if (options?.before !== undefined) params.set("before", String(options.before));
  const query = params.toString();
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId(session))}/messages${query === "" ? "" : `?${query}`}`;
}

export function sessionHistoryPath(session: SessionLookup, machineId = "local"): string {
  const params = new URLSearchParams();
  const cwd = sessionCwd(session);
  if (cwd !== undefined && cwd !== "") params.set("cwd", cwd);
  const query = params.toString();
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId(session))}/export${query === "" ? "" : `?${query}`}`;
}

export function workspaceFileWriteUrl(projectId: string, workspaceId: string, path: string, options?: { createDirs?: boolean; overwrite?: boolean; machineId?: string }): string {
  const params = new URLSearchParams({ path });
  if (options?.createDirs === false) params.set("createDirs", "false");
  if (options?.overwrite === false) params.set("overwrite", "false");
  const prefix = `api/machines/${encodeURIComponent(options?.machineId ?? "local")}`;
  return resolveAppUrl(`${prefix}/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/file?${params.toString()}`);
}

export function workspaceImagePreviewUrl(projectId: string, workspaceId: string, path: string, options?: { modifiedAt?: string; machineId?: string }): string {
  const params = new URLSearchParams();
  params.set("path", path);
  if (options?.modifiedAt !== undefined) params.set("v", options.modifiedAt);
  const prefix = `api/machines/${encodeURIComponent(options?.machineId ?? "local")}`;
  return resolveAppUrl(`${prefix}/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/file/preview?${params.toString()}`);
}

/** Read-only preview URL for a workspace file, resolved once at the browser boundary. */
export function workspaceFileViewUrl(projectId: string, workspaceId: string, path: string, options?: { machineId?: string }): string {
  const params = new URLSearchParams({ path });
  return resolveAppUrl(`api/machines/${encodeURIComponent(options?.machineId ?? "local")}/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/file/view?${params.toString()}`);
}
