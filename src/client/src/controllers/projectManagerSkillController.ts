import {
  sessionsApi,
  skillsConfigApi,
  type SessionSkillResource,
  type SessionSkillResourcesResponse,
  type SkillInfo,
} from "../api";
import { selectedFeatureTargetKey, type SelectedFeatureTarget } from "./types";

export type ProjectManagerSkillAvailability = true | false | undefined;

export interface ProjectManagerSkillControllerDependencies {
  catalog?: Pick<typeof skillsConfigApi, "list">;
  sessionResources?: (sessionId: string, cwd: string, machineId: string, signal?: AbortSignal) => Promise<SessionSkillResourcesResponse>;
  onChange?: (value: ProjectManagerSkillAvailability) => void;
  onBackgroundError?: (error: unknown) => void;
}

export interface ProjectManagerSkillController {
  setTarget(target: SelectedFeatureTarget | undefined): void;
  refresh(): Promise<void>;
  notifySelectedSessionRuntimeReady(): void;
  value(): ProjectManagerSkillAvailability;
  dispose(): void;
}

interface TargetSnapshot {
  readonly target: SelectedFeatureTarget;
  readonly key: string;
}

interface ResolutionRequest {
  requestId: number;
  readonly target: TargetSnapshot;
  readonly cancellation: AbortController;
  readonly waiters: (() => void)[];
}

const PROJECT_MANAGER_SKILL_NAME = "project-manager";

/** Owns the selected target's Project Manager availability projection. */
export function createProjectManagerSkillController(
  dependencies: ProjectManagerSkillControllerDependencies = {},
): ProjectManagerSkillController {
  const catalog = dependencies.catalog ?? skillsConfigApi;
  const sessionResources = dependencies.sessionResources ?? sessionsApi.skillResources;
  const onChange = dependencies.onChange;
  const onBackgroundError = dependencies.onBackgroundError;

  let currentTarget: TargetSnapshot | undefined;
  let currentValue: ProjectManagerSkillAvailability;
  let nextRequestId = 0;
  let latestRequestId = 0;
  let activeRequest: ResolutionRequest | undefined;
  let queuedRequest: ResolutionRequest | undefined;
  let disposed = false;

  function publish(value: ProjectManagerSkillAvailability, request?: ResolutionRequest): void {
    if (request !== undefined && !isCurrent(request)) return;
    if (currentValue === value) return;
    currentValue = value;
    onChange?.(value);
  }

  function isCurrent(request: ResolutionRequest): boolean {
    return !disposed
      && latestRequestId === request.requestId
      && currentTarget?.key === request.target.key
      && selectedFeatureTargetKey(currentTarget.target) === request.target.key;
  }

  function settleWaiters(request: ResolutionRequest): void {
    for (const resolve of request.waiters.splice(0)) resolve();
  }

  function retireQueuedRequest(): void {
    const queued = queuedRequest;
    queuedRequest = undefined;
    if (queued !== undefined) settleWaiters(queued);
  }

  function enqueue(requestId: number, target: TargetSnapshot, waiter?: () => void): void {
    if (disposed) {
      waiter?.();
      return;
    }

    let queued = queuedRequest;
    if (queued?.target.key === target.key) {
      queued.requestId = requestId;
    } else {
      retireQueuedRequest();
      queued = {
        requestId,
        target,
        cancellation: new AbortController(),
        waiters: [],
      };
      queuedRequest = queued;
    }
    if (waiter !== undefined) queued.waiters.push(waiter);
    if (activeRequest === undefined) startQueuedRequest();
  }

  function startQueuedRequest(): void {
    if (disposed || activeRequest !== undefined) return;
    const request = queuedRequest;
    if (request === undefined) return;
    queuedRequest = undefined;
    if (!isCurrent(request)) {
      settleWaiters(request);
      startQueuedRequest();
      return;
    }

    activeRequest = request;
    void resolveAvailability(request).finally(() => {
      if (activeRequest === request) activeRequest = undefined;
      settleWaiters(request);
      startQueuedRequest();
    });
  }

  async function resolveAvailability(request: ResolutionRequest): Promise<void> {
    const { target } = request.target;
    const { signal } = request.cancellation;
    let catalogSkills: SkillInfo[];
    try {
      const result = await catalog.list(target.workspacePath, target.machineId, signal);
      if (!isCurrent(request)) return;
      catalogSkills = result.skills;
    } catch (error) {
      reportFailure(request, error);
      return;
    }

    if (!isCurrent(request)) return;
    if (catalogSkills.some(isProjectManagerSkill)) {
      publish(true, request);
      return;
    }
    if (target.archived) {
      publish(false, request);
      return;
    }

    let resources: SessionSkillResourcesResponse;
    try {
      resources = await sessionResources(target.sessionId, target.workspacePath, target.machineId, signal);
      if (!isCurrent(request)) return;
    } catch (error) {
      reportFailure(request, error);
      return;
    }

    if (resources.runtimeStatus === "discovering") return;
    if (resources.runtimeStatus === "absent") {
      publish(false, request);
      return;
    }
    publish(resources.skills.some((resource) => isProjectManagerSkill(resource)
      && (isAcceptedTemporarySource(resource) || matchesCatalogPath(resource, catalogSkills))), request);
  }

  function reportFailure(request: ResolutionRequest, error: unknown): void {
    if (!isCurrent(request) || request.cancellation.signal.aborted || isAbortError(error)) return;
    onBackgroundError?.(error);
  }

  function makeTargetSnapshot(target: SelectedFeatureTarget): TargetSnapshot {
    const snapshot = { ...target };
    return { target: snapshot, key: selectedFeatureTargetKey(snapshot) };
  }

  function setTarget(target: SelectedFeatureTarget | undefined): void {
    if (disposed) return;
    const requestId = ++nextRequestId;
    latestRequestId = requestId;
    currentTarget = target === undefined ? undefined : makeTargetSnapshot(target);
    publish(undefined);

    activeRequest?.cancellation.abort();
    if (activeRequest !== undefined) settleWaiters(activeRequest);
    retireQueuedRequest();
    if (currentTarget !== undefined) enqueue(requestId, currentTarget);
  }

  function refresh(): Promise<void> {
    if (disposed || currentTarget === undefined) return Promise.resolve();
    const target = currentTarget;
    const requestId = ++nextRequestId;
    latestRequestId = requestId;
    publish(undefined);

    let resolveRefresh!: () => void;
    const completion = new Promise<void>((resolve) => { resolveRefresh = resolve; });
    const queued = queuedRequest;
    if (queued?.target.key === target.key) {
      queued.requestId = requestId;
      queued.waiters.push(resolveRefresh);
    } else {
      retireQueuedRequest();
      const replacement: ResolutionRequest = {
        requestId,
        target,
        cancellation: new AbortController(),
        waiters: [resolveRefresh],
      };
      queuedRequest = replacement;
    }

    if (activeRequest !== undefined) {
      if (activeRequest.target.key === target.key) {
        const pending = queuedRequest;
        if (pending?.target.key === target.key) {
          pending.waiters.push(...activeRequest.waiters.splice(0));
        }
      }
      activeRequest.cancellation.abort();
    }
    if (activeRequest === undefined) startQueuedRequest();
    return completion;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    latestRequestId = ++nextRequestId;
    currentTarget = undefined;
    publish(undefined);
    activeRequest?.cancellation.abort();
    if (activeRequest !== undefined) settleWaiters(activeRequest);
    retireQueuedRequest();
  }

  return {
    setTarget,
    refresh,
    notifySelectedSessionRuntimeReady: () => { void refresh(); },
    value: () => currentValue,
    dispose,
  };
}

