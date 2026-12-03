# Session Graph Badge and Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the deterministic-subagent-driven-development controller to implement this plan task-by-task.

**Goal:** Show the Session Graph Activity Rail item only when the selected machine and workspace expose the canonical Project Manager skill, and show a theme-aware availability dot only when the shared host resolver has a current readable graph.

**Architecture:** Keep graph resolution and skill availability in host-owned controllers, with `PiWebUiApp` synchronizing their target and lifecycle. The graph panel consumes the host projection, while server-side active-runtime resource reads, serialized skill catalogs, and a durable package-mutation invalidation outbox provide authoritative discovery across local and remote machines.

**Tech Stack:** TypeScript, Lit, Fastify, the Pi resource loader and session runtime, Vitest, the Activity Rail plugin API, and Changesets.

## Global Constraints

- The approved design is `docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-design.md` and its implementation contract is `docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-spec.md`.
- Preserve the existing graph extraction, graph signal, authorization, network policy, and archive storage rules that determine whether a link can be read.
- Identify the Project Manager skill by `skill.name.trim().toLocaleLowerCase() === "project-manager"`. Use verified extension provenance for temporary active-session resources.
- Keep one host-owned graph resolution shared by the rail badge and the graph dialog. Classify graph links by content and existing resolver rules.
- Active-session skill-resource reads inspect an already active runtime. They must never call `getActive`, `getOrOpen`, `reserveSessionOpen`, or another method that can instantiate a runtime.
- Resolve new browser application references once at the browser boundary. Build application-relative references beginning with `api/`, encode dynamic path segments with `encodeURIComponent`, and use `URLSearchParams` for query values.
- The outbox retries catalog invalidation only. Package operations execute once per original request.
- If implementation changes `src/server/sessiond.ts`, session runtime ownership, the session daemon protocol, or daemon-only code, the handoff must call for a manual restart of `pi-webui-sessiond.service`.

## Task 1: Add shared Session Graph and skill-resource contracts

**Implementer tier:** Advanced

**Ownership:** Own the cross-package types and selected-feature target identity used by the client controllers, plugin contract, API parser, and Activity Rail.

**Depends on:** None.

**Files:**

- Modify: `src/shared/apiTypes.ts:633-722,1429-1435,1602-1615,1786-1847`
- Modify: `src/plugin-api.ts:79-90,141-245,338-370`
- Modify: `src/client/src/plugins/types.ts:1-25,149-250,346-380`
- Modify: `src/client/src/plugins/activityRail.ts:1-12`
- Modify: `src/client/src/appState.ts:46-105`
- Modify: `src/client/src/controllers/types.ts:1-16`
- Create: `src/client/src/controllers/types.test.ts`

**Interfaces:**

- Consumes: Existing `PluginSessionLink`, `PluginSessionArtifactResult`, `ActiveAgentProfileDescriptor`, `SessionInfo`, and `ActivityRailContribution` definitions.
- Produces: `SelectedFeatureTarget` with the exact fields `machineId`, `projectId`, `workspaceId`, `workspacePath`, `sessionId`, and `archived`, plus `selectedFeatureTargetKey(target): string` joining all six values with `"\0"`.
- Produces `SessionSkillResource` and `SessionSkillResourcesResponse` with these exact wire shapes:

```ts
interface SessionSkillResource {
  readonly name: string;
  readonly filePath: string;
  readonly sourceInfo: { readonly source?: string; readonly scope?: string };
}
interface SessionSkillResourcesResponse {
  readonly sessionId: string;
  readonly runtimeGeneration: number;
  readonly runtimeStatus: "absent" | "discovering" | "ready";
  readonly ready: boolean;
  readonly skills: SessionSkillResource[];
}
```
`sessionId` and skill names/file paths are nonempty; generation is a non-negative safe integer; optional source fields, when present, are nonempty strings. Valid status tuples are `absent/0/false`, `discovering/positive/false`, and `ready/positive/true`.
- Produces the exact catalog mutation contracts: `SkillCatalogMutationOperation` is `"skill-install" | "skill-update" | "skill-toggle" | "pi-package-install" | "pi-package-remove" | "pi-package-update" | "pi-package-enable" | "pi-package-disable"`; `SkillCatalogPackageIdentity` is `{ kind: "skill" | "pi-package"; id: string; scope?: "global" | "project" | "user" }`; state is `"FLUSHED" | "UNKNOWN_COMMITTED"`; identity is `{ mutationId: string; profileIdentity: ActiveAgentProfileDescriptor; packageIdentity: SkillCatalogPackageIdentity; operation: SkillCatalogMutationOperation; cwd: string; configurationScope: "global" | "project" }`; evidence is `{ kind: "profile-configuration"; evidenceRevision: number; invocationStartedAt: string; observedAt: string; configurationDigest: string }`. The request is identity plus state and evidence. Response is either `{ acknowledged: true; mutationId: string; catalogGeneration: number }` or `{ acknowledged: false; mutationId: string; pending: true; retryable: true; code: "SKILLS_CATALOG_MUTATION_PENDING" }`.
- Produces `PluginSessionGraphResolution` with `status: "empty" | "ready" | "error" | "incomplete"`, `link?: PluginSessionLink`, `text?: string`, `artifact?: PluginSessionArtifactResult & { ok: true }`, `verified?: boolean`, `title?: "latest graph" | "latest readable graph"`, `newerUnreadable?: { target: string; code: PluginSessionArtifactErrorCode }`, `error?: { code: PluginSessionArtifactErrorCode; message: string; status?: number }`, and `incompleteReason?: "probe-budget" | "read-budget"`. `PluginSessionGraphAvailability` has `status: "idle" | "loading" | "empty" | "ready" | "error" | "incomplete"`, `resolution?: PluginSessionGraphResolution`, `snapshotRevision?: number`, and `sourceSnapshot?: { status: "ready" | "incomplete"; incompleteReason?: "scan-budget" | "journal-overflow" }`.
- Produces `PluginSessionProbeOptions = { readonly maxBytes?: number; readonly bypassCache?: boolean; readonly signal?: AbortSignal }`, `PluginRuntimeState.projectManagerSkillInstalled?: boolean`, `ActivityRailContext.sessionGraphResolution?: PluginSessionGraphAvailability`, `ActivityRailHost.refreshSessionGraph?: () => Promise<void>`, `ActivityRailContribution.badgeLabel?: string`, `SlashCommand.skillResource?: SessionSkillResource`, and the matching internal client plugin types.

- [ ] **Step 1: Add the selected-target identity test**

```ts
import { describe, expect, it } from "vitest";
import { selectedFeatureTargetKey, type SelectedFeatureTarget } from "./types";

describe("selectedFeatureTargetKey", () => {
  it("changes when archive status changes for the same selected session", () => {
    const target: SelectedFeatureTarget = {
      machineId: "local",
      projectId: "project-1",
      workspaceId: "workspace-1",
      workspacePath: "/repo",
      sessionId: "session-1",
      archived: false,
    };
    expect(selectedFeatureTargetKey(target)).not.toBe(selectedFeatureTargetKey({ ...target, archived: true }));
  });
});
```

- [ ] **Step 2: Run the focused test and confirm it fails**

Run `npm test -- --run src/client/src/controllers/types.test.ts`.
Expected result is a missing export or module failure for `selectedFeatureTargetKey`.

- [ ] **Step 3: Add the shared contract types**

Implement the quoted target key as `[machineId, projectId, workspaceId, workspacePath, sessionId, String(archived)].join("\0")`. Add the shared API and public plugin fields above, then mirror the plugin fields in `src/client/src/plugins/types.ts` and add the optional projection to `AppState`.

- [ ] **Step 4: Run the focused test and typecheck**

Run `npm test -- --run src/client/src/controllers/types.test.ts` and `npm run typecheck`.
Expected result is the focused test and typecheck passing with public and internal plugin contracts aligned.

- [ ] **Step 5: Commit**

```bash
git add src/shared/apiTypes.ts src/plugin-api.ts src/client/src/plugins/types.ts src/client/src/plugins/activityRail.ts src/client/src/appState.ts src/client/src/controllers/types.ts src/client/src/controllers/types.test.ts
git commit -m "feat(session-graph): add shared feature contracts"
```

## Task 2: Add strict skill-resource and package-error client APIs

**Implementer tier:** Advanced

**Ownership:** Own browser URL construction, strict response parsing, abortable catalog and resource reads, and structured package mutation errors.

**Depends on:** Task 1.

**Files:**

- Modify: `src/client/src/api.ts:1-20`
- Modify: `src/client/src/api/urls.ts:1-82`
- Modify: `src/client/src/api/clients.ts:1-120,350-370,500-570`
- Modify: `src/client/src/api/parsers.ts:1-20,600-650,1400-1520,1650-1685`
- Modify: `src/client/src/api/http.ts:1-82`
- Test: `src/client/src/api/urls.test.ts:1-91`
- Test: `src/client/src/api/parsers.test.ts:1-2076`
- Test: `src/client/src/api/http.test.ts:1-195`

**Interfaces:**

- Consumes: `SessionSkillResource`, `SessionSkillResourcesResponse`, and `SlashCommand.skillResource` from Task 1.
- Produces: `sessionSkillResourcesPath(machineId: string, sessionId: string, cwd: string): string`, returning an unresolved application-relative `api/machines/...` reference.
- Produces: `parseSkillResource(value: unknown): SessionSkillResource`, `parseSessionSkillResourcesResponse(value: unknown): SessionSkillResourcesResponse`, and an extended `parseSlashCommand(value: unknown): SlashCommand` that preserves valid skill metadata.
- Produces: `skillsConfigApi.list(cwd: string, machineId?: string, signal?: AbortSignal)` and `sessionsApi.skillResources(sessionId, cwd, machineId, signal?)`.
- Produces: `HttpRequestError` optional `code`, `mutationId`, and `retryable` fields for package unknown-outcome responses.

- [ ] **Step 1: Write parser, URL, and error regression tests**

Add assertions that the URL helper encodes machine and session path segments and encodes `cwd` through `URLSearchParams`. Add valid and malformed skill-resource cases for empty names, file paths, invalid `sourceInfo`, unsafe generation numbers, missing or non-boolean readiness, and inconsistent runtime status. Add an HTTP error case preserving `{ code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId: "mutation-1", retryable: true }`.

