import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSkillResourcesResponse, SkillInfo, SkillsResponse } from "../../../shared/apiTypes";
import { LOCAL_MACHINE_ID } from "../machineKeys";
import type { SelectedFeatureTarget } from "./types";
import {
  createProjectManagerSkillController,
  isAcceptedTemporarySource,
  matchesCatalogPath,
  type ProjectManagerSkillControllerDependencies,
} from "./projectManagerSkillController";

type SkillsCatalogList = NonNullable<ProjectManagerSkillControllerDependencies["catalog"]>["list"];

const localTarget: SelectedFeatureTarget = {
  machineId: LOCAL_MACHINE_ID,
  projectId: "project-a",
  workspaceId: "workspace-a",
  workspacePath: "/work/project-a",
  sessionId: "session-a",
  archived: false,
};

const remoteTarget: SelectedFeatureTarget = {
  ...localTarget,
  machineId: "remote-machine-a",
  workspacePath: "/srv/project-a",
};

function skill(name: string, filePath = `/skills/${name}/SKILL.md`, sourceInfo: SkillInfo["sourceInfo"] = {}): SkillInfo {
  return {
    name,
    description: "A skill",
    filePath,
    baseDir: filePath.slice(0, filePath.lastIndexOf("/")),
    disableModelInvocation: false,
    sourceInfo,
  };
}

function resource(name: string, filePath: string, sourceInfo: SessionSkillResourcesResponse["skills"][number]["sourceInfo"]): SessionSkillResourcesResponse["skills"][number] {
  return { name, filePath, sourceInfo };
}

function readyResources(skills: SessionSkillResourcesResponse["skills"] = []): SessionSkillResourcesResponse {
  return { sessionId: localTarget.sessionId, runtimeGeneration: 1, runtimeStatus: "ready", ready: true, skills };
}