/** True only for a temporary skill resource with verified extension provenance. */
export function isAcceptedTemporarySource(resource: SessionSkillResource): boolean {
  return resource.sourceInfo.scope === "temporary"
    && resource.sourceInfo.source?.startsWith("extension:") === true;
}

/** True only when a user/project resource is the exact catalogued name and path. */
export function matchesCatalogPath(resource: SessionSkillResource, catalogSkills: readonly SkillInfo[]): boolean {
  if (resource.sourceInfo.scope !== "user" && resource.sourceInfo.scope !== "project") return false;
  const resourcePath = normalizeSkillFilePath(resource.filePath);
  if (resourcePath === undefined) return false;
  return catalogSkills.some((skill) => skill.name === resource.name
    && isProjectManagerSkill(skill)
    && normalizeSkillFilePath(skill.filePath) === resourcePath);
}

function isProjectManagerSkill(skill: Pick<SkillInfo, "name"> | Pick<SessionSkillResource, "name">): boolean {
  return skill.name.trim().toLocaleLowerCase() === PROJECT_MANAGER_SKILL_NAME;
}

function normalizeSkillFilePath(filePath: string): string | undefined {
  if (filePath === "") return undefined;
  const path = filePath.replace(/\\/gu, "/");
  const drive = /^([A-Za-z]:)(\/|$)/u.exec(path);
  const drivePrefix = drive?.[1];
  const driveMatchLength = drive?.[0].length ?? 0;
  const isDriveAbsolute = drivePrefix !== undefined;
  const isUnc = !isDriveAbsolute && path.startsWith("//");
  const isAbsolute = isDriveAbsolute || path.startsWith("/");
  const prefix = isDriveAbsolute ? `${drivePrefix}/` : isUnc ? "//" : isAbsolute ? "/" : "";
  const remainder = isDriveAbsolute ? path.slice(driveMatchLength) : isUnc ? path.slice(2) : isAbsolute ? path.slice(1) : path;
  const parts: string[] = [];

  for (const part of remainder.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      const previous = parts.at(-1);
      if (previous !== undefined && previous !== "..") parts.pop();
      else if (!isAbsolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }

  const normalized = `${prefix}${parts.join("/")}`;
  return normalized === "" ? "." : normalized;
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}