```ts
expect(sessionSkillResourcesPath("machine/a", "session ?", "/repo with spaces")).toContain("machine%2Fa");
expect(parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 0,
  runtimeStatus: "absent",
  ready: false,
  skills: [],
})).toEqual({
  sessionId: "s1",
  runtimeGeneration: 0,
  runtimeStatus: "absent",
  ready: false,
  skills: [],
});
expect(parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 1,
  runtimeStatus: "discovering",
  ready: false,
  skills: [],
})).toMatchObject({ runtimeStatus: "discovering", runtimeGeneration: 1, ready: false });
expect(parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 1,
  runtimeStatus: "ready",
  ready: true,
  skills: [],
})).toMatchObject({ runtimeStatus: "ready", runtimeGeneration: 1, ready: true });
expect(() => parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 0,
  runtimeStatus: "absent",
  ready: true,
  skills: [],
})).toThrow();
expect(() => parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 0,
  runtimeStatus: "discovering",
  ready: false,
  skills: [],
})).toThrow();
expect(() => parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 1,
  runtimeStatus: "ready",
  ready: false,
  skills: [],
})).toThrow();
expect(() => parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: 1,
  runtimeStatus: "absent",
  ready: false,
  skills: [],
})).toThrow();
expect(() => parseSessionSkillResourcesResponse({
  sessionId: "s1",
  runtimeGeneration: -1,
  runtimeStatus: "absent",
  ready: false,
  skills: [],
})).toThrow();
```

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run src/client/src/api/urls.test.ts src/client/src/api/parsers.test.ts src/client/src/api/http.test.ts`.
Expected result is missing path/parser/error behavior.

- [ ] **Step 3: Implement the browser API boundary**

Add the encoded path helper and parser. Pass `AbortSignal` through `request()` to both reads. Ignore unknown response fields, require all specified fields, and enforce the only valid response combinations: `absent` with generation `0` and `ready: false`, `discovering` with a positive generation and `ready: false`, and `ready` with a positive generation and `ready: true`. Reject mismatched status, generation, and readiness values. Preserve `skillResource` in slash-command results. Extend the common HTTP error parser without changing existing error compatibility fields.

- [ ] **Step 4: Run focused tests and typecheck**

Run `npm test -- --run src/client/src/api/urls.test.ts src/client/src/api/parsers.test.ts src/client/src/api/http.test.ts` and `npm run typecheck`.
Expected result is all new parser and boundary tests passing with older API callers still typechecking.

- [ ] **Step 5: Commit**

```bash
git add src/client/src/api.ts src/client/src/api/urls.ts src/client/src/api/clients.ts src/client/src/api/parsers.ts src/client/src/api/http.ts src/client/src/api/urls.test.ts src/client/src/api/parsers.test.ts src/client/src/api/http.test.ts
git commit -m "feat(api): add session skill resource reads"
```

## Task 3: Add active-runtime skill resources and readiness fencing

**Implementer tier:** Capable

**Ownership:** Own the session-runtime generation/readiness state, the active-only read of verified skill resources, and skill-resource metadata from the `/commands` producer.

**Depends on:** Task 1.

**Files:**

- Modify: `src/server/sessions/sessionService.ts:42-100`
- Modify: `src/server/sessions/piSessionService.ts:749-900,1207-1410,3540-3571,4011-4060,4449-4600,5399-5460`
- Create: `src/server/sessions/piSessionService.skillResources.test.ts`
- Test: `src/server/sessions/piSessionService.lifecycle.test.ts:1-1200`

**Interfaces:**

- Consumes: `SessionSkillResource`, `SessionSkillResourcesResponse`, `SessionRouteLookup`, `ActiveSession<PiSessionRuntime>`, and the current Pi skill parser.
- Produces: `SessionRouteService.skillResources(ref: SessionRouteLookup): Promise<SessionSkillResourcesResponse>`.
- Produces: existing `/commands` skill commands carry optional `skillResource` using Pi's current skill name, file path, and source metadata when supplied; missing current metadata remains omitted and is never inferred from the command label or a presumed path.
- Produces: per-runtime `SessionResourceReadiness = { readonly generation: number; readonly ready: boolean }` and `canPublishSkillResources(input): boolean` with the exact input `{ requestedSessionId: string; requestedCwd: string; activeSession: ActiveSession<PiSessionRuntime> | undefined; capturedSession: PiAgentSession | undefined; capturedGeneration: number; currentGeneration: number; capturedReady: boolean; currentReady: boolean }`. Publication requires requested session/cwd, active-runtime object, captured session, generation, and readiness to still match; otherwise return `discovering`, `ready: false`, and no skills. The task also owns a per-session monotonic runtime-generation allocator retained in session lifecycle state independently of the active runtime object. It retains the highest generation allocated for each session across runtime replacement and reopening, and each new or reopened runtime receives a generation strictly greater than every prior generation for that session.

- [ ] **Step 1: Write active-runtime boundary tests**

Cover an active ready runtime returning its session ID, generation, and current `{ name, filePath, sourceInfo }` records; a runtime still discovering resources returning `ready: false` with an empty list; a missing runtime returning generation zero; malformed or deleted `SKILL.md` files being omitted; an archive, inactive session, or archive transition making no runtime-opening call; and a generation change during parsing suppressing the old resource list. For the existing `/commands` producer, assert skill commands include `skillResource` only when Pi supplies current file and source metadata. Add a producer-to-parser regression that passes the actual `service.commands(...)` skill-command result through `parseSlashCommand` and verifies that `skillResource` survives unchanged; assert commands without current metadata omit it rather than reconstructing it from `skill:${name}`. Also test replacement and reopening of the same session. Allocate a first runtime generation, start a deferred skill-resource read, retire that runtime before closing it, replace or reopen it, and assert the new generation is strictly greater than the first. Resolve the deferred read after replacement and assert `canPublishSkillResources` rejects the retired capture and the response is `runtimeStatus: "discovering"`, `ready: false`, with an empty list and no stale skills.

```ts
await expect(service.skillResources({ id: "s1", cwd: "/repo" })).resolves.toMatchObject({
  sessionId: "s1",
  runtimeGeneration: 0,
  ready: false,
  skills: [],
});
expect(createAgentRuntime).not.toHaveBeenCalled();
```

- [ ] **Step 2: Run the new tests and confirm they fail**

Run `npm test -- --run src/server/sessions/piSessionService.skillResources.test.ts`.
Expected result is the missing service method and missing readiness behavior.

- [ ] **Step 3: Implement the active-runtime read and generation transitions**

Use `activeForLookup(ref)` and archive-transition state only. Verify each current `SKILL.md` with Pi's skill parser before returning `{ name, filePath, sourceInfo }`. Capture runtime identity, session identity, generation, and readiness before the read and recheck them through `canPublishSkillResources` before publication. Keep the per-session monotonic generation allocator in session lifecycle state after runtime close or replacement, allocate the next generation for every newly created or reopened runtime so it is strictly greater than every prior generation for that session, and retire the prior generation before closing the old runtime or installing its replacement. Advance generation before in-place reload, mark the generation not ready during discovery, and mark it ready only after resource publication succeeds.

Extend the existing `PiSessionService.commands(ref)` `/commands` producer so each skill command includes `skillResource` with Pi's current `name`, `filePath`, and `sourceInfo` when that metadata is supplied. Omit `skillResource` when the current file or source metadata is unavailable; do not infer it from the command label, a presumed path, or stale metadata.

- [ ] **Step 4: Run focused lifecycle tests**

Run `npm test -- --run src/server/sessions/piSessionService.skillResources.test.ts src/server/sessions/piSessionService.lifecycle.test.ts`.
Expected result is the new route-facing service contract and existing runtime lifecycle tests passing.

- [ ] **Step 5: Commit**

```bash
git add src/server/sessions/sessionService.ts src/server/sessions/piSessionService.ts src/server/sessions/piSessionService.skillResources.test.ts src/server/sessions/piSessionService.lifecycle.test.ts
git commit -m "feat(sessiond): expose ready session skill resources"
```

## Task 4: Register and federate the skill-resource route

**Implementer tier:** Advanced

**Ownership:** Own HTTP route validation, sessiond proxy cancellation, and remote-machine route admission for active-session skill resources.

**Depends on:** Task 1 and Task 3.

**Files:**

- Modify: `src/server/sessions/sessionRoutes.ts:72-260`
- Modify: `src/server/sessiond/sessionProxyRoutes.ts:1-183`
- Modify: `src/shared/federatedRoutes.ts:1-165`
- Test: `src/server/sessions/sessionRoutes.test.ts:1-450`
- Test: `src/server/sessiond/sessionProxyRoutes.test.ts:1-605`
- Test: `src/server/machines/machineProxyRoutes.test.ts:1-935`
- Test: `src/server/app.remoteProxy.test.ts:1-950`
- Test: `src/shared/federatedRoutes.test.ts:1-13`

**Interfaces:**

- Consumes: `SessionRouteService.skillResources(ref)` from Task 3 and `SessionSkillResourcesResponse` from Task 1.
- Produces: `GET /sessions/:sessionId/skill-resources?cwd=<workspace-path>` with the strict response from Task 2.
- Produces: `{ method: "GET", path: "/sessions/:sessionId/skill-resources" }` in `FEDERATED_HTTP_ROUTES`, local `/api` and `/api/machines/local` forwarding, and remote selected-machine forwarding.

- [ ] **Step 1: Add route and transport contract tests**

Cover missing, empty, and malformed `cwd`; successful active-resource response; a route `cwd` that does not match the session's canonical `SessionRouteLookup` identity (assert the existing session-identity error path and that `sessions.skillResources` is not called); local prefix stripping; disconnect cancellation for the route; one federated route entry; and a remote selected session served by the remote sessiond fixture while a local runtime fixture is present.

```ts
expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path === "/sessions/:sessionId/skill-resources"))
  .toEqual([{ method: "GET", path: "/sessions/:sessionId/skill-resources" }]);