function response(skills: SkillInfo[] = []): SkillsResponse {
  return { skills };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function dependencies(overrides: Partial<ProjectManagerSkillControllerDependencies> = {}) {
  const catalog = vi.fn<SkillsCatalogList>().mockResolvedValue(response());
  if (overrides.catalog !== undefined) catalog.mockImplementation(overrides.catalog.list);
  const sessionResources = vi.fn<NonNullable<ProjectManagerSkillControllerDependencies["sessionResources"]>>().mockResolvedValue(readyResources());
  if (overrides.sessionResources !== undefined) sessionResources.mockImplementation(overrides.sessionResources);
  const onChange = vi.fn();
  const onBackgroundError = vi.fn();
  const controller = createProjectManagerSkillController({
    catalog: { list: catalog },
    sessionResources,
    onChange,
    onBackgroundError,
  });
  return { controller, catalog, sessionResources, onChange, onBackgroundError };
}

describe("ProjectManagerSkillController", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("recognizes only the canonical trimmed, case-insensitive catalog name", async () => {
    const harness = dependencies({ catalog: { list: vi.fn().mockResolvedValue(response([skill("  Project-Manager  ")])) } });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBe(true);
    expect(harness.sessionResources).not.toHaveBeenCalled();
  });

  it("does not treat a filename or description as catalog identity", async () => {
    const decoy = skill("notes", "/work/project-a/project-manager/SKILL.md");
    decoy.description = "Project Manager skill";
    const harness = dependencies({
      catalog: { list: vi.fn().mockResolvedValue(response([decoy])) },
      sessionResources: vi.fn().mockResolvedValue(readyResources()),
    });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBe(false);
    expect(harness.sessionResources).toHaveBeenCalledOnce();
  });

  it("accepts a user or project resource only when its canonical name and normalized file path match the fresh catalog", () => {
    const catalogSkills = [skill("project-manager", "/srv/project/skills/../.pi/skills/project-manager/SKILL.md")];
    const matchingResource = resource(
      "project-manager",
      "/srv/project/.pi/skills/project-manager/SKILL.md",
      { scope: "project", source: "configured-path" },
    );
    expect(matchesCatalogPath(matchingResource, catalogSkills)).toBe(true);
    expect(matchesCatalogPath({ ...matchingResource, sourceInfo: { scope: "user", source: "configured-path" } }, catalogSkills)).toBe(true);
    expect(matchesCatalogPath({ ...matchingResource, filePath: "/srv/project/.pi/skills/other/SKILL.md" }, catalogSkills)).toBe(false);
    expect(matchesCatalogPath({ ...matchingResource, name: "Project-Manager" }, catalogSkills)).toBe(false);
    expect(matchesCatalogPath({ ...matchingResource, sourceInfo: { scope: "temporary", source: "extension:test" } }, catalogSkills)).toBe(false);
  });

  it("accepts only temporary resources supplied by a verified extension source", () => {
    const temporary = resource("project-manager", "/tmp/ext/SKILL.md", { scope: "temporary", source: "extension:verified-plugin" });
    expect(isAcceptedTemporarySource(temporary)).toBe(true);
    expect(isAcceptedTemporarySource({ ...temporary, sourceInfo: { scope: "temporary", source: "plugin:unverified" } })).toBe(false);
    expect(isAcceptedTemporarySource({ ...temporary, sourceInfo: { scope: "user", source: "extension:verified-plugin" } })).toBe(false);
    expect(isAcceptedTemporarySource({ ...temporary, sourceInfo: { scope: "temporary" } })).toBe(false);
  });

  it("accepts an extension temporary resource after a catalog miss", async () => {
    const harness = dependencies({
      catalog: { list: vi.fn().mockResolvedValue(response([skill("other")])) },
      sessionResources: vi.fn().mockResolvedValue(readyResources([
        resource(" Project-Manager ", "/tmp/extension/SKILL.md", { scope: "temporary", source: "extension:verified" }),
      ])),
    });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBe(true);
  });

  it("rejects temporary resources without extension provenance during active-session discovery", async () => {
    const harness = dependencies({
      catalog: { list: vi.fn().mockResolvedValue(response([skill("other")])) },
      sessionResources: vi.fn().mockResolvedValue(readyResources([
        resource("project-manager", "/tmp/temporary/SKILL.md", { scope: "temporary", source: "command:unverified" }),
      ])),
    });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBe(false);
  });

  it("does not read active resources for archived targets and publishes the catalog miss", async () => {
    const harness = dependencies();
    harness.controller.setTarget({ ...localTarget, archived: true });
    await flushPromises();

    expect(harness.sessionResources).not.toHaveBeenCalled();
    expect(harness.controller.value()).toBe(false);
  });

  it("keeps a live negative catalog result pending until the ready resource response arrives", async () => {
    const pending = deferred<SessionSkillResourcesResponse>();
    const harness = dependencies({ sessionResources: vi.fn().mockReturnValue(pending.promise) });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBeUndefined();
    pending.resolve(readyResources());
    await flushPromises();
    expect(harness.controller.value()).toBe(false);
  });

  it("keeps availability undefined while resources are discovering", async () => {
    const harness = dependencies({
      sessionResources: vi.fn().mockResolvedValue({
        sessionId: localTarget.sessionId,
        runtimeGeneration: 1,
        runtimeStatus: "discovering",
        ready: false,
        skills: [],
      }),
    });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBeUndefined();
  });

  it("keeps availability undefined while pending and after catalog failure", async () => {
    const pending = deferred<SkillsResponse>();
    const catalog = vi.fn<SkillsCatalogList>().mockReturnValue(pending.promise);
    const harness = dependencies({ catalog: { list: catalog } });
    harness.controller.setTarget(localTarget);

    expect(harness.controller.value()).toBeUndefined();
    pending.reject(new Error("catalog offline"));
    await flushPromises();

    expect(harness.controller.value()).toBeUndefined();
    expect(harness.onBackgroundError).toHaveBeenCalledOnce();
  });

  it("keeps availability undefined while active-resource discovery fails", async () => {
    const harness = dependencies({
      catalog: { list: vi.fn().mockResolvedValue(response([skill("other")])) },
      sessionResources: vi.fn().mockRejectedValue(new Error("runtime unavailable")),
    });
    harness.controller.setTarget(localTarget);
    await flushPromises();

    expect(harness.controller.value()).toBeUndefined();
    expect(harness.onBackgroundError).toHaveBeenCalledOnce();
  });

  it("cancels the prior target request and does not publish its late result", async () => {
    const first = deferred<SkillsResponse>();
    const catalog = vi.fn<SkillsCatalogList>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(response([skill("project-manager")]));
    const harness = dependencies({ catalog: { list: catalog } });
    harness.controller.setTarget(localTarget);
    const firstSignal = catalog.mock.calls[0]?.[2];
    harness.controller.setTarget({ ...localTarget, sessionId: "session-b" });

    expect(firstSignal?.aborted).toBe(true);
    expect(harness.controller.value()).toBeUndefined();
    expect(catalog).toHaveBeenCalledOnce();

    first.resolve(response([skill("project-manager")]));
    await flushPromises();

    expect(catalog).toHaveBeenCalledTimes(2);
    expect(harness.controller.value()).toBe(true);
  });

  it("suppresses a late same-target result when refresh requests a trailing read", async () => {
    const first = deferred<SkillsResponse>();
    const catalog = vi.fn<SkillsCatalogList>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(response());
    const harness = dependencies({ catalog: { list: catalog } });
    harness.controller.setTarget(localTarget);
    await flushPromises();
    const trailing = harness.controller.refresh();

    first.resolve(response([skill("project-manager")]));
    await trailing;

    expect(catalog).toHaveBeenCalledTimes(2);
    expect(harness.sessionResources).toHaveBeenCalledOnce();
    expect(harness.controller.value()).toBe(false);
  });

  it("keeps one active catalog request and only the latest target queued", async () => {
    const first = deferred<SkillsResponse>();
    const catalog = vi.fn<SkillsCatalogList>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(response([skill("project-manager")]));
    const harness = dependencies({ catalog: { list: catalog } });
    harness.controller.setTarget(localTarget);
    harness.controller.setTarget({ ...localTarget, workspaceId: "workspace-b", workspacePath: "/work/b" });
    harness.controller.setTarget(remoteTarget);

    expect(catalog).toHaveBeenCalledOnce();
    first.resolve(response());
    await flushPromises();

    expect(catalog).toHaveBeenCalledTimes(2);
    expect(catalog.mock.calls[1]?.[0]).toBe(remoteTarget.workspacePath);
    expect(catalog.mock.calls[1]?.[1]).toBe(remoteTarget.machineId);
    expect(harness.controller.value()).toBe(true);
  });

  it("starts a visible-state refresh after the existing read settles and preserves remote machine identity", async () => {
    const initial = deferred<SkillsResponse>();
    const catalog = vi.fn<SkillsCatalogList>()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(response());
    const sessionResources = vi.fn().mockResolvedValue(readyResources());
    const harness = dependencies({ catalog: { list: catalog }, sessionResources });
    harness.controller.setTarget(remoteTarget);

    vi.stubGlobal("document", { visibilityState: "visible" });
    const visibleRefresh = harness.controller.refresh();
    expect(catalog).toHaveBeenCalledOnce();

    initial.resolve(response());
    await visibleRefresh;

    expect(catalog).toHaveBeenCalledTimes(2);
    expect(catalog.mock.calls.map(([cwd, machineId]) => [cwd, machineId])).toEqual([
      [remoteTarget.workspacePath, remoteTarget.machineId],
      [remoteTarget.workspacePath, remoteTarget.machineId],
    ]);
    expect(sessionResources).toHaveBeenCalledWith(remoteTarget.sessionId, remoteTarget.workspacePath, remoteTarget.machineId, expect.any(AbortSignal));
  });
});
