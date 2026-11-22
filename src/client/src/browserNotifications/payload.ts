import {
  browserCompletionIdentity,
  type BrowserCompletionIdentity,
} from "./completionCandidates";

export interface BrowserNotificationNames {
  readonly sessionName: string | undefined;
  readonly projectName: string | undefined;
}

export interface BrowserNotificationPayload {
  readonly title: string;
  readonly body: "Session is idle";
  readonly tag: string;
  readonly renotify: false;
}

export function formatBrowserNotificationPayload(
  identity: BrowserCompletionIdentity,
  names: BrowserNotificationNames,
): BrowserNotificationPayload {
  const sessionName = displayName(names.sessionName)
    ?? displayName(`Session ${shortSessionId(identity.sessionId)}`)
    ?? "Session";
  const projectName = displayName(names.projectName)
    ?? displayName(workspaceProjectName(identity.workspacePath))
    ?? "Project";
  return {
    title: `${sessionName} — ${projectName}`,
    body: "Session is idle",
    tag: `pi-webui:browser-notifications:${browserCompletionIdentity(identity)}`,
    renotify: false,
  };
}

function displayName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().replace(/[\r\n\t]+/g, " ");
  return normalized.length === 0 ? undefined : normalized;
}

function shortSessionId(sessionId: string): string {
  return Array.from(sessionId).slice(0, 8).join("");
}

function workspaceProjectName(workspacePath: string): string {
  const trimmed = workspacePath.replace(/[\\/]+$/, "");
  if (trimmed.length === 0 || /^[A-Za-z]:$/.test(trimmed)) return "Project";
  const separator = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const basename = separator >= 0 ? trimmed.slice(separator + 1) : trimmed;
  return basename.length === 0 || /^[A-Za-z]:$/.test(basename) ? "Project" : basename;
}