```

- [ ] **Step 2: Run focused tests and confirm they fail**

Run `npm test -- --run src/server/sessions/sessionRoutes.test.ts src/server/sessiond/sessionProxyRoutes.test.ts src/server/machines/machineProxyRoutes.test.ts src/server/app.remoteProxy.test.ts src/shared/federatedRoutes.test.ts`.
Expected result is route-not-found, missing route-table, or missing proxy behavior.

- [ ] **Step 3: Register the route and preserve machine ownership**

Normalize `cwd` with the existing session-route helper, pass the exact selected session identity to `sessions.skillResources`, and keep the request in the cancellable-read path. Add the federated route so remote requests reach that machine's sessiond and profile.

- [ ] **Step 4: Run focused route and federation tests**

Run the same focused command from Step 2.
Expected result is route validation, disconnect handling, and remote machine isolation passing.

- [ ] **Step 5: Commit**

```bash
git add src/server/sessions/sessionRoutes.ts src/server/sessiond/sessionProxyRoutes.ts src/shared/federatedRoutes.ts src/server/sessions/sessionRoutes.test.ts src/server/sessiond/sessionProxyRoutes.test.ts src/server/machines/machineProxyRoutes.test.ts src/server/app.remoteProxy.test.ts src/shared/federatedRoutes.test.ts
git commit -m "feat(api): federate session skill resources"
```

## Task 5: Serialize skill catalogs and persist sessiond generations

**Implementer tier:** Capable

**Ownership:** Own sessiond catalog read admission, cancellation-aware waiters, direct skill mutation generations, and idempotent package invalidation acknowledgement.

**Depends on:** Task 1.

**Files:**

- Modify: `src/server/skills/skillsConfigService.ts:1-430`
- Modify: `src/server/skills/skillsConfigRoutes.ts:1-66`
- Modify: `src/server/sessiond.ts:1-248`
- Create: `src/server/skills/skillCatalogGenerationStore.ts`
- Create: `src/server/skills/skillCatalogGenerationStore.test.ts`
- Create: `src/server/skills/checkedSettingsAdapter.ts`
- Create: `src/server/skills/checkedSettingsAdapter.test.ts`
- Test: `src/server/skills/skillsConfigService.test.ts:1-109`
- Create: `src/server/skills/skillsConfigRoutes.test.ts`

**Interfaces:**

- Consumes: `SkillCatalogInvalidationRequest`, `SkillCatalogInvalidationResponse`, `SkillCatalogMutationIdentity`, `SkillCatalogCommitEvidence`, `SkillCatalogPackageIdentity`, and the complete `ActiveAgentProfileDescriptor` from Task 1, plus the Pi `SettingsManager` factory.
- Produces: `CheckedSettingsAdapter` with `flushChecked(): Promise<void>` and `observeChecked(scope: "global" | "project", cwd: string, agentDir: string): Promise<{ configurationScope: "global" | "project"; cwd: string; configurationDigest: string; observedAt: string }>`; its digest is SHA-256 over compact UTF-8 JSON with recursively lexicographically sorted object keys, preserved array order, and standard JSON omission/null handling for undefined values (`undefined` object members omitted, undefined array entries serialized as `null`, explicit `null` retained). Global hashes `SettingsManager.getGlobalSettings()`; project hashes `getProjectSettings()` for the immutable `cwd`; layers are not merged.
- Produces: `SkillsConfigService.list(cwd: string, signal?: AbortSignal): Promise<SkillsResponse>` with one active `DefaultResourceLoader.reload()` and one replaceable pending request. `SkillsCatalogReadKey` is `{ agentDir: string; cwd: string; mutationGeneration: number }`; `SkillsCatalogSupersededError` has code `SKILLS_CATALOG_SUPERSEDED` and maps displaced non-aborted waiters to HTTP 503 with `retryable: true`. There is no busy/saturation error.
- Produces: a profile-scoped `CatalogGenerationStore` with `current(profile): Promise<number>`, `advanceDirectMutation(profile): Promise<number>`, and `acknowledge(request): Promise<SkillCatalogInvalidationResponse>`. All three methods use the same FIFO profile transaction queue and the same durable envelope; each transaction reloads the latest envelope under the queue before applying its change.
- Produces: durable mutation records keyed by `mutationId` with immutable `SkillCatalogMutationIdentity` fields, lifecycle `state`, `evidenceRevision`, `observedAt`, `configurationDigest`, and immutable `invocationStartedAt`. Require parseable timestamps and `observedAt`'s UTC instant to be greater than or equal to `invocationStartedAt`. Exact pending replays return the stored pending response, a lower evidence revision returns retryable `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE`, changed identity, invocation timestamp, or same-revision evidence returns `SKILLS_CATALOG_MUTATION_ID_CONFLICT`, and an accepted `FLUSHED` or `UNKNOWN_COMMITTED` record advances and stores one acknowledgement.
- Produces: `POST /skills/catalog-generation`, with full profile comparison, canonical `cwd` and settings-scope checks through `CheckedSettingsAdapter`, durable `mutationId` idempotency, HTTP 409 conflict and stale-evidence responses, and the resulting generation in the acknowledgement.

- [ ] **Step 1: Add generation, queue, settings, and state-machine tests**

Test loader results from global, project-local, explicitly configured, configured-package, and extension-contributed skill locations. Test exact-key coalescing, one active reload plus one replaceable pending key, supersession of every displaced non-aborted waiter with `SKILLS_CATALOG_SUPERSEDED`, removal of one aborted pending waiter without affecting other waiters, and rejection of a completed result after the shared generation advances. The queue has no saturation branch because every pending request is replaceable.

Test the checked settings adapter after construction, reload, and `flush()`. A drained `SettingsError` is a failure even when the SDK method resolves or returns a settings object. A missing settings file is an empty successful layer, while malformed or storage-failed global/project reads cannot authenticate an empty or retained layer. Test the exact digest algorithm (compact UTF-8 JSON, recursive lexicographic object-key sorting, array-order preservation, and JSON's undefined/null behavior), global and project canonical digests, and the `user`-to-`global` scope mapping. Through `skillsConfigRoutes`, assert a displaced waiter receives HTTP 503 with `code: "SKILLS_CATALOG_SUPERSEDED"` and `retryable: true`; an aborted waiter receives the existing cancellation result without rejecting the other waiter.

Test two distinct valid mutation IDs racing against one profile and receiving distinct monotonically increasing generations, duplicate concurrent requests receiving the same durable generation, and a direct skill mutation interleaved with an acknowledgement retaining both advances and the acknowledgement receipt. Test exact pending replay, same-revision changed-evidence conflict, changed-identity and changed-invocation-timestamp conflicts, lower-revision retryable stale evidence, higher-revision retry after a fresh observation, immutable `invocationStartedAt`, parseable timestamps, rejection when `observedAt` precedes `invocationStartedAt`, equality being accepted, one generation advance for accepted evidence, and reopening the store from disk.

Test durable publication barriers before and after rename. A failure before rename leaves the previous envelope authoritative and reports retryable failure. A failure after rename or during containing-directory sync preserves the complete new envelope when present and reports retryable failure without claiming success. Restart ignores unrenamed temporary files, validates the complete envelope, re-syncs the directory, and replays against the recovered latest state exactly once.

Test the acknowledgement recovery handlers deterministically. When sessiond returns `SKILLS_CATALOG_MUTATION_PENDING` after a digest mismatch, the outbox rereads settings through the checked observer for the record's immutable profile, `cwd`, and configuration scope, persists a strictly higher evidence revision while preserving the full mutation identity and original `invocationStartedAt`, then resends only the latest durable evidence. When sessiond returns retryable `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE`, reload the latest durable record before retrying; resend a newer durable revision unchanged, or take a fresh checked observation and durably publish a higher revision if the attempted revision is still current. Neither handler may call `mutate`. Cover restart with persisted pending evidence, eventual acknowledgement, and exactly one invocation of the original mutation.

```ts
expect(SkillsCatalogSupersededError.code).toBe("SKILLS_CATALOG_SUPERSEDED");
await expect(store.acknowledge(request)).resolves.toMatchObject({ acknowledged: true, mutationId: request.mutationId });
await expect(store.acknowledge({ ...request, operation: "pi-package-update" })).rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_ID_CONFLICT" });
await expect(store.acknowledge({ ...request, commitEvidence: { ...request.commitEvidence, evidenceRevision: 0 } }))
  .rejects.toMatchObject({ statusCode: 409, code: "SKILLS_CATALOG_MUTATION_STALE_EVIDENCE", retryable: true });
