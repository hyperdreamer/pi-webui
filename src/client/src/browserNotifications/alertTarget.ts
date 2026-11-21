import type { Project, SessionInfo, Workspace } from "../../../shared/apiTypes.js";
import type { BrowserAlertSessionIdentity } from "./completionCandidates.js";

export type BrowserAlertTargetFailure =
  | "machine-unavailable"
  | "workspace-missing"
  | "session-missing";

export type ResolveAlertTargetResult =
  | {
      readonly ok: true;
      readonly machineId: string;
      readonly projectId: string;
      readonly workspaceId: string;
      readonly sessionId: string;
    }
  | { readonly ok: false; readonly reason: BrowserAlertTargetFailure };

export interface BrowserAlertTargetCatalog {
  prepareMachine(machineId: string): Promise<boolean>;
  projects(machineId: string): readonly Project[];
  workspaces(machineId: string, projectId: string): readonly Workspace[] | undefined;
  loadWorkspaces(machineId: string, projectId: string): Promise<readonly Workspace[]>;
  loadSessions(machineId: string, workspacePath: string): Promise<readonly SessionInfo[]>;
}

export async function resolveAlertTarget(
  identity: BrowserAlertSessionIdentity,
  catalog: BrowserAlertTargetCatalog,
): Promise<ResolveAlertTargetResult> {
  let projects: readonly Project[];
  try {
    if (!(await catalog.prepareMachine(identity.machineId))) {
      return { ok: false, reason: "machine-unavailable" };
    }
    projects = catalog.projects(identity.machineId);
  } catch {
    return { ok: false, reason: "machine-unavailable" };
  }

  let match: { project: Project; workspace: Workspace } | undefined;
  for (const project of projects) {
    let workspaces: readonly Workspace[] | undefined;
    try {
      workspaces = catalog.workspaces(identity.machineId, project.id);
      workspaces ??= await catalog.loadWorkspaces(identity.machineId, project.id);
    } catch {
      continue;
    }

    const workspace = workspaces.find(
      (candidate) =>
        candidate.projectId === project.id && candidate.path === identity.workspacePath,
    );
    if (workspace !== undefined) {
      match = { project, workspace };
      break;
    }
  }

  if (match === undefined) {
    return { ok: false, reason: "workspace-missing" };
  }

  let sessions: readonly SessionInfo[];
  try {
    sessions = await catalog.loadSessions(identity.machineId, match.workspace.path);
  } catch {
    return { ok: false, reason: "session-missing" };
  }

  const matchedSession = sessions.find(
    (candidate) =>
      candidate.id === identity.sessionId && candidate.cwd === identity.workspacePath,
  );
  if (matchedSession === undefined) {
    return { ok: false, reason: "session-missing" };
  }

  return {
    ok: true,
    machineId: identity.machineId,
    projectId: match.project.id,
    workspaceId: match.workspace.id,
    sessionId: matchedSession.id,
  };
}
