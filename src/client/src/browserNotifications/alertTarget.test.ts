import { describe, expect, it, vi } from "vitest";
import type { Project, SessionInfo, Workspace } from "../../../shared/apiTypes.js";
import {
  resolveAlertTarget,
  type BrowserAlertTargetCatalog,
} from "./alertTarget.js";

function project(id: string, path = `/projects/${id}`): Project {
  return {
    id,
    name: id,
    path,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function workspace(id: string, projectId: string, path: string): Workspace {
  return {
    id,
    projectId,
    path,
    label: id,
    isMain: true,
    isGitRepo: false,
    isGitWorktree: false,
  };
}

function session(id: string, cwd: string): SessionInfo {
  return {
    id,
    cwd,
    path: `${cwd}/${id}.jsonl`,
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
    firstMessage: "first",
  };
}

function catalog(overrides: Partial<BrowserAlertTargetCatalog> = {}): BrowserAlertTargetCatalog {
  return {
    prepareMachine: vi.fn(() => Promise.resolve(true)),
    projects: vi.fn(() => [project("project-a")]),
    workspaces: vi.fn(() => [workspace("workspace-a", "project-a", "/repo")]),
    loadWorkspaces: vi.fn(() => Promise.resolve([])),
    loadSessions: vi.fn(() => Promise.resolve([session("session-1", "/repo")])),
    ...overrides,
  };
}

describe("resolveAlertTarget", () => {
  it("resolve_selected_machine_target", async () => {
    const loadSessions = vi.fn(() => Promise.resolve([session("session-1", "/repo")]));
    const prepareMachine = vi.fn(() => Promise.resolve(true));
    const targetCatalog = catalog({ prepareMachine, loadSessions });

    await expect(
      resolveAlertTarget(
        { machineId: "local", sessionId: "session-1", workspacePath: "/repo" },
        targetCatalog,
      ),
    ).resolves.toEqual({
      ok: true,
      machineId: "local",
      projectId: "project-a",
      workspaceId: "workspace-a",
      sessionId: "session-1",
    });
    expect(prepareMachine).toHaveBeenCalledWith("local");
    expect(loadSessions).toHaveBeenCalledWith("local", "/repo");
  });

  it("resolve_nonselected_machine_loads_catalogs_in_order", async () => {
    const events: string[] = [];
    const projectA = project("project-a");
    const projectB = project("project-b");
    const projectC = project("project-c");
    let resolvePreparation!: (prepared: boolean) => void;
    const preparation = new Promise<boolean>((resolve) => {
      resolvePreparation = resolve;
    });
    const projects = vi.fn(() => {
      events.push("projects:remote");
      return [projectA, projectB, projectC];
    });
    const prepareMachine = vi.fn((machineId: string) => {
      events.push(`prepare:${machineId}`);
      return preparation;
    });
    const loadWorkspaces = vi.fn((_machineId: string, projectId: string) => {
      events.push(`load:${projectId}`);
      return Promise.resolve(
        projectId === projectA.id
          ? [workspace("workspace-a", projectA.id, "/other")]
          : [],
      );
    });
    const loadSessions = vi.fn((machineId: string, workspacePath: string) => {
      events.push(`sessions:${machineId}:${workspacePath}`);
      return Promise.resolve([session("session-1", workspacePath)]);
    });
    const targetCatalog = catalog({
      prepareMachine,
      projects,
      workspaces: vi.fn((_machineId: string, projectId: string) => {
        events.push(`catalog:${projectId}`);
        return projectId === projectB.id
          ? [workspace("workspace-b", projectB.id, "/repo")]
          : undefined;
      }),
      loadWorkspaces,
      loadSessions,
    });

    const resolution = resolveAlertTarget(
      { machineId: "remote", sessionId: "session-1", workspacePath: "/repo" },
      targetCatalog,
    );

    expect(events).toEqual(["prepare:remote"]);
    expect(loadWorkspaces).not.toHaveBeenCalled();
    expect(loadSessions).not.toHaveBeenCalled();

    resolvePreparation(true);
    await expect(resolution).resolves.toEqual({
      ok: true,
      machineId: "remote",
      projectId: "project-b",
      workspaceId: "workspace-b",
      sessionId: "session-1",
    });
    expect(events).toEqual([
      "prepare:remote",
      "projects:remote",
      "catalog:project-a",
      "load:project-a",
      "catalog:project-b",
      "sessions:remote:/repo",
    ]);
    expect(loadWorkspaces).toHaveBeenCalledTimes(1);
    expect(loadSessions).toHaveBeenCalledWith("remote", "/repo");
  });

  it("resolver_load_pass_is_bounded_and_exact", async () => {
    const projectA = project("project-a");
    const projectB = project("project-b");
    const projectC = project("project-c");
    const projectD = project("project-d");
    const loadWorkspaces = vi.fn((_machineId: string, projectId: string) => {
      if (projectId === projectA.id) {
        return Promise.resolve([
          workspace("prefix", projectA.id, "/repo/sub"),
          workspace("wrong-project", projectB.id, "/repo"),
        ]);
      }
      if (projectId === projectC.id) {
        return Promise.resolve([workspace("first-exact", projectC.id, "/repo")]);
      }
      return Promise.resolve([]);
    });
    const workspaces = vi.fn((_machineId: string, projectId: string) => {
      if (projectId === projectB.id) return [];
      if (projectId === projectD.id) {
        return [workspace("later-exact", projectD.id, "/repo")];
      }
      return undefined;
    });
    const targetCatalog = catalog({
      projects: vi.fn(() => [projectA, projectB, projectC, projectD]),
      workspaces,
      loadWorkspaces,
    });

    await expect(
      resolveAlertTarget(
        { machineId: "remote", sessionId: "session-1", workspacePath: "/repo" },
        targetCatalog,
      ),
    ).resolves.toEqual({
      ok: true,
      machineId: "remote",
      projectId: "project-c",
      workspaceId: "first-exact",
      sessionId: "session-1",
    });
    expect(workspaces).toHaveBeenCalledTimes(3);
    expect(workspaces).toHaveBeenNthCalledWith(1, "remote", "project-a");
    expect(workspaces).toHaveBeenNthCalledWith(2, "remote", "project-b");
    expect(workspaces).toHaveBeenNthCalledWith(3, "remote", "project-c");
    expect(loadWorkspaces).toHaveBeenCalledTimes(2);
    expect(loadWorkspaces).toHaveBeenNthCalledWith(1, "remote", "project-a");
    expect(loadWorkspaces).toHaveBeenNthCalledWith(2, "remote", "project-c");
  });

  it("resolve_machine_unavailable", async () => {
    const cases = [
      vi.fn(() => Promise.resolve(false)),
      vi.fn(() => Promise.reject(new Error("offline"))),
    ];

    for (const prepareMachine of cases) {
      const loadWorkspaces = vi.fn(() => Promise.resolve([]));
      const loadSessions = vi.fn(() => Promise.resolve([session("session-1", "/repo")]));
      const targetCatalog = catalog({ prepareMachine, loadWorkspaces, loadSessions });

      await expect(
        resolveAlertTarget(
          { machineId: "gone", sessionId: "session-1", workspacePath: "/repo" },
          targetCatalog,
        ),
      ).resolves.toEqual({ ok: false, reason: "machine-unavailable" });
      expect(loadWorkspaces).not.toHaveBeenCalled();
      expect(loadSessions).not.toHaveBeenCalled();
    }
  });

  it("resolve_workspace_missing", async () => {
    const projectA = project("project-a");
    const projectB = project("project-b");
    const loadWorkspaces = vi.fn((_machineId: string, projectId: string) => {
      if (projectId === projectA.id) {
        return Promise.reject(new Error("inaccessible"));
      }
      return Promise.resolve([workspace("near-match", projectB.id, "/repo/other")]);
    });
    const loadSessions = vi.fn(() => Promise.resolve([session("session-1", "/repo")]));
    const targetCatalog = catalog({
      projects: vi.fn(() => [projectA, projectB]),
      workspaces: vi.fn(() => undefined),
      loadWorkspaces,
      loadSessions,
    });

    await expect(
      resolveAlertTarget(
        { machineId: "remote", sessionId: "session-1", workspacePath: "/repo" },
        targetCatalog,
      ),
    ).resolves.toEqual({ ok: false, reason: "workspace-missing" });
    expect(loadWorkspaces).toHaveBeenCalledTimes(2);
    expect(loadSessions).not.toHaveBeenCalled();
  });

  it("resolve_session_missing", async () => {
    const cases = [
      [session("other-session", "/repo")],
      [session("session-1", "/other")],
      "rejected",
    ] as const;

    for (const sessions of cases) {
      const loadSessions =
        sessions === "rejected"
          ? vi.fn(() => Promise.reject(new Error("session list failed")))
          : vi.fn(() => Promise.resolve(sessions));
      const targetCatalog = catalog({ loadSessions });

      await expect(
        resolveAlertTarget(
          { machineId: "remote", sessionId: "session-1", workspacePath: "/repo" },
          targetCatalog,
        ),
      ).resolves.toEqual({ ok: false, reason: "session-missing" });
    }
  });
});