expect(first.invocationStartedAt).toBe(second.invocationStartedAt);
```

- [ ] **Step 2: Run the service, adapter, and store tests and confirm they fail**

Run `npm test -- --run src/server/skills/skillsConfigService.test.ts src/server/skills/checkedSettingsAdapter.test.ts src/server/skills/skillCatalogGenerationStore.test.ts src/server/skills/skillsConfigRoutes.test.ts`.
Expected result is missing generation, checked-settings, route, and serialized-transaction behavior.


- [ ] **Step 3: Implement shared generation authority, checked settings, and catalog admission**

Persist the generation and mutation records under `piWebUiDataDir()` in a versioned envelope. Serialize `current`, `advanceDirectMutation`, and `acknowledge` through one FIFO profile-scoped queue. Each transaction reloads the latest complete envelope before validating identity or evidence, calculates its generation from that latest value, applies its record, publishes the complete envelope, and releases the queue only after durable publication. No handler retains a generation snapshot across an asynchronous gap.

Publish with a unique temporary file in the envelope directory, a complete write, `FileHandle.sync()` on the temporary file, close, atomic rename, and `FileHandle.sync()` on the containing directory. Return success only after both sync barriers. A pre-rename failure leaves the previous envelope authoritative. A post-rename or directory-sync failure returns a retryable persistence error and does not claim the transaction, while restart validates and reuses the complete durable envelope. Direct skill install, update, and toggle advance this store only after their durable file operation succeeds, before the operation returns success.

Implement the checked settings adapter around every `SettingsManager` used by gateway and sessiond invalidation paths. `flushChecked()` awaits `flush()` and drains `drainErrors()`. `observeChecked()` creates or reloads the manager, drains construction and reload errors, distinguishes a missing settings file from parse or storage failure, and hashes only the requested successful global or project layer with the canonical JSON algorithm. Sessiond rejects evidence after any checked construction, reload, or layer-read error, even when the SDK returned an object.

Key catalog reloads by `(agentDir, cwd, mutationGeneration)`. Coalesce an identical pending key, replace a different pending key, settle all displaced non-aborted waiters with retryable `SKILLS_CATALOG_SUPERSEDED`, remove only an aborted waiter, and let an already-started `DefaultResourceLoader.reload()` finish. Capture the generation at read start and recheck it at completion so an acknowledgement or direct mutation invalidates earlier results.

- [ ] **Step 4: Implement the durable mutation state machine and internal route**

Store the immutable mutation identity and `invocationStartedAt` once when the request enters `INVOKING`. Require parseable `invocationStartedAt` and `observedAt` values and reject evidence whose observed UTC instant precedes the invocation instant; equal instants are valid. Permit only `FLUSHED` or evidence-backed `UNKNOWN_COMMITTED` requests to advance the generation. An exact replay of a durable pending record returns the same pending response without changing state. A lower `evidenceRevision` returns HTTP 409 `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE` with `retryable: true`; a higher revision updates only the evidence while preserving the original invocation timestamp. A matching later observation advances the generation once and stores the acknowledgement. A repeated acknowledged identity returns the original generation regardless of later evidence fields. Reject `PREPARED`, malformed state/evidence, changed immutable identity, changed invocation timestamp, and same-revision changed evidence with HTTP 409 `SKILLS_CATALOG_MUTATION_ID_CONFLICT`.

Map catalog supersession to HTTP 503 with `{ code: "SKILLS_CATALOG_SUPERSEDED", retryable: true }` for every displaced non-aborted waiter; remove only an aborted waiter without affecting the remaining waiters. Preserve the existing cancellation response for aborted reads. Register `POST /skills/catalog-generation` in sessiond, pass the same checked settings adapter and generation store to `SkillsConfigService`, and return the typed pending, stale-evidence, conflict, persistence, and acknowledgement responses without converting a persistence failure into success.

- [ ] **Step 5: Run focused tests and commit**

Run `npm test -- --run src/server/skills/skillsConfigService.test.ts src/server/skills/checkedSettingsAdapter.test.ts src/server/skills/skillCatalogGenerationStore.test.ts src/server/skills/skillsConfigRoutes.test.ts src/server/sessiond/sessionDaemonApp.originGuard.test.ts`.
Expected result is all new queue, settings, generation, evidence-revision, durability, route, and sessiond registration cases passing.

```bash
git add src/server/skills/skillsConfigService.ts src/server/skills/skillsConfigRoutes.ts src/server/sessiond.ts src/server/skills/skillCatalogGenerationStore.ts src/server/skills/skillCatalogGenerationStore.test.ts src/server/skills/checkedSettingsAdapter.ts src/server/skills/checkedSettingsAdapter.test.ts src/server/skills/skillsConfigService.test.ts src/server/skills/skillsConfigRoutes.test.ts
git commit -m "feat(sessiond): serialize skill catalog generations"
```

## Task 6: Build the durable gateway invalidation outbox

**Implementer tier:** Capable

**Ownership:** Own atomic outbox storage, mutation invocation fencing, crash recovery, acknowledgement retries, and outbox lifecycle.

**Depends on:** Task 1 and Task 5.

**Files:**

- Create: `src/server/skills/skillCatalogInvalidationOutbox.ts`
- Create: `src/server/skills/skillCatalogInvalidationOutbox.test.ts`
- Read for existing atomic-write pattern: `src/server/storage/projectStore.ts:301-350`

**Interfaces:**

- Consumes: `SkillCatalogMutationIdentity`, `SkillCatalogInvalidationRequest`, `SkillCatalogCommitEvidence`, `ActiveAgentProfileDescriptor`, an injected sessiond acknowledgement function, the checked settings observer from Task 5, and a fresh package-configuration observer for uncertain recovered mutations.
- Produces: `SkillCatalogMutationExecution<T> = { identity: SkillCatalogMutationIdentity; mutate: () => Promise<T> }` and `SkillCatalogInvalidationOutbox.executeMutation<T>(input: SkillCatalogMutationExecution<T>): Promise<T>`.
- Produces: `drain(profile: ActiveAgentProfileDescriptor): Promise<void>`, `hasPending(profile: ActiveAgentProfileDescriptor): boolean`, and `dispose(): void`. The outbox worker sends only catalog invalidations and never calls `mutate` during recovery or retry.
- Produces: durable records with `PREPARED/NOT_STARTED`, `PREPARED/INVOKING`, `FLUSHED`, `UNKNOWN_COMMITTED`, and `ABANDONED_BEFORE_MUTATION` states, preserving the immutable identity and `invocationStartedAt` while evidence revisions advance.

- [ ] **Step 1: Write state-transition, durability, error, and recovery tests**

Test that persistence failure before the invocation fence prevents `mutate`, a durable `NOT_STARTED` record is retired on recovery without calling the manager, and an `INVOKING` record recovers to `UNKNOWN_COMMITTED` with its original identity and `invocationStartedAt`. Test that a fresh checked configuration observation must confirm an uncertain mutation before acknowledgement, only `FLUSHED` or confirmed `UNKNOWN_COMMITTED` records are drainable, mutation runs once, acknowledged records are removed only after the acknowledgement and outbox state are durable, and shutdown preserves pending records.

Exercise the exact publication barriers with injected file handles. Hold the temporary-file `FileHandle.sync()` and containing-directory `FileHandle.sync()` and assert that `mutate` has not started until both complete. A failure before rename leaves the previous envelope and invokes no manager. A failure after rename or during directory sync returns a retryable persistence error, preserves the complete new envelope when present, and never invokes the manager a second time. Recovery ignores unrenamed temporary files, validates the complete envelope, and can retry acknowledgement without replaying the package operation.

Test a package-manager rejection after `INVOKING`. The outbox records a fresh evidence observation and enters `UNKNOWN_COMMITTED`. If acknowledgement succeeds, `executeMutation` rethrows the original manager error after the record is removed. If acknowledgement is unavailable, it returns the typed unknown-outcome error with the original `mutationId` and keeps the durable record pending.

```ts
await expect(outbox.executeMutation({ identity, mutate })).rejects.toThrow("manager failed");
expect(mutate).toHaveBeenCalledOnce();
expect(await reopened.hasPending(profile)).toBe(false);
await expect(outbox.executeMutation({ identity: secondIdentity, mutate })).rejects.toMatchObject({
  code: "PI_PACKAGE_MUTATION_UNKNOWN",
  mutationId: secondIdentity.mutationId,
  retryable: true,
});
```

- [ ] **Step 2: Run the outbox tests and confirm they fail**

Run `npm test -- --run src/server/skills/skillCatalogInvalidationOutbox.test.ts`.
Expected result is the missing outbox module and lifecycle contract.

- [ ] **Step 3: Implement atomic persistence and invocation fencing**

Store a versioned ordered record array under `piWebUiDataDir()` in `skill-catalog-invalidation-outbox.json`. Serialize in-process and cross-process access using the repository's file coordination convention. For every envelope publication, create a unique no-follow temporary file in the outbox directory, write the complete bytes, call `FileHandle.sync()` on the temporary file, close it, atomically rename it over the envelope path, then open and `FileHandle.sync()` the containing directory before treating the publication as durable.

Persist `PREPARED` with `invocationState: "NOT_STARTED"` before execution. Persist `INVOKING` with the original `invocationStartedAt` immediately before `mutate`, and call `mutate` only after that record has passed both sync barriers. Persist `FLUSHED` only after `mutate` resolves and the checked settings flush has completed. A failure before rename leaves the previous envelope authoritative. A failure after rename or during directory sync returns a retryable persistence error and preserves the complete new envelope when it exists. The outbox never replays `mutate` from an uncertain or recovered record.

- [ ] **Step 4: Implement recovery, worker retry, manager-error preservation, and disposal**

On startup, close `NOT_STARTED` records as `ABANDONED_BEFORE_MUTATION` and recover `INVOKING` records to `UNKNOWN_COMMITTED`. Ignore unrenamed temporary files, validate the complete envelope, and retain the original invocation identity and timestamp. Require a fresh checked package-configuration observation to confirm an uncertain mutation before it becomes eligible for sessiond acknowledgement. Drain eligible records on startup, sessiond reconnection, and after failed notification using 1, 2, 4, 8, 16, then 30 second delays. Keep the worker limited to invalidation and preserve pending records on `dispose()`.

Handle sessiond's typed responses without treating pending evidence as acknowledgement. On `SKILLS_CATALOG_MUTATION_PENDING` (including a digest mismatch), reread the settings owner identified by the immutable profile, canonical `cwd`, and configuration scope; persist the fresh digest and observation time at a strictly higher `evidenceRevision`, preserving all identity fields and the original `invocationStartedAt`, before resending. On retryable `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE`, reload the latest durable record first and resend its evidence if its revision is newer than the attempted revision; otherwise reread that same immutable settings owner, durably advance the revision, and resend the latest persisted evidence. If observation or publication fails, retain the record and keep applicable catalog reads blocked. All pending/stale recovery and worker retries are invalidation-only and must never replay `mutate`.

When `mutate` rejects after the `INVOKING` fence, wait for the package operation's quiescent boundary, record `UNKNOWN_COMMITTED`, observe settings, and attempt acknowledgement without replay. Return the original manager error after successful acknowledgement. If acknowledgement remains unavailable, return `PI_PACKAGE_MUTATION_UNKNOWN` with `mutationId` and `retryable: true` while retaining the record for later drain.

- [ ] **Step 5: Run the outbox tests and commit**

Run `npm test -- --run src/server/skills/skillCatalogInvalidationOutbox.test.ts`.
Expected result is all state-transition, recovery, retry, and exactly-once assertions passing.

```bash
git add src/server/skills/skillCatalogInvalidationOutbox.ts src/server/skills/skillCatalogInvalidationOutbox.test.ts
git commit -m "feat(server): persist skill catalog invalidations"
```

## Task 7: Route all Pi package mutations through the outbox

**Implementer tier:** Advanced

**Ownership:** Own exactly-once package mutation sequencing, durable config flush ordering, typed unknown outcomes, and package route error serialization.

**Depends on:** Task 1, Task 2, and Task 6.

**Files:**

- Modify: `src/server/piPackageService.ts:1-143`
- Modify: `src/server/piPackagePluginsConfigService.ts:1-409`
- Modify: `src/server/piPackageRoutes.ts:1-97`
- Modify: `src/server/piPackagePluginsConfigRoutes.ts:1-92`
- Test: `src/server/piPackageService.test.ts:1-265`
- Test: `src/server/piPackagePluginsConfigService.test.ts:1-192`
- Test: `src/server/piPackageRoutes.test.ts:1-126`
- Test: `src/server/piPackagePluginsConfigRoutes.test.ts:1-61`

**Interfaces:**

- Consumes: `SkillCatalogInvalidationOutbox.executeMutation<T>(input: SkillCatalogMutationExecution<T>): Promise<T>`, `SkillCatalogMutationIdentity`, `CheckedSettingsAdapter`, the complete active profile identity, and the package mutation identity/operation types from Task 1 and Task 5.
- Produces: `PiPackageService.list(cwd: string): Promise<PiPackagesResponse>`, `install(cwd: string, source: string): Promise<PiPackageMutationResponse>`, `remove(cwd: string, source: string, scope?: PiPackageScope): Promise<PiPackageMutationResponse>`, and `update(cwd: string, source?: string): Promise<PiPackageMutationResponse>`. Each call captures the normalized request `cwd` and active profile before entering the outbox.
- Produces: `PiPackagePluginsConfigService.list(cwd: string): Promise<PiPackagePluginsResponse>` and `mutate(request: PiPackagePluginMutationRequest): Promise<PiPackagePluginsResponse>`, where `PiPackagePluginMutationRequest` contains required `cwd`, `action`, optional `source`, and optional `scope`.
- Produces: outbox coordination for Pi package install, remove, update, enable, and disable across both package service families. Package operations run once, flush through `flushChecked()`, and acknowledge before plugin response shaping.
- Produces: typed `PI_PACKAGE_MUTATION_UNKNOWN` errors carrying `mutationId` and `retryable: true` only when invalidation acknowledgement remains unavailable. A manager rejection acknowledged conservatively rethrows the original manager error, and route handlers preserve it in the existing `{ error }` shape.

- [ ] **Step 1: Add service, workspace, sequencing, and error-path tests**

Cover every package operation listed in the mapping below with a required canonical `cwd`. For every row, assert the exact `SkillCatalogMutationIdentity` operation, `packageIdentity.kind`, source or `"*"` ID, selected scope, configuration-scope mapping, active profile, and captured `cwd` persisted before the manager is invoked. Assert package manager and `SettingsManager` construction use the captured request workspace and active profile, that a missing or malformed `cwd` is rejected by both package route families, and that a later workspace cannot receive the prior request's response.

Assert the outbox identity is durable before manager invocation, the operation runs once, `flushChecked()` drains `SettingsManager.drainErrors()` after every resolved flush, package configuration flush precedes acknowledgement, acknowledgement precedes `readPlugins()` shaping, and a shaping error after acknowledgement does not repeat the mutation. Assert construction, reload, layer-read, and flush errors never authenticate commit evidence.

Exercise the quiescent update adapter. Read checked global and project entries, process each `(source, scope)` sequentially with one real `cwd` and `agentDir` per invocation, await each package worker before starting the next, stop starting later entries after the first rejection, wait for the active worker to settle, keep the `INVOKING` fence and catalog-read block until that boundary settles, and return the first original error. Test both npm and git worker rejection paths.

Assert a manager rejection after the invocation fence records `UNKNOWN_COMMITTED` without replaying the operation. When acknowledgement succeeds, the service returns the original manager error. When acknowledgement is unavailable, the service returns `{ code: "PI_PACKAGE_MUTATION_UNKNOWN", mutationId, retryable: true }` and retains the outbox record. Assert both route families serialize that typed unknown result and preserve ordinary validation, manager, and response-shaping errors.

```ts
await expect(service.update("/workspace", "owner/pkg")).rejects.toThrow("original manager error");
expect(manager.update).toHaveBeenCalledOnce();
expect(laterManager.update).not.toHaveBeenCalled();
expect(outbox.executeMutation).toHaveBeenCalledWith(expect.objectContaining({ identity: expect.objectContaining({ cwd: "/workspace" }) }));
```

- [ ] **Step 2: Run focused tests and confirm they fail**

Run `npm test -- --run src/server/piPackageService.test.ts src/server/piPackagePluginsConfigService.test.ts src/server/piPackageRoutes.test.ts src/server/piPackagePluginsConfigRoutes.test.ts`.
Expected result is missing outbox coordination or structured unknown outcomes.

- [ ] **Step 3: Integrate package service mutation boundaries**

Require and normalize `cwd` at every list and mutation boundary. The `/pi-packages` GET route accepts `cwd` as a required query value. Install, remove, and update bodies carry required `cwd`, and package-plugin mutations continue to carry required `cwd`. The active-profile wrapper captures the complete profile descriptor and canonical workspace path at admission. It constructs `SettingsManager` and `DefaultPackageManager` for that request `cwd` and never falls back to a captured `process.cwd()`.

Allocate the mutation ID inside the gateway coordinator and never accept one from the browser. Build the immutable identity with the active profile, `packageIdentity.kind: "pi-package"`, the operation, canonical `cwd`, and effective configuration scope, then call `executeMutation({ identity, mutate })` exactly once. Use this exact identity mapping (the `id` is the source except update-all, where it is `"*"`; preserve the resolved scope in `packageIdentity.scope`):

| Service operation | `operation` | `packageIdentity` |
| --- | --- | --- |
| `PiPackageService.install(cwd, source)` | `pi-package-install` | `{ kind: "pi-package", id: source, scope: "user" }` |
| `PiPackageService.remove(cwd, source, scope)` | `pi-package-remove` | `{ kind: "pi-package", id: source, scope: requested scope }` |
| `PiPackageService.update(cwd, source?)` | `pi-package-update` | `{ kind: "pi-package", id: source ?? "*", scope: "user" }` |
| package-plugin `install(source, scope)` | `pi-package-install` | `{ kind: "pi-package", id: source, scope: selected scope }` |
| package-plugin `remove(source, scope)` | `pi-package-remove` | `{ kind: "pi-package", id: source, scope: selected scope }` |
| package-plugin `update(source?, scope)` | `pi-package-update` | `{ kind: "pi-package", id: source ?? "*", scope: selected scope }` |
| package-plugin `enable(source, scope)` | `pi-package-enable` | `{ kind: "pi-package", id: source, scope: selected scope }` |
| package-plugin `disable(source, scope)` | `pi-package-disable` | `{ kind: "pi-package", id: source, scope: selected scope }` |

Set `configurationScope` from the effective settings layer: `user` maps to `global`, `project` maps to `project`, and a `global` scope maps to `global`; the evidence `cwd` remains the exact canonical request workspace even when hashing global settings. Use `flushChecked()` after successful package persistence. For package-plugin settings operations, flush `PiPackagePluginsSettingsManager` before the wrapped mutation resolves so acknowledgement follows durable configuration.

For update-all and configured source updates, use the checked global/project settings snapshot and process each `(source, scope)` entry sequentially. Construct a read-only settings view containing only the current entry in its original scope, await that one `update(source)` and all workers it started, then begin the next entry. On rejection, stop starting later entries, await the active entry's quiescent completion, record `UNKNOWN_COMMITTED`, and preserve the first manager error after conservative acknowledgement. The outbox fence and applicable catalog-read block remain until this quiescent boundary resolves.

- [ ] **Step 4: Preserve typed errors at HTTP routes**

Normalize and validate the required workspace `cwd` before service dispatch and preserve it through local and remote machine requests. Add the same unknown-outcome response shape to both package route families. If the manager rejected after the invocation fence but invalidation acknowledgement succeeded, return the original manager error through the existing `{ error }` response path. Return `PI_PACKAGE_MUTATION_UNKNOWN` with its `mutationId` and `retryable: true` only when acknowledgement is unavailable. Keep ordinary validation, settings persistence, manager, and response-shaping errors on their existing compatibility path.

- [ ] **Step 5: Run focused tests and commit**

Run the focused command from Step 2.
Expected result is ordering, exactly-once, typed-error, and legacy-error behavior passing.

```bash
git add src/server/piPackageService.ts src/server/piPackagePluginsConfigService.ts src/server/piPackageRoutes.ts src/server/piPackagePluginsConfigRoutes.ts src/server/piPackageService.test.ts src/server/piPackagePluginsConfigService.test.ts src/server/piPackageRoutes.test.ts src/server/piPackagePluginsConfigRoutes.test.ts
git commit -m "feat(server): invalidate skill catalogs after package mutations"
```

## Task 8: Compose gateway invalidation, recovery, and catalog gates

**Implementer tier:** Capable

**Ownership:** Own gateway outbox composition, sessiond acknowledgement transport, mutation-profile routing, startup/reconnect draining, and pre-catalog list gates.

**Depends on:** Task 4, Task 5, Task 6, and Task 7.

**Files:**

- Modify: `src/server/app.ts:1-80,297-448`
- Modify: `src/server/sessiond/sessionProxyRoutes.ts:1-183`
- Modify: `src/sessiond/sessionDaemonClient.ts:1-229`
- Modify: `src/server/app.skillsConfig.test.ts:1-69`
- Test: `src/server/app.remoteProxy.test.ts:1-950`
- Test: `src/sessiond/sessionDaemonClient.test.ts:1-220`
- Create: `src/server/skills/skillCatalogInvalidation.integration.test.ts`

**Interfaces:**

- Consumes: `SkillCatalogInvalidationOutbox` from Task 6, outbox-aware package services from Task 7, `CheckedSettingsAdapter`, `SkillCatalogInvalidationRequest/Response`, `ActiveAgentProfileDescriptor`, and the catalog read generation/target checks from Task 5.
- Produces: a typed `SessionDaemonClient.acknowledgeSkillCatalogMutation(request: SkillCatalogInvalidationRequest): Promise<SkillCatalogInvalidationResponse>` call and a gateway-owned outbox wired into `buildApp`.
- Produces: catalog list gates for skills, Pi packages, and package plugins that drain only the active profile's applicable records. `PREPARED/NOT_STARTED` records do not block catalog reads because no package operation has begun; `INVOKING`, `FLUSHED`, and `UNKNOWN_COMMITTED` records block applicable reads until acknowledgement. Return retryable pending or unknown-outcome errors when acknowledgement is unavailable. A gate captures the profile, canonical `cwd`, and generation before the read and rechecks all three before publication.
- Produces: gateway composition of Task 6's digest-mismatch and stale-evidence recovery handlers for startup, reconnection, explicit drain, and catalog-list gates. Pending and retryable stale-evidence responses remain unacknowledged until a later durable evidence revision receives the one sessiond generation acknowledgement; recovery never invokes the package mutation.

- [ ] **Step 1: Add composition, fencing, and profile-isolation tests**

Test startup draining, sessiond reconnection draining, the exact retry schedule after acknowledgement failure, preservation across shutdown, blocking of `GET /skills`, package, and package-plugin catalogs behind applicable `INVOKING`, `FLUSHED`, and `UNKNOWN_COMMITTED` records, and a later list exposing the changed catalog after acknowledgement. Verify `NOT_STARTED` records do not block reads, while a read begun with `NOT_STARTED` is fenced if the record enters `INVOKING` before that read resolves. Verify a remote machine uses its own gateway outbox, active profile, canonical workspace, and sessiond.

Start a catalog read while an applicable `NOT_STARTED` record exists, advance it to `INVOKING` before the deferred loader resolves, and assert the read cannot publish its pre-mutation result. Recheck outbox lifecycle, profile, `cwd`, and generation after the read resolves; return a retryable pending or unknown-outcome error and require a fresh read after acknowledgement. Verify the same fence for a direct skill mutation advancing the shared generation.

In `skillCatalogInvalidation.integration.test.ts`, add deterministic gateway regressions for (1) a sessiond digest mismatch returning `SKILLS_CATALOG_MUTATION_PENDING`, with evidence durably pending across gateway disposal/restart and startup drain; after the settings owner converges, assert the gateway rereads that same immutable owner, durably advances `evidenceRevision` without changing identity or `invocationStartedAt`, and eventually receives acknowledgement; and (2) retryable stale evidence, asserting the gateway reloads the latest durable outbox record and resends its newest evidence (or durably creates a higher revision from a fresh observation when no newer record exists). In each regression, assert exactly one catalog-generation advance and exactly one original package-manager invocation, including across restart and every retry.

- [ ] **Step 2: Run the focused composition tests and confirm they fail**

Run `npm test -- --run src/server/app.skillsConfig.test.ts src/server/skills/skillCatalogInvalidation.integration.test.ts src/server/app.remoteProxy.test.ts src/sessiond/sessionDaemonClient.test.ts`.
Expected result is missing outbox composition or catalog gating.

- [ ] **Step 3: Wire the active-profile coordinator**

Construct the outbox with the durable PI WEBUI data directory and `SessionDaemonClient` acknowledgement adapter in `buildApp`. Inject the outbox and Task 6's checked-observer-backed pending/stale recovery handlers into both package mutation services. Preserve the typed retryable `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE` code, mutation ID, and retryability from sessiond through `SessionDaemonClient` so the outbox can select the stale-evidence handler instead of treating it as an unclassified transport failure. Drain at startup and after sessiond reconnection. Pass the active profile and outbox to the gateway catalog-list path. Recovery composition must only reread and republish evidence; it must not re-enter either package mutation service's `mutate` callback.

- [ ] **Step 4: Enforce list ordering, workspace/profile routing, and retryable errors**

Before forwarding `GET /skills`, `GET` package, or `GET` package-plugin catalog requests, drain the matching active profile's eligible invalidations using the request's canonical workspace `cwd`. `PREPARED/NOT_STARTED` records are not a read gate; return retryable pending or unknown-outcome errors only while an applicable `INVOKING`, `FLUSHED`, or `UNKNOWN_COMMITTED` record remains unacknowledged. Never rerun the package operation from the outbox.

Capture the active profile, `cwd`, and catalog generation before starting each loader or package read. After the read resolves, recheck the same profile and workspace, the shared generation, and the outbox lifecycle. If a read began while `NOT_STARTED` and the record entered `INVOKING`, discard its result and return retryable pending or unknown outcome even when the loader response succeeded. A later acknowledged generation starts a new read and can publish the changed catalog.

- [ ] **Step 5: Run focused tests and commit**

Run the focused command from Step 2.
Expected result is startup, reconnection, list-ordering, and remote-profile tests passing.

```bash
git add src/server/app.ts src/server/sessiond/sessionProxyRoutes.ts src/sessiond/sessionDaemonClient.ts src/server/app.skillsConfig.test.ts src/server/app.remoteProxy.test.ts src/sessiond/sessionDaemonClient.test.ts src/server/skills/skillCatalogInvalidation.integration.test.ts
git commit -m "feat(server): compose catalog invalidation recovery"
```

## Task 9: Propagate graph probe cache bypass through the resolver adapters

**Implementer tier:** Advanced

**Ownership:** Own resolver classification-cache bypass and request-cache propagation for file and URL probes and reads.

**Depends on:** Task 1 and Task 2.

**Files:**

- Modify: `pi-webui-plugins/session-graph/graphResolver.ts:1-179`
- Modify: `src/client/src/controllers/sessionLinksController.ts:90-110,280-325,560-680`
- Modify: `src/client/src/api/clients.ts:500-520`
- Test: `pi-webui-plugins/session-graph/linkedGraph.test.ts:1-426`
- Test: `src/client/src/controllers/sessionLinksController.test.ts:1-989`

**Interfaces:**

- Consumes: `PluginSessionProbeOptions` and `PluginSessionGraphResolution` from Task 1.
- Produces: `GraphResolution` as the shared `PluginSessionGraphResolution` and probe/read options carrying `bypassCache` and `signal`.
- Produces: `probeSessionLinkUrl(link, maxBytes, options?)`, with `fetchExternal(..., bypassCache ? "no-store" : "default")`.

- [ ] **Step 1: Write resolver and adapter regression tests**

Cover a graph in an extensionless file, an extensionless HTTP URL, misleading graph words in labels and filenames, graphless content, and forwarding `bypassCache` to both probe and read. Through the actual controller adapter and resolver, observe URL request cache mode as `"no-store"` for bypass and `"default"` ordinarily. Add the regression where an ordinary cached URL probe first records a failure, the same target becomes readable, and a subsequent `bypassCache: true` pass skips the classification cache, sends `cache: "no-store"`, and resolves `ready` from the new response. Confirm file authorization and byte limits remain enforced.

```ts
expect(probe).toHaveBeenCalledWith(link, expect.objectContaining({ bypassCache: true }));
expect(read).toHaveBeenCalledWith(link, expect.objectContaining({ bypassCache: true }));
```

- [ ] **Step 2: Run focused tests and confirm they fail**

Run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionLinksController.test.ts`.
Expected result is missing resolver bypass options or incorrect fetch cache mode.

- [ ] **Step 3: Thread the option through every adapter**

Pass `ClassificationOptions.bypassCache` into each resolver probe and its corresponding full read. Skip the classification cache on bypass passes. Preserve it through `SessionLinksController.probe`, `probeSessionLinkUrl`, and the sessions API artifact-probe helper. Keep URL credentials, redirects, content checks, deadlines, and file authorization unchanged.

- [ ] **Step 4: Run focused tests and commit**

Run the focused command from Step 2.
Expected result is content classification and cache-mode observations passing through the real adapters.

```bash
git add pi-webui-plugins/session-graph/graphResolver.ts src/client/src/controllers/sessionLinksController.ts src/client/src/api/clients.ts pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionLinksController.test.ts
git commit -m "fix(session-graph): bypass caches during revalidation"
```

## Task 10: Implement Project Manager skill availability controller

**Implementer tier:** Advanced

**Ownership:** Own target-scoped catalog and active-session resource reads, canonical skill matching, request supersession, and tri-state availability.

**Depends on:** Task 1 and Task 2.

**Files:**

- Create: `src/client/src/controllers/projectManagerSkillController.ts`
- Create: `src/client/src/controllers/projectManagerSkillController.test.ts`

**Interfaces:**

- Consumes: `SelectedFeatureTarget`, `selectedFeatureTargetKey`, `skillsConfigApi.list(cwd, machineId, signal)`, and `sessionsApi.skillResources(sessionId, cwd, machineId, signal)`.
- Produces the exact exported controller contracts:

```ts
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
```
`setTarget` clears synchronously, increments request ownership, and aborts the prior request. Catalog reads are serialized to one active request plus one replaceable latest target; every publication check uses request ID and the complete target key. The catalog adapter is `skillsConfigApi.list(cwd, machineId, signal)` and the default resource adapter is `sessionsApi.skillResources(sessionId, cwd, machineId, signal)`. Positive discovery requires the canonical catalog match or a verified temporary `extension:` resource, or a user/project resource whose name and normalized file path exactly match the fresh catalog.

- [ ] **Step 1: Write controller tests with controlled requests**

Cover canonical name matching, filename and description decoys, explicit-path catalog matching with normalized file paths, accepted and rejected temporary sources, archived sessions skipping active-resource reads, live negative catalog results awaiting a ready resource response, undefined while pending or failed, request cancellation on target change, late same-target request suppression, one active catalog request plus one latest target, trailing refresh, a refresh requested after `document.visibilityState` returns to `"visible"`, and remote machine IDs. Assert that a visibility refresh is trailing, cannot join a catalog request started before a mutation generation advance, and publishes only for the current full target key.

```ts
expect(controller.value()).toBeUndefined();
controller.setTarget(archivedTarget);
await flushPromises();
expect(sessionResources).not.toHaveBeenCalled();
expect(controller.value()).toBe(false);
const visibleRefresh = controller.refresh();
expect(controller.value()).toBeUndefined();
await visibleRefresh;
expect(catalog).toHaveBeenCalledTimes(2);
```

- [ ] **Step 2: Run the new controller tests and confirm they fail**

Run `npm test -- --run src/client/src/controllers/projectManagerSkillController.test.ts`.
Expected result is the missing controller module and target lifecycle behavior.

- [ ] **Step 3: Implement catalog-first discovery and publication ownership**

Clear the projection synchronously on target change. Read the machine/workspace catalog first, accept the canonical trimmed case-insensitive name, then read active-session resources only for a live selected session after catalog miss. Apply the source rules exactly. Coalesce same-target refreshes, keep one catalog request active across target changes, replace the queued target with the latest, and publish only for the current request ID and full target key. Expose `refresh()` as the trailing entry point used by mutation acknowledgements, readiness callbacks, and `document.visibilityState === "visible"`; it must start only after any pre-existing read settles and must recheck the current generation through the catalog gate.

- [ ] **Step 4: Run the new controller tests and commit**

Run `npm test -- --run src/client/src/controllers/projectManagerSkillController.test.ts`.
Expected result is all target, provenance, cancellation, and trailing-read cases passing.

```bash
git add src/client/src/controllers/projectManagerSkillController.ts src/client/src/controllers/projectManagerSkillController.test.ts
git commit -m "feat(client): discover project manager skill availability"
```

## Task 11: Notify skill discovery after session readiness and recovery

**Implementer tier:** Advanced

**Ownership:** Own selected-session readiness notifications after initial selection, successful recovery refresh, and successful in-place reload.

**Depends on:** Task 1 and Task 10.

**Files:**

- Modify: `src/client/src/controllers/sessionController.ts:68-82,116-135,570-660,875-910,1800-1865`
- Test: `src/client/src/controllers/sessionController.refresh.test.ts:1-190`
- Test: `src/client/src/controllers/sessionController.reloadSelection.test.ts:1-156`

**Interfaces:**

- Consumes: existing `SessionControllerDependencies.onSelectedSessionReady` and `ProjectManagerSkillController.notifySelectedSessionRuntimeReady()` from Task 10.
- Produces: `SelectedSessionReady` with `machineId`, `session`, and optional `selectionSeq` when available.
- Produces: a readiness callback after successful selected-session recovery refresh and a successful current-session `/reload`, with stale selection completions ignored.

- [ ] **Step 1: Add readiness callback tests**

Assert the callback fires after the selected refresh succeeds, after a successful recovery refresh for the still-selected session, and after successful `/reload`. Assert failures and a reload completion for a no-longer-selected session do not publish readiness.

```ts
expect(ready).toEqual([{ machineId: "local", session: oldSession, selectionSeq: expect.any(Number) }]);
```

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run src/client/src/controllers/sessionController.refresh.test.ts src/client/src/controllers/sessionController.reloadSelection.test.ts`.
Expected result is missing recovery/reload readiness notifications or stale callback behavior.

- [ ] **Step 3: Add callbacks at authoritative completion points**

Call `onSelectedSessionReady` only after `requestSelectedSessionRefresh` resolves successfully and `isCurrentRefreshTarget(target)` remains true. In `deliverCommandToSession`, recognize an exact `/reload` command and notify after a successful result only while the same machine/session and selection sequence remain current. Include `selectionSeq` where the caller owns it.

- [ ] **Step 4: Run focused tests and commit**

Run the focused command from Step 2.
Expected result is initial, recovery, reload, and stale-selection callback behavior passing.

```bash
git add src/client/src/controllers/sessionController.ts src/client/src/controllers/sessionController.refresh.test.ts src/client/src/controllers/sessionController.reloadSelection.test.ts
git commit -m "feat(client): signal selected session resource readiness"
```

## Task 12: Implement host-owned graph availability controller

**Implementer tier:** Advanced

**Ownership:** Own graph resolver lifecycle, link-set identity, fixed-delay revalidation, deadlines, owner visibility, and one shared graph projection.

**Depends on:** Task 1 and Task 9.

**Files:**

- Create: `src/client/src/controllers/sessionGraphAvailabilityController.ts`
- Create: `src/client/src/controllers/sessionGraphAvailabilityController.test.ts`

**Interfaces:**

- Consumes: `SelectedFeatureTarget`, `PluginSessionLinks`, `resolveLatestGraph`, and `createCachedGraphResolver`.
- Produces the exact exported contracts:

```ts
export interface SessionGraphAvailabilityControllerDependencies {
  resolveLatestGraph?: typeof resolveLatestGraph;
  createResolver?: typeof createCachedGraphResolver;
  now?: () => number;
  setTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof globalThis.setTimeout>;
  clearTimeout?: (timer: ReturnType<typeof globalThis.setTimeout>) => void;
  onChange?: (value: PluginSessionGraphAvailability) => void;
}
export interface SessionGraphAvailabilityController {
  setTarget(target: SelectedFeatureTarget | undefined, links: PluginSessionLinks | undefined): void;
  setOwners(owners: { readonly railVisible: boolean; readonly dialogVisible: boolean; readonly documentVisible: boolean }): void;
  refresh(): Promise<void>;
  snapshot(): PluginSessionGraphAvailability;
  dispose(): void;
}
```
- Produces: `graphLinkSetKey(snapshot): string` over `machineId`, `sessionId`, `branchEpoch`, and ordered link `id`, `target`, `kind`, `firstOrdinal`, and `lastOrdinal`; it excludes `revision` and `messageCount`.

- [ ] **Step 1: Write deterministic controller tests**

Use injected timers and controlled promises. Cover ready and incomplete source snapshots, all absent-badge states, status-only invalidation, message-only revision stability, target and service changes, stale completion, manual refresh ordering, bypass options, one shared result, 30-second post-settlement scheduling, the 30-second total deadline, late result rejection, hidden document/owners, and dialog ownership after rail visibility ends. For both `scan-budget` and `journal-overflow`, admit one incomplete source snapshot, resolve that admitted operation to a ready graph, and assert the published projection is ready and carries `sourceSnapshot.status === "incomplete"` plus that exact snapshot's `incompleteReason`. Publish a newer snapshot while the original resolution is settling and assert it cannot overwrite the projection's source metadata before the new resolution is admitted. Verify manual refresh order with a controlled `PluginSessionLinks.refresh()` and an ordered event log: the daemon refresh starts and merges the authoritative snapshot before `resolveLatestGraph` is invoked with `bypassCache: true`; a newer manual refresh supersedes the older refresh, and the older completion cannot publish.

- [ ] **Step 2: Run the new controller tests and confirm they fail**

Run `npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts`.
Expected result is the missing controller and lifecycle contract.

- [ ] **Step 3: Implement one operation owner**

Subscribe once to the current links service. Resolve only `ready` or `incomplete` snapshots, retire work on scope, status, service, or link-set change, and publish only when the operation token and all admitted identities still match. Copy `sourceSnapshot.status` and `sourceSnapshot.incompleteReason` from the exact admitted snapshot into every published availability projection, including a ready resolution from an incomplete snapshot. `refresh()` must first call and await `PluginSessionLinks.refresh()` so the authoritative daemon response is merged; then capture the resulting current snapshot and resolve it with `bypassCache: true`. Give each manual refresh its own token so a newer request retires the older one and blocks late publication. Snapshot-driven passes use `bypassCache: false`, scheduled revalidation uses `true`, and the resolver classification cache is skipped on bypass passes. Enforce fixed-delay scheduling after settlement and abort on the 30-second deadline.

- [ ] **Step 4: Run the new controller tests and commit**

Run `npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts`.
Expected result is deterministic timing, cancellation, and shared projection assertions passing.

```bash
git add src/client/src/controllers/sessionGraphAvailabilityController.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts
git commit -m "feat(client): resolve session graph availability"
```

## Task 13: Add Activity Rail availability badge behavior

**Implementer tier:** Advanced

**Ownership:** Own synchronous rail badge projection, accessible badge labels, dot styling, Settings focus access, and Session Graph skill-gated contribution callbacks.

**Depends on:** Task 1 and Task 12.

**Files:**

- Modify: `src/client/src/plugins/activityRail.ts:1-71`
- Modify: `src/client/src/components/ActivityRail.ts:1-40,430-505,560-618`
- Modify: `pi-webui-plugins/session-graph/pi-webui-plugin.ts:1-24`
- Test: `src/client/src/components/ActivityRail.test.ts:1-729`
- Test: `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts:1-200`

**Interfaces:**

- Consumes: `ActivityRailContribution.badgeLabel`, `ActivityRailContext.sessionGraphResolution`, and `PluginRuntimeState.projectManagerSkillInstalled` from Task 1.
- Produces: `ActivityRailDisplayItem.badgeLabel`, copied by `visibleActivityRailItems`, and a focus method for the always-present desktop Settings button.
- Produces: a Session Graph contribution visible only when a session, session-link service, and `projectManagerSkillInstalled === true` exist. Its badge returns the decorative dot only when the availability and nested resolution are both `ready`.

- [ ] **Step 1: Add rail and plugin tests**

Cover contribution visibility while skill availability is undefined, false, and true; dot only when both ready statuses are present; accessible label appended only with a badge; unchanged generic count labels; and Settings focus targeting.

```ts
expect(pluginAriaLabel({ title: "Progress graph", badge: dot, badgeLabel: "progress graph available" }))
  .toBe("Progress graph, progress graph available");
expect(pluginAriaLabel({ title: "Progress graph", badge: undefined, badgeLabel: "progress graph available" }))
  .toBe("Progress graph");
```

- [ ] **Step 2: Run focused rail and plugin tests and confirm they fail**

Run `npm test -- --run src/client/src/components/ActivityRail.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`.
Expected result is missing label projection, plugin visibility, and availability dot behavior.

- [ ] **Step 3: Implement the contribution and accessible marker**

Copy `badgeLabel` through the display projection. Render the 8px circular availability dot at the upper-right with the active accent border and success surface fill. Keep the dot `aria-hidden="true"`, and include its label in the rail button's accessible name only while present. Keep count badge dimensions and behavior unchanged.

- [ ] **Step 4: Run focused tests and commit**

Run the focused command from Step 2.
Expected result is Session Graph gating, dot, accessible naming, and existing count badge tests passing.

```bash
git add src/client/src/plugins/activityRail.ts src/client/src/components/ActivityRail.ts pi-webui-plugins/session-graph/pi-webui-plugin.ts src/client/src/components/ActivityRail.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
git commit -m "feat(activity-rail): show session graph availability"
```

## Task 14: Make the graph panel consume the host projection and theme

**Implementer tier:** Advanced

**Ownership:** Own graph panel rendering from shared host state, host-delegated Refresh, theme tokens, and focus/scroll continuity.

**Depends on:** Task 1, Task 9, and Task 12.

**Files:**

- Modify: `pi-webui-plugins/session-graph/linkedGraphElement.ts:1-426`
- Test: `pi-webui-plugins/session-graph/linkedGraph.test.ts:1-426`

**Interfaces:**

- Consumes: `ActivityRailContext.sessionGraphResolution` and `ActivityRailHost.refreshSessionGraph` from Task 1.
- Produces: a graph element that reads the shared projection and delegates Refresh to the host. It does not create a resolver, subscribe to link snapshots, or start an independent graph read.
- Produces: graph surface `--pi-bg`, border `--pi-border-muted`, primary text `--pi-text`, secondary text `--pi-text-secondary`, warning `--pi-warning`, error `--pi-danger`, and neutral raised surface `--pi-surface`.

- [ ] **Step 1: Add rendering, Refresh, theme, focus, and scroll tests**

Assert the panel reflects each shared resolution state, invokes the host Refresh callback, uses only supported theme tokens, preserves `<pre>` whitespace and horizontal overflow, retains the 719px metadata breakpoint and columns, preserves focus and scroll on unchanged publication, and focuses the heading when a new graph removes the focused action. Assert the graph edge fade ends in `var(--pi-bg)` and does not use a separate or undefined surface token.

```ts
expect(graphStyle).toContain("background: var(--pi-bg)");
expect(graphStyle).toContain("border: 1px solid var(--pi-border-muted)");
expect(graphStyle).toMatch(/linear-gradient\([^)]*var\(--pi-bg\)/u);
expect(graphStyle).not.toMatch(/--surface-raised|--text-primary|--text-secondary|--text-warning|--text-danger/u);
```

- [ ] **Step 2: Run the focused graph test and confirm it fails**

Run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts`.
Expected result is duplicated resolver state, missing host Refresh wiring, or unsupported theme token assertions.

- [ ] **Step 3: Render the host projection and preserve existing panel behavior**

Replace plugin-owned resolution with `context.sessionGraphResolution`. Invoke `context.host.refreshSessionGraph?.()` from Refresh. Keep existing graph rows, metadata, copy/open actions, `white-space: pre`, horizontal scrolling, and responsive layout. Retain focus and scroll when unchanged content is republished. Apply `--pi-bg` to the graph surface and the edge fade, ending the fade in the same `var(--pi-bg)` token.

- [ ] **Step 4: Run the focused graph test and commit**

Run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts`.
Expected result is shared projection, refresh delegation, theme, and layout tests passing.

```bash
git add pi-webui-plugins/session-graph/linkedGraphElement.ts pi-webui-plugins/session-graph/linkedGraph.test.ts
git commit -m "fix(session-graph): use theme tokens and shared resolution"
```

## Task 15: Integrate the two controllers and captured graph dialog in PiWebUiApp

**Implementer tier:** Capable

**Ownership:** Own host controller construction/disposal, selected target synchronization, runtime state projection, controller visibility owners, captured active-dialog lookup, and focus restoration.

**Depends on:** Task 2, Task 3, Task 4, Task 10, Task 11, Task 12, Task 13, and Task 14.

**Files:**

- Modify: `src/client/src/components/PiWebUiApp.ts:1-120,190-220,300-370,620-750,840-930,4070-4250,5980-6030`
- Modify: `src/client/src/components/PluginActivityDialog.ts:1-118`
- Test: `src/client/src/components/PiWebUiApp.activityRail.test.ts:1-524`
- Test: `src/client/src/components/PiWebUiApp.activityRail.focus.test.ts:1-253`
- Test: `src/client/src/components/PluginActivityDialog.test.ts:1-250`

**Interfaces:**

- Consumes: `ProjectManagerSkillController`, `SessionGraphAvailabilityController`, `SelectedFeatureTarget`, selected-session readiness callbacks, and the Task 1 plugin projections.
- Produces: controller ownership bound to machine, project, workspace, workspace path, session, and archive identity. A target change retires requests and clears the skill projection synchronously.
- Produces: `ActivityRailContext.sessionGraphResolution` and `host.refreshSessionGraph()` from the graph controller's single projection.
- Produces: captured active-dialog identity `{ contributionId, contribution, generation, target }` resolved by current plugin instance identity without re-running the tray visibility predicate.

- [ ] **Step 1: Add real DOM host integration tests**

Cover controller lifecycle on app connect/disconnect; target changes clearing prior skill state; a `visibilitychange` to `document.visibilityState === "visible"` starting one trailing skill refresh for the current target; graph polling while either rail or dialog owns it; a mounted graph element remaining connected during same-target pending, failed, and negative skill refreshes; Refresh still working while the rail contribution is hidden; scope changes and plugin-instance unload closing the dialog; focus restoration to the original button, compact launcher, or desktop Settings button; and `scan-budget` and `journal-overflow` warnings rendered from the exact `sourceSnapshot` projection produced by the graph controller.

```ts
expect(graphElement.isConnected).toBe(true);
documentVisibility("visible");
await app.updateComplete;
expect(skillCatalog).toHaveBeenCalledTimes(1);
resolveSkillRefresh(false);
await app.updateComplete;
expect(graphElement.textContent).toContain("scan-budget");
expect(graphElement.isConnected).toBe(true);
```

- [ ] **Step 2: Run focused host tests and confirm they fail**

Run `npm test -- --run src/client/src/components/PiWebUiApp.activityRail.test.ts src/client/src/components/PiWebUiApp.activityRail.focus.test.ts src/client/src/components/PluginActivityDialog.test.ts`.
Expected result is no host-owned controller projection and same-target hidden-dialog closure.

- [ ] **Step 3: Wire controller lifecycle, visibility refresh, and plugin context**

Construct the controllers with `skillsConfigApi`, `sessionsApi`, `resolveLatestGraph`, and existing session links adapters. Synchronize target from selected state and session-links service. Call skill readiness after `onSelectedSessionReady`. Register a `visibilitychange` listener while connected and call `ProjectManagerSkillController.refresh()` once when the document becomes visible, using the current target and existing request ownership. Remove the listener on disconnect so a hidden or detached app cannot publish. Derive `railVisible` from the qualified contribution and current host eligibility, `dialogVisible` from the captured active dialog, and `documentVisible` from document visibility. Keep graph polling active when the rail becomes hidden while the dialog remains mounted.

- [ ] **Step 4: Resolve active dialogs by captured instance and target**

Capture contribution ID, object identity, generation, and target when opening. Resolve an existing dialog from the current registry entry with matching instance identity, without applying the tray `visible` predicate. Continue applying visibility when opening. Close on target identity change or plugin unload. Restore focus after the dialog generation closes, with the desktop Settings button and compact launcher as specified.

- [ ] **Step 5: Run focused tests and commit**

Run the focused command from Step 2.
Expected result is same-target dialog retention, scope-bound closure, shared graph projection, and focus tests passing.

```bash
git add src/client/src/components/PiWebUiApp.ts src/client/src/components/PluginActivityDialog.ts src/client/src/components/PiWebUiApp.activityRail.test.ts src/client/src/components/PiWebUiApp.activityRail.focus.test.ts src/client/src/components/PluginActivityDialog.test.ts
git commit -m "feat(client): own session graph and skill controllers"
```

## Task 16: Trigger trailing skill refresh after user mutations

**Implementer tier:** Advanced

**Ownership:** Own client callbacks after successful skill and Pi package mutations, plus preservation of unknown package mutation identity for recovery.

**Depends on:** Task 2, Task 7, Task 8, Task 10, and Task 15.

**Files:**

- Modify: `src/client/src/components/SkillsConfigDialog.ts:1-120,180-360,500-710`
- Modify: `src/client/src/components/SettingsDialog.ts:1-90,230-270,760-825`
- Modify: `src/client/src/components/PluginsConfigDialog.ts:1-90,315-390`
- Modify: `src/client/src/api/clients.ts:374-386`
- Test: `src/client/src/api/clients.test.ts:650-710`
- Modify: `src/client/src/api/federatedRouteScenarios.testSupport.ts:779-801`
- Test: `src/client/src/api/federatedRouteContract.test.ts:390-470`
- Modify: `src/client/src/components/settings/settingsDataLoading.ts:1-70`
- Modify: `src/client/src/components/PiWebUiApp.ts:6085-6120`
- Test: `src/client/src/components/PiWebUiApp.activityRail.test.ts:1-524`
- Test: `src/server/app.remoteProxy.test.ts:1-950`
- Test: `src/server/machines/machineProxyRoutes.test.ts:1-935`
- Test: `src/client/src/components/SkillsConfigDialog.test.ts:1-96`
- Test: `src/client/src/components/SettingsDialog.test.ts:1-250`
- Test: `src/client/src/components/SettingsDialog.packages.test.ts:1-79`
- Test: `src/client/src/components/PluginsConfigDialog.test.ts:1-137`

**Interfaces:**

- Consumes: `ProjectManagerSkillController.refresh()` from Task 10, the structured `HttpRequestError` fields from Task 2, the required workspace-aware package APIs from Task 7, and the selected machine/workspace identity from `PiWebUiApp`.
- Produces: `SkillsConfigDialog.onSkillsChanged?: () => void | Promise<void>`, called only after a successful parsed install, update, or toggle.
- Produces: `SettingsDialog.cwd?: string` and `SettingsDialog.onPackageMutationAcknowledged?: () => void | Promise<void>`. Package list and mutation calls carry this captured `cwd`; with no workspace the dialog renders a selection instruction and sends no package list or mutation request. `PluginsConfigDialog.onPackageMutationAcknowledged?: () => void | Promise<void>` is invoked only after acknowledged enable/disable operations.
- Produces: `piPackagesApi.packages(cwd: string, machineId?: string)`, `install(cwd: string, source: string, machineId?: string)`, `remove(cwd: string, source: string, scope?: PiPackageScope, machineId?: string)`, and `update(cwd: string, source?: string, machineId?: string)`. A selected workspace change aborts package-list publication and retires mutation-result publication while the server-side mutation continues once with its captured `cwd` and outbox identity.
- Produces: package mutation callbacks after successful acknowledged install, remove, update, enable, or disable. Unknown-outcome UI state retains `mutationId` and `retryable`, can trigger `ProjectManagerSkillController.refresh()` through the catalog-list path after invalidation recovery, and never repeats the package operation.

- [ ] **Step 1: Add mutation, workspace, and callback tests**

Assert successful skill install/update/toggle invokes the callback after parsing. Assert skill validation and network failures do not invoke it. Add a host integration case showing that `PiWebUiApp` wires `SkillsConfigDialog.onSkillsChanged` to the current `ProjectManagerSkillController.refresh()` and that the callback produces one trailing catalog read only after the parsed mutation succeeds. Assert package list and mutation calls include the selected canonical workspace `cwd` for all supported operations and both local and remote machine IDs. Assert the package GET uses `cwd` in the query, mutations carry `cwd` in their body, selected machine IDs select the expected machine-scoped paths, and the `piPackagesApi` scenario fixtures in `federatedRouteScenarios.testSupport.ts` and `federatedRouteContract.test.ts` cover these exact signatures. Assert a direct package Settings route, a remote machine without a selected workspace, and a workspace cleared while Settings is open show the selection instruction and emit no package list or mutation request.

Assert changing the selected workspace aborts package-list publication and retires a package mutation result without cancelling or repeating the server operation. The server-side call must retain its originally captured `cwd` and mutation identity. Assert package callbacks fire only after successful gateway acknowledgement for install, remove, update, enable, and disable. Assert an unknown package outcome preserves its mutation ID and retryability, can trigger a controller catalog refresh, and does not automatically invoke the mutation again.

```ts
await dialog.installSkill("owner/repo");
expect(onSkillsChanged).toHaveBeenCalledOnce();
expect(api.install).toHaveBeenCalledOnce();
expect(piPackagesApi.install).toHaveBeenCalledWith("/workspace", "npm:@acme/tools", "remote-1");
expect(packageDialog.shadowRoot?.textContent).toContain("Select a workspace");
expect(piPackagesApi.packages).not.toHaveBeenCalled();
expect(piPackagesApi.install).not.toHaveBeenCalled();
```

- [ ] **Step 2: Run focused dialog, client API, and federation tests and confirm they fail**

Run `npm test -- --run src/client/src/components/SkillsConfigDialog.test.ts src/client/src/components/SettingsDialog.test.ts src/client/src/components/SettingsDialog.packages.test.ts src/client/src/components/PluginsConfigDialog.test.ts src/client/src/components/PiWebUiApp.activityRail.test.ts src/client/src/api/clients.test.ts src/client/src/api/federatedRouteContract.test.ts src/server/app.remoteProxy.test.ts src/server/machines/machineProxyRoutes.test.ts`.
Expected result is missing callbacks or lost typed unknown-outcome fields, missing required `cwd` API arguments, or scenario/remote-forwarding fixtures that still omit the selected workspace.

- [ ] **Step 3: Add trailing refresh callbacks, workspace fencing, and unknown-outcome handling**

Add the additive skill callback and invoke it after a successful parsed result. In `PiWebUiApp`, wire `SkillsConfigDialog.onSkillsChanged` to `ProjectManagerSkillController.refresh()` for the current full target; wire the package acknowledgement callbacks from `SettingsDialog` and `PluginsConfigDialog` to the same controller refresh. These callbacks run only after a successful response has been parsed and, for Pi package operations, after the gateway has acknowledged the sessiond generation advance. Pass `selectedWorkspace.path` and the selected machine ID into `SettingsDialog`, `loadPiPackagesData`, `piPackagesApi`, and every install, remove, and update call. Require a nonempty workspace for package list or mutation admission. Render the no-workspace instruction for direct package Settings routes, remote machines without a workspace, and a workspace removed while the dialog is open.

Capture a request sequence plus machine and canonical workspace identity for every package list and mutation. Abort list requests on target changes and retire publication from both list and mutation completions when that identity is stale. Leave the server-side mutation running once with its captured `cwd` and outbox owner. Invoke package mutation callbacks only after a successful acknowledged response. Preserve `PI_PACKAGE_MUTATION_UNKNOWN`, `mutationId`, and `retryable` for the UI, route a later refresh through `ProjectManagerSkillController.refresh()` and the catalog-list gate, and never repeat the package operation from the client.

- [ ] **Step 4: Run focused tests and commit**

Run the focused command from Step 2, including `src/client/src/api/clients.test.ts`, `src/client/src/api/federatedRouteContract.test.ts`, `src/server/app.remoteProxy.test.ts`, and `src/server/machines/machineProxyRoutes.test.ts`.
Expected result is mutation-specific refresh behavior, required-`cwd` API signatures, local/remote workspace forwarding, federation scenario fixtures, and unknown-outcome identity preservation passing.

```bash
git add src/client/src/components/SkillsConfigDialog.ts src/client/src/components/SettingsDialog.ts src/client/src/components/PluginsConfigDialog.ts src/client/src/api/clients.ts src/client/src/api/clients.test.ts src/client/src/api/federatedRouteScenarios.testSupport.ts src/client/src/api/federatedRouteContract.test.ts src/client/src/components/settings/settingsDataLoading.ts src/client/src/components/PiWebUiApp.ts src/client/src/components/SkillsConfigDialog.test.ts src/client/src/components/SettingsDialog.test.ts src/client/src/components/SettingsDialog.packages.test.ts src/client/src/components/PluginsConfigDialog.test.ts src/client/src/components/PiWebUiApp.activityRail.test.ts src/server/app.remoteProxy.test.ts src/server/machines/machineProxyRoutes.test.ts
git commit -m "feat(client): refresh skill availability after mutations"
```

## Task 17: Update plugin guidance and release fragment, then run acceptance checks

**Implementer tier:** Standard

**Ownership:** Own the synchronized user-facing plugin documentation and the approved patch Changeset for the Session Graph behavior.

**Depends on:** Tasks 1-16.

**Files:**

- Modify: `docs/plugins.md:247-280,744-805`
- Modify: `docs/plugins.html:250-345`
- Create: `.changeset/session-graph-availability.md`

**Interfaces:**

- Consumes: implemented Session Graph rail visibility, availability dot, accessible `badgeLabel`, and shared host-owned graph resolution from Tasks 13-16.
- Produces: synchronized canonical Markdown and HTML plugin guidance, plus the approved patch Changeset for `@hyperdreamer/pi-webui`.

- [ ] **Step 1: Update the canonical plugin guidance**

Explain the Session Graph visibility rule and availability-dot meaning in the existing Session Graph section. Update the generic Activity Rail contract to document optional `badgeLabel` and accessible naming only while a badge is present. Keep `docs/plugins.md` and `docs/plugins.html` behavior and terminology synchronized.

- [ ] **Step 2: Add the approved patch Changeset**

Create `.changeset/session-graph-availability.md` with this content.

```md
---
"@hyperdreamer/pi-webui": patch
---

Show the Session Graph activity only when the Project Manager skill is discovered, and mark a currently available graph with a theme-aware dot.
```

- [ ] **Step 3: Run focused documentation and full acceptance checks**

Check links and paired-page consistency, then run these focused commands in order.

```bash
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm test -- --run src/client/src/controllers/sessionLinksController.test.ts
npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts
npm test -- --run src/client/src/controllers/projectManagerSkillController.test.ts
npm test -- --run src/server/skills/skillsConfigService.test.ts
npm test -- --run src/server/sessions/sessionRoutes.test.ts
npm test -- --run src/server/piPackageService.test.ts
npm test -- --run src/server/piPackagePluginsConfigService.test.ts
npm test -- --run src/server/sessiond/sessionProxyRoutes.test.ts
npm test -- --run src/server/machines/machineProxyRoutes.test.ts
npm test -- --run src/shared/federatedRoutes.test.ts
```

Finish with:

```bash
npm run typecheck
npm run lint
npm run knip
npm run verify:fast
git diff --check
```

Expected result is all specified Session Graph, session links, controllers, skill service, session routes, package services, proxy, machine proxy, and federation tests passing, followed by clean typecheck, lint, Knip, fast verification, and whitespace checks.

- [ ] **Step 4: Review the final task diff and commit**

Confirm this task changes only the two canonical plugin guidance pages and the Changeset. Confirm the Changeset uses `patch` as called for in the approved design verification plan.

```bash
git add docs/plugins.md docs/plugins.html .changeset/session-graph-availability.md
git commit -m "docs(session-graph): document availability badge"
```
