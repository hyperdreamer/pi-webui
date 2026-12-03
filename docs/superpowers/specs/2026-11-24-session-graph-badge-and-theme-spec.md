# Session Graph Badge and Theme Technical Specification

**Date** 2026-11-24

**Status** D2-amended specification, pending amended-design approval and specification sign-off

**D2-amended design snapshot** [`2026-11-24-session-graph-badge-and-theme-design.md`](./2026-11-24-session-graph-badge-and-theme-design.md)

**D2-amended design SHA-256** `581158fc0608eec742a4eb468d2945cffd8fd9a38e93e548fa5038066c402306`

**D2-amended design commit** `96c6c424148ea2ed1efbc3f35f93455fa47a8aef`

**Original design approval** Commit `dd8ffa0df754c884fda29432de9553cef01d7985`, SHA-256 `dca92b324fa0fc31e53768fef8e931aed704fa24d89ecb57de6b55963f659bf5`

**Source baseline** `/data/home/guest/Development/pi-webui`

## 1. Purpose and acceptance boundary

This specification makes the approved Session Graph availability, Project Manager skill discovery, Activity Rail, theme, cache invalidation, and runtime-readiness design executable against the current PI WEBUI source tree.

The implementation must deliver these observable outcomes.

- The Session Graph Activity Rail item is available for a selected session only after the selected machine and workspace expose the canonical `project-manager` skill through the discovery rules in Section 5.
- A small availability dot appears on the Progress graph item only when the host-owned graph resolver has completed with a current `ready` result.
- The graph dialog and its Activity Rail badge consume the same host-owned resolution.
- A graph link remains eligible by content classification when its file has no extension, its URL path has no extension, or its label and filename contain misleading graph-like words.
- Manual and scheduled graph revalidation bypasses both browser HTTP caches and resolver classification caches.
- Active-session skill resources are read from an already active runtime after resource discovery. The request never opens a runtime for an archived or inactive session.
- Skill catalog mutations advance a catalog generation. Gateway-owned Pi package mutations retain a durable invalidation outbox until the selected session daemon acknowledges the generation advance.
- Late catalog, runtime, graph, route, and federation results cannot publish into a newer machine, workspace, session, archive, or runtime-generation target.
- The graph surface uses active PI WEBUI theme tokens and keeps the existing preformatted, horizontally scrollable graph layout.
- An already-open graph dialog stays mounted through same-target skill loading, failure, or negative refresh. Selection-scope changes and plugin-instance unload close it.

The change is implementation-only after this document. The implementation must not change the graph extraction, graph signal, authorization, network policy, or archive storage rules that already determine whether a link can be read.

## 2. Existing seams and required reuse

The implementation uses these current modules as the primary seams.

| Concern | Existing seam | Required extension |
| --- | --- | --- |
| Graph link snapshots | `SessionLinksController` implementing `PluginSessionLinks` | Add probe cache-bypass propagation and preserve current cancellation and stale-link rules |
| Graph classification | `pi-webui-plugins/session-graph/graphResolver.ts` | Export the existing pure resolver types and pass bypass options to probe and read calls |
| Graph rendering | `session-linked-graph` in `linkedGraphElement.ts` | Render the host projection and delegate Refresh to the host |
| Activity Rail | `ActivityRailContribution`, `ActivityRailDisplayItem`, `ActivityRail`, `PiWebUiApp` | Add `badgeLabel`, availability-dot rendering, captured active-dialog resolution, and focus fallback |
| Skill catalog | `SkillsConfigService` and `DefaultResourceLoader` | Add generation fencing, serialized catalog reads, cancellation-aware waiters, and mutation generation advancement |
| Active session routing | `SessionRouteService`, `registerSessionRoutes`, `PiSessionService` | Add a read-only active-runtime skill-resource method and route |
| Local sessiond transport | `registerSessionProxyRoutes`, `SessionDaemonClient` | Forward the new session route and internal catalog-generation notification |
| Remote machine transport | `FEDERATED_HTTP_ROUTES`, `registerMachineProxyRoutes` | Federate the active-session skill-resource GET route |
| Pi package mutations | `PiPackageService`, `PiPackagePluginsConfigService` | Carry the effective settings cwd into each mutation, record a mutation before execution, flush configuration, acknowledge sessiond invalidation, then shape the response |
| PI WEBUI durable state | `$PI_WEBUI_DATA_DIR` and existing atomic file-store patterns | Persist the gateway invalidation outbox with atomic replacement and serialized access |

The implementation should add small modules for the two host controllers and the outbox rather than embedding orchestration in `PiWebUiApp`, `SkillsConfigDialog`, or `ActivityRail`.

## 3. Domain identities and state vocabulary

### 3.1 Selected target identity

Every client controller that can publish a selected-session result uses this exact identity.

```ts
export interface SelectedFeatureTarget {
  readonly machineId: string;
  readonly projectId: string;
  readonly workspaceId: string;
  readonly workspacePath: string;
  readonly sessionId: string;
  readonly archived: boolean;
}
```

`machineId` uses the existing `selectedMachineId` rule, which produces `"local"` when no explicit machine is selected. `workspacePath` is the exact selected workspace path used as the Pi resource-loader cwd. `archived` is copied from the selected `SessionInfo` and is part of the key even when the session ID is unchanged.

The target key is a stable string composed from all six fields with a NUL separator. The key is for comparisons only. It must never be placed directly in a URL.

A target change retires the old operation synchronously. Retiring a target increments the controller generation, aborts the controller-owned request where possible, clears the target projection, and prevents the old completion from publishing.

### 3.2 Graph snapshot identity

The graph resolver receives the existing `PluginSessionLinkSnapshot`. The controller derives a link-set key from these fields in order.

```ts
function graphLinkSetKey(snapshot: PluginSessionLinkSnapshot): string;
```

The key includes `machineId`, `sessionId`, `branchEpoch`, and every link's `id`, `target`, `kind`, `firstOrdinal`, and `lastOrdinal`. The key excludes `revision` and `messageCount`. Link order is the snapshot order. A message-only revision with the same key does not restart a graph resolution.

The controller tracks snapshot status separately from the link-set key. A status-only transition from `ready` to `error`, `loading`, or `incomplete` retires the prior operation and removes badge availability even when the link-set key is unchanged.

### 3.3 Skill availability values

The skill controller exposes three values.

```ts
export type ProjectManagerSkillAvailability = true | false | undefined;
```

- `true` means the current target has an authoritative catalog match or a verified active extension resource.
- `false` means the catalog read succeeded, and the active-session resource read either succeeded with no accepted resource or was inapplicable because the selected session is archived or has no active runtime.
- `undefined` means the target is loading, the read failed, the runtime is not ready, or a newer request owns publication.

The Activity Rail contribution requires `=== true`. A failed read therefore hides the item without inventing a negative catalog result.

## 4. Shared type and interface contracts

### 4.1 Session graph projection

Add these public plugin types to `src/plugin-api.ts` and mirror them in `src/client/src/plugins/types.ts`.

```ts
export type PluginSessionGraphResolutionStatus =
  | "empty"
  | "ready"
  | "error"
  | "incomplete";

export interface PluginSessionGraphResolution {
  readonly status: PluginSessionGraphResolutionStatus;
  readonly link?: PluginSessionLink;
  readonly text?: string;
  readonly artifact?: PluginSessionArtifactResult & { ok: true };
  readonly verified?: boolean;
  readonly title?: "latest graph" | "latest readable graph";
  readonly newerUnreadable?: {
    readonly target: string;
    readonly code: PluginSessionArtifactErrorCode;
  };
  readonly error?: {
    readonly code: PluginSessionArtifactErrorCode;
    readonly message: string;
    readonly status?: number;
  };
  readonly incompleteReason?: "probe-budget" | "read-budget";
}

export type PluginSessionGraphAvailabilityStatus =
  | "idle"
  | "loading"
  | "empty"
  | "ready"
  | "error"
  | "incomplete";

export interface PluginSessionGraphAvailability {
  readonly status: PluginSessionGraphAvailabilityStatus;
  readonly resolution?: PluginSessionGraphResolution;
  readonly snapshotRevision?: number;
  readonly sourceSnapshot?: {
    readonly status: "ready" | "incomplete";
    readonly incompleteReason?: "scan-budget" | "journal-overflow";
  };
}
```

`pi-webui-plugins/session-graph/graphResolver.ts` must use `PluginSessionGraphResolution` as its exported `GraphResolution` type. It must retain the current result fields and status names.

`PluginRuntimeState` gains this optional field.

```ts
projectManagerSkillInstalled?: boolean;
```

The internal client `AppState` carries the same optional projection so `PiWebUiApp.createPluginRuntimeContextForOrigin` can pass the current value into plugin runtime contexts. `PiWebUiApp` clears the field synchronously on a target change and writes it only from `ProjectManagerSkillController`.

`ActivityRailContext` gains this optional projection.

```ts
sessionGraphResolution?: PluginSessionGraphAvailability;
```

`ActivityRailHost` gains this optional host action for compatibility with older contributions.

```ts
refreshSessionGraph?: () => Promise<void>;
```

The host action is present for the Session Graph contribution and absent from contexts created for older hosts or unrelated contributions.

### 4.2 Graph link probe options

Extend the `PluginSessionLinks` probe interface without changing the existing default behavior.

```ts
export interface PluginSessionProbeOptions {
  readonly maxBytes?: number;
  readonly bypassCache?: boolean;
  readonly signal?: AbortSignal;
}

export interface PluginSessionLinks {
  snapshot(): PluginSessionLinkSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  probe(
    link: PluginSessionLink,
    options?: PluginSessionProbeOptions,
  ): Promise<PluginSessionProbeResult>;
  read(
    link: PluginSessionLink,
    options?: { readonly bypassCache?: boolean; readonly signal?: AbortSignal },
  ): Promise<PluginSessionArtifactResult>;
}
```

Update `SessionLinksControllerDependencies` to preserve the option across every adapter.

```ts
export interface SessionLinksControllerDependencies {
  links(machineId: string, sessionId: string, cwd: string, signal: AbortSignal): Promise<SessionLinksResponse>;
  artifactProbe(link: PluginSessionLink, maxBytes: number, options?: { bypassCache?: boolean; signal?: AbortSignal }): Promise<PluginSessionProbeResult>;
  artifactRead(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>;
  urlProbe(link: PluginSessionLink, maxBytes: number, options?: { bypassCache?: boolean; signal?: AbortSignal }): Promise<PluginSessionProbeResult>;
  urlRead(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>;
}
```

`SessionLinksController.probe` passes `bypassCache` to both the URL and file adapters. The file adapter keeps the existing path authorization, descriptor identity, byte limit, and post-read mutation checks. The URL adapter passes `"no-store"` to `fetchExternal` when `bypassCache === true` and `"default"` otherwise. The URL adapter retains `credentials: "omit"`, redirect validation, content-type validation, and existing total and header deadlines.

The `probeSessionLinkUrl` contract becomes this.

```ts
export function probeSessionLinkUrl(
  link: PluginSessionLink,
  maxBytes: number,
  options?: { bypassCache?: boolean; signal?: AbortSignal },
): Promise<PluginSessionProbeResult>;
```

The `readSessionLinkUrl`, `sessionsApi.artifactProbe`, and `sessionsApi.artifactRead` helpers preserve their existing application-relative path construction and receive the same cache decision. The probe request uses `mode=probe` and `maxBytes`. The read request uses `mode=read`.

### 4.3 Skill resource wire types

Add these shared types to `src/shared/apiTypes.ts`.

```ts
export interface SessionSkillResource {
  readonly name: string;
  readonly filePath: string;
  readonly sourceInfo: {
    readonly source?: string;
    readonly scope?: string;
  };
}

export interface SessionSkillResourcesResponse {
  readonly sessionId: string;
  readonly runtimeGeneration: number;
  readonly runtimeStatus: "absent" | "discovering" | "ready";
  readonly ready: boolean;
  readonly skills: SessionSkillResource[];
}
```

The response parser requires a nonempty `sessionId`, a non-negative safe integer `runtimeGeneration`, `runtimeStatus` in `"absent" | "discovering" | "ready"`, a boolean `ready`, and an array of records. The only valid combinations are absent with generation `0` and `ready: false`, discovering with generation greater than `0` and `ready: false`, and ready with generation greater than `0` and `ready: true`. Every skill record requires a nonempty `name`, a nonempty `filePath`, and a `sourceInfo` record. `sourceInfo.source` and `sourceInfo.scope` are optional nonempty strings. Unknown fields are ignored by the parser in line with the existing response parser convention.

Extend `SlashCommand` with the metadata used by command and resource projections.

```ts
export interface SlashCommand {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill" | "builtin";
  skillResource?: SessionSkillResource;
}
```

The existing `/commands` response includes `skillResource` for skill commands when Pi supplies current file and source metadata. The active-session skill-resource parser uses the same `parseSkillResource` helper so the metadata is preserved without deriving identity from `skill:${name}` command labels.

### 4.4 Catalog invalidation types

These internal transport types are shared by the gateway and sessiond route implementation. They may live in `src/shared/apiTypes.ts` if the implementation uses the common parser layer.

```ts
export type SkillCatalogMutationOperation =
  | "skill-install"
  | "skill-update"
  | "skill-toggle"
  | "pi-package-install"
  | "pi-package-remove"
  | "pi-package-update"
  | "pi-package-enable"
  | "pi-package-disable";

export interface SkillCatalogPackageIdentity {
  readonly kind: "skill" | "pi-package";
  /** Package source for package mutations and canonical file path for a toggle. */
  readonly id: string;
  readonly scope?: "global" | "project" | "user";
}

export type SkillCatalogInvalidationState = "FLUSHED" | "UNKNOWN_COMMITTED";

export interface SkillCatalogMutationIdentity {
  readonly mutationId: string;
  readonly profileIdentity: ActiveAgentProfileDescriptor;
  readonly packageIdentity: SkillCatalogPackageIdentity;
  readonly operation: SkillCatalogMutationOperation;
  readonly cwd: string;
  readonly configurationScope: "global" | "project";
}

export interface SkillCatalogCommitEvidence {
  readonly kind: "profile-configuration";
  readonly evidenceRevision: number;
  readonly invocationStartedAt: string;
  readonly observedAt: string;
  readonly configurationDigest: string;
}

export interface SkillCatalogInvalidationRequest extends SkillCatalogMutationIdentity {
  readonly state: SkillCatalogInvalidationState;
  readonly commitEvidence: SkillCatalogCommitEvidence;
}

export type SkillCatalogInvalidationResponse =
  | {
      readonly acknowledged: true;
      readonly mutationId: string;
      readonly catalogGeneration: number;
    }
  | {
      readonly acknowledged: false;
      readonly mutationId: string;
      readonly pending: true;
      readonly retryable: true;
      readonly code: "SKILLS_CATALOG_MUTATION_PENDING";
    };
```

The evidence binds the profile and effective settings owner through the outer `SkillCatalogMutationIdentity`. `cwd` is the canonical settings cwd used by the mutating service. `configurationScope` identifies the settings layer whose effective canonical JSON is hashed. A `user` package scope maps to `global`. `FLUSHED` means the package operation succeeded and its durable configuration flush completed. `UNKNOWN_COMMITTED` means recovery observed a durable invocation fence or an ambiguous manager rejection but cannot determine whether the package operation completed. Both states require commit evidence. `PREPARED` remains an outbox-only state and is never sent to sessiond.

The canonical settings digest is SHA-256 over compact UTF-8 JSON produced by recursively sorting object keys lexicographically, preserving array order, and applying JSON's standard omission/null behavior for undefined or null values. Global evidence hashes `SettingsManager.getGlobalSettings()` for the active profile. Project evidence hashes `SettingsManager.getProjectSettings()` for the immutable `cwd`. The two layers are not merged for this digest. Gateway and sessiond use this same algorithm and settings accessor.

`profileIdentity` is compared by the complete `ActiveAgentProfileDescriptor`, including `revision`, `schemaVersion`, `command`, `dir`, and `sessionDirEnvKeys`. A request for a different active profile returns a conflict response and never changes the catalog generation.

## 5. Project Manager skill discovery

### 5.1 Catalog source and identity

`SkillsConfigService.list(cwd)` remains the authoritative installed catalog. It constructs Pi's `DefaultResourceLoader` with the selected machine's active agent directory and the selected workspace path as cwd, calls `reload()`, and returns the resource-loader skills. That loader covers global resources, project-local resources, explicit skill locations, configured packages, and package resources contributed to the selected workspace.

The controller recognizes the Project Manager skill only when `skill.name.trim().toLocaleLowerCase() === "project-manager"`. The file basename, parent directory, command label, package source, and description never establish identity.

A successful catalog response is a positive match when any returned skill has that canonical name. A successful response with no canonical match is a negative catalog result and requires the active-session check described below for a live session.

### 5.2 Active-session resource endpoint

Add this route to `SessionRouteService`.

```ts
skillResources(ref: SessionRouteLookup): Promise<SessionSkillResourcesResponse>;
```

Register:

```http
GET /sessions/:sessionId/skill-resources?cwd=<workspace-path>
```

The `cwd` query parameter is required and is parsed with `normalizeRequestCwd`, matching the existing session link route. The route returns `400` for a missing, empty, or malformed cwd.

The route response is `SessionSkillResourcesResponse`.

- `sessionId` is the exact route session ID.
- `runtimeStatus` is `"absent"` with generation `0` and `ready: false` when no active runtime exists.
- `runtimeStatus` is `"discovering"` with a positive generation and `ready: false` while an active runtime is discovering resources or has failed discovery.
- `runtimeStatus` is `"ready"` with a positive generation and `ready: true` after the active runtime completes discovery.
- `skills` is empty unless `runtimeStatus` is `"ready"`.
- `skills` contains the current active runtime resources only after the final identity and readiness check succeeds.

`PiSessionService.skillResources` uses the already-active lookup map. It may inspect `activeForLookup(ref)` and the archive state needed to reject an archive transition. It must never call `getActive`, `getOrOpen`, `reserveSessionOpen`, or any other method that can instantiate a runtime. An archived, inactive, missing, or archive-transitioning session returns HTTP 200 with `runtimeStatus: "absent"`, `runtimeGeneration: 0`, `ready: false`, and an empty `skills` array when the route identity is valid.

For an active runtime, the service reads `runtime.session.resourceLoader.getSkills().skills` after the readiness fence. Each returned skill is revalidated against its current `SKILL.md` file using Pi's skill parser. A missing file, unreadable file, malformed skill block, or name mismatch removes that resource from the response. The server returns the parser's current name, the current file path, and the loader's current `sourceInfo`.

The server captures the active runtime object, session identity, runtime generation, and readiness before the resource read. Before returning it checks all of these again.

```ts
function canPublishSkillResources(input: {
  requestedSessionId: string;
  requestedCwd: string;
  activeSession: ActiveSession<PiSessionRuntime> | undefined;
  capturedSession: PiAgentSession | undefined;
  capturedGeneration: number;
  currentGeneration: number;
  capturedReady: boolean;
  currentReady: boolean;
}): boolean;
```

A failed final check returns `runtimeStatus: "discovering"`, `ready: false` with an empty list for the still-existing runtime. It never publishes resources from a previous runtime generation.

### 5.3 Runtime generation and readiness fencing

Associate each active `PiAgentSession` with this internal state.

```ts
interface SessionResourceReadiness {
  readonly generation: number;
  readonly ready: boolean;
}
```

A newly created or reopened active runtime receives a generation greater than every previous generation for that session in the current daemon process. A runtime starts with `ready: false`. The runtime becomes ready only after Pi has completed extension and resource-loader discovery and the resource loader has published its skills, extensions, prompt templates, and themes for that runtime.

An in-place `/reload` performs these transitions in order.

1. Increment the runtime generation.
2. Publish `ready: false` for the new generation.
3. Complete Pi's resource reload and extension discovery.
4. Publish `ready: true` for the same generation after successful discovery.
5. Leave the generation at `ready: false` when discovery fails and publish the existing session error/activity state.

A full runtime replacement retires the old generation before closing the old active runtime. The replacement receives a new generation and follows the same readiness sequence. A route completion from the old runtime is rejected even when its session ID and cwd match.

`SessionController` reuses the existing `onSelectedSessionReady` dependency callback as the readiness notification. The callback fires after initial selected-session admission, after a successful selected-session recovery refresh, and after a successful reload and re-selection. The callback includes the existing `machineId` and `SessionInfo`, plus the current selection sequence where the caller already has it. `ProjectManagerSkillController` starts a trailing active-resource read from this callback.

The reload path must invoke the same callback after `SessionCommandService.reload` completes successfully for the currently selected session. `SessionController.deliverCommandToSession` identifies the reload command before dispatch, and after its successful result calls `onSelectedSessionReady` with the current selected-session identity. A reload completion for a session that is no longer selected is ignored. `refreshSelectedSessionTarget` also calls the callback after a successful runtime refresh when the refreshed session is still selected. These explicit callbacks cover both the existing selection path and in-place reload or recovery paths.

### 5.4 Client skill controller

Create `src/client/src/controllers/projectManagerSkillController.ts` with this public interface.

```ts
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

The default catalog adapter is `skillsConfigApi.list(cwd, machineId, signal)`. The default active-resource adapter is `sessionsApi.skillResources(sessionId, cwd, machineId, signal)`.

`setTarget` clears the current value before starting a read. It increments a monotonically increasing request ID and aborts the prior request. It does not call the active-resource endpoint for an archived target. It also skips the endpoint when no session is selected.

A refresh executes this sequence.

1. Capture the current target and request ID.
2. Read the selected machine and workspace catalog with the request signal.
3. If the catalog request fails or the target is stale, publish nothing and keep the value `undefined`.
4. If the catalog contains `project-manager`, publish `true` if the request is still current.
5. If the catalog has no match and the target is archived, publish `false`.
6. If the catalog has no match and the target is live, read the active-session resource endpoint.
7. Publish `true` when a returned skill has the canonical name and either of these source conditions holds.
   - `sourceInfo.scope === "temporary"` and `sourceInfo.source` begins with `"extension:"`.
   - The resource has `user` or `project` scope and its name and `filePath` exactly match a skill in the fresh catalog.
8. Publish `false` after a successful, ready active-resource response with no accepted resource.
9. If the active-session response has `runtimeStatus: "absent"`, publish `false`. If it has `runtimeStatus: "discovering"`, keep the value `undefined` until the readiness callback or explicit refresh. If it has `runtimeStatus: "ready"`, publish the result of the resource match.
10. Keep the value `undefined` while a read is pending or after a read failure.

An active resource with `temporary` scope and a source that does not begin with `extension:` is not accepted. A resource from an explicit configured path is accepted through the fresh catalog name and exact file path match. File paths are compared after the same normalization used by the server's `SkillInfo.filePath` values. The controller never infers extension ownership from a filename or command name.

The controller coalesces ordinary same-target refresh requests. It permits one catalog request in flight across target changes and one replaceable latest target. An older queued target is retired when replaced. The latest request does not begin until the active request settles. All publication checks include request ID and full target key.

### 5.5 Mutation-triggered refreshes

`SkillsConfigDialog` gains an additive callback.

```ts
@property({ attribute: false }) onSkillsChanged?: () => void | Promise<void>;
```

The dialog calls it after a successful install, update, or toggle operation and after the operation's response has been parsed. It does not call it for validation or network failures.

The host invokes `ProjectManagerSkillController.refresh()` after these events.

- A successful `SkillsConfigDialog` install, update, or toggle.
- A successful Pi package install, remove, update, enable, or disable operation after the package mutation coordinator receives the sessiond acknowledgement.
- Initial selected-session readiness.
- Successful selected-session recovery refresh.
- Successful selected-session reload.
- A machine, project, workspace, session, or archive target change.
- `document.visibilityState` changing to `"visible"`.

The refresh after a mutation is a trailing read. It starts after the mutation promise settles and never joins a catalog read that began before the mutation's generation was advanced.

## 6. Skill catalog concurrency and invalidation

### 6.1 Serialized catalog reads

`SkillsConfigService` owns catalog read coordination for one session daemon profile. Its existing `list(cwd)` method becomes `list(cwd, signal?)` internally while preserving the route's response type.

The catalog read key is:

```ts
interface SkillsCatalogReadKey {
  readonly agentDir: string;
  readonly cwd: string;
  readonly mutationGeneration: number;
}
```

The coordinator always coalesces an identical pending key or replaces a different pending key. Before replacement, every waiter attached to the displaced pending request is settled with a retryable `SkillsCatalogSupersededError` carrying code `SKILLS_CATALOG_SUPERSEDED`. The route maps that error to HTTP 503 with `retryable: true`. Waiters whose request signal aborts are removed from the pending waiter list and receive the existing cancellation error. An active resource-loader reload continues to completion because the Pi loader has no cancellation contract. Because every pending request is replaceable, this coordinator has no full-queue or `SKILLS_CATALOG_BUSY` state.

A catalog result is published to a waiter only when its read key still matches the waiter. The service never serves a completed read from a lower mutation generation.

### 6.2 Sessiond mutation generation

`SkillsConfigService` owns a `mutationGeneration` counter for direct skill mutations. After successful file persistence, the service increments the counter before returning success.

- `toggle` increments after the updated `SKILL.md` has been written.
- `install` increments after the `npx skills add` operation has reported successful installation.
- `update` increments after the package update has completed and the post-update skill lookup succeeds.

The generation is exposed internally to the catalog coordinator. Direct skill mutations and gateway invalidation acknowledgements share one generation authority per active sessiond profile. `SkillsConfigService` accepts a profile-scoped `CatalogGenerationStore` that reads and atomically advances the same sessiond generation record used by `SkillsConfigService.list()` to construct `SkillsCatalogReadKey`. The `POST /skills/catalog-generation` route calls that store and returns the resulting generation. A direct skill mutation advances the store through the same method before returning success. A package acknowledgement therefore advances exactly the generation used by subsequent catalog reads.

Every catalog read captures the generation from that store when it starts. Its result is publishable only when the store still reports the same generation at completion. An acknowledgement that advances the generation invalidates active and queued reads from the earlier generation, even when their `(agentDir, cwd)` values match. Tests use one injected store for direct mutation, package acknowledgement, and catalog reads, then prove that an old read cannot publish after either mutation path advances it.

The generation store serializes every profile-scoped read-modify-write transaction through one FIFO queue shared by catalog invalidation acknowledgements and direct skill mutations. Each transaction acquires the queue, loads the current envelope, validates identity and evidence against that latest value, calculates the next generation, applies the mutation or acknowledgement record, and publishes the complete envelope before releasing the queue. No handler may retain a generation snapshot across an asynchronous gap and later write from that stale snapshot.

Durable publication writes a unique temporary file in the envelope's directory, writes the complete serialized envelope, calls `FileHandle.sync()` on the temporary file, closes it, atomically renames it over the envelope path, then opens the containing directory and calls `FileHandle.sync()` before closing it. Sessiond returns an acknowledgement or successful direct-mutation result only after both sync barriers succeed. A failure before rename leaves the previous envelope authoritative. A failure after rename or during directory sync returns a retryable persistence error without claiming success. On restart, recovery ignores unrenamed temporary files, validates the complete envelope, and re-syncs the containing directory before returning any stored acknowledgement. Replaying a request after an interrupted publication either returns its durable original acknowledgement or performs the transaction once against the recovered latest envelope.

Direct skill mutation failures leave the prior generation available for subsequent reads. A mutation that may have committed before returning an error may request a conservative generation advance before the error is translated to the client.

### 6.3 Sessiond catalog-generation route

Register this internal sessiond route.

```http
POST /skills/catalog-generation
Content-Type: application/json
```

Body and response use `SkillCatalogInvalidationRequest` and `SkillCatalogInvalidationResponse`.

The route validates the request object, the complete active profile identity, canonical `cwd`, configuration scope, mutation ID, operation, package identity, lifecycle state, and commit evidence. The evidence digest is SHA-256 over the canonical settings JSON defined in Section 4.4 for effective global settings at the active profile's agent directory when `configurationScope` is `global`, or effective project settings for `cwd` when it is `project`. Sessiond resolves and recomputes the same settings snapshot. It accepts evidence only when the profile, cwd, scope, digest, and invocation/observation time ordering match.

The route keeps durable mutation records keyed by `mutationId` in a sessiond-owned file under `$PI_WEBUI_DATA_DIR`. The immutable identity is `mutationId`, `profileIdentity`, `packageIdentity`, `operation`, `cwd`, and `configurationScope`. Lifecycle state, `evidenceRevision`, `observedAt`, and `configurationDigest` may advance under that identity. `invocationStartedAt` is written once at the durable `NOT_STARTED`-to-`INVOKING` transition and must remain unchanged for every retry. A pending observation stores its `evidenceRevision` and does not advance generation. A retry with changed evidence must use a strictly greater revision. Reusing the ID with a different immutable identity, a changed invocation timestamp, or malformed state/evidence returns HTTP 409 with code `SKILLS_CATALOG_MUTATION_ID_CONFLICT`. A lower revision than the durable pending record returns HTTP 409 with code `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE` and `retryable: true`. The gateway reloads the current durable outbox record and retries its latest evidence. This response cannot replace the newer sessiond record or advance generation.

If a well-formed evidence digest does not match the current settings snapshot, the route stores that evidence revision and returns `SKILLS_CATALOG_MUTATION_PENDING` with `acknowledged: false`, without advancing generation. Replaying the exact same identity, revision, state, and evidence returns the same pending response. A different evidence object at the same revision or changed identity returns HTTP 409 with code `SKILLS_CATALOG_MUTATION_ID_CONFLICT`. A lower revision returns retryable HTTP 409 with code `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE`; the gateway reloads the current durable outbox record and retries its latest evidence. The gateway rereads the same settings owner, persists a higher revision while preserving `invocationStartedAt`, and retries. A matching `FLUSHED` or `UNKNOWN_COMMITTED` observation advances the catalog generation exactly once and durably stores the acknowledgement in the serialized profile transaction described in Section 6.2. For gateway invalidation acknowledgements, no durable acknowledgement exists without its generation advance, and no generation advance attributed to that acknowledgement exists without its receipt. Direct skill install, update, and toggle operations use the same serialized generation-store transaction and durable file publication, with their successful operation result as the receipt. They do not create gateway package mutation IDs or `SkillCatalogInvalidationResponse` records. A repeated accepted mutation ID returns the original generation for the same immutable identity regardless of later evidence fields. A `PREPARED` request or malformed evidence/state combination receives HTTP 409 and never advances generation.

The route is used by the gateway's `SessionDaemonClient`. It has no browser API helper.

### 6.4 Gateway mutation outbox

The outbox accepts a `SkillCatalogMutationIdentity` before the package operation begins. Its `executeMutation` input is:

```ts
export interface SkillCatalogMutationExecution<T> {
  readonly identity: SkillCatalogMutationIdentity;
  readonly mutate: () => Promise<T>;
}

export interface SkillCatalogInvalidationOutbox {
  executeMutation<T>(input: SkillCatalogMutationExecution<T>): Promise<T>;
  drain(profile: ActiveAgentProfileDescriptor): Promise<void>;
  hasPending(profile: ActiveAgentProfileDescriptor): boolean;
  dispose(): void;
}
```

It persists a local `PREPARED` record with `invocationState: "NOT_STARTED"`, then changes it atomically to `INVOKING` immediately before calling the package manager. Each publication of the complete outbox envelope uses a unique temporary file in the outbox directory, a complete write, temporary-file `FileHandle.sync()`, close, atomic rename, and containing-directory `FileHandle.sync()` before the publication is considered durable. The package manager is called only after the `INVOKING` publication completes both sync barriers. A failure before rename leaves the previous envelope authoritative and invokes no package operation. A failure after rename or during directory sync returns a retryable persistence error, preserves the complete new envelope when present, and never replays a package operation. Recovery ignores unrenamed temporary files, validates the complete envelope, and retains a durably recorded `INVOKING` record for conservative invalidation with its original invocation identity and timestamp. A successful mutation and durable flush produce a `FLUSHED` request with `evidenceRevision: 1`. A process exit or package-manager rejection after the `INVOKING` fence produces `UNKNOWN_COMMITTED` with a fresh observation and the same identity. The package manager is never replayed for an `UNKNOWN_COMMITTED` record.

Every package-manager rejection after the `INVOKING` fence is treated as `UNKNOWN_COMMITTED`, because the package-manager API does not provide commit evidence that distinguishes a clean failure from a partial configuration change. The gateway records a fresh settings observation and enters the normal invalidation drain without replaying the package operation. If acknowledgement succeeds, the outbox record closes and the existing package-manager error is returned to the caller. If acknowledgement is unavailable, the gateway returns the unknown-outcome error with the mutation ID and retains that record. Validation failures before `INVOKING` close `NOT_STARTED` without invoking the manager. A response-shaping failure after successful mutation and acknowledgement keeps the invalidation and removes the outbox record before propagating the response error.

The outbox worker drains only `FLUSHED` and verified `UNKNOWN_COMMITTED` records at gateway startup, after sessiond reconnection, and after a failed notification attempt. `NOT_STARTED` records do not block catalog reads because no package operation has begun. `INVOKING`, `FLUSHED`, and `UNKNOWN_COMMITTED` records block applicable catalog reads until the record is acknowledged. A digest mismatch remains pending and retryable. A typed identity conflict is surfaced with the mutation ID and keeps the catalog read blocked until the conflicting record is reconciled. A read that starts while `NOT_STARTED` must still pass the generation and target checks before publication, and it cannot publish while the record has entered `INVOKING`.

The outbox file lives under `piWebUiDataDir(env)` and uses a stable filename such as `skill-catalog-invalidation-outbox.json`. Its persisted envelope has a version number and an ordered array of records. Writes use the repository's existing temporary-file and atomic-rename pattern. The outbox serializes access within the process and uses the existing cross-process file coordination convention when the implementation is reachable from both the web/API process and a service-created mutation.

A `NOT_STARTED` record is removed after an unambiguous pre-invocation validation failure or `ABANDONED_BEFORE_MUTATION` recovery. An `INVOKING` record is never removed solely because the process or manager returned an error. It must first become an acknowledged `UNKNOWN_COMMITTED` record.

### 6.5 Package service integration

`DefaultPiPackageService`, its active-profile wrapper, the `/pi-packages` route, `piPackagesApi`, and `SettingsDialog` use a required `cwd` for every package mutation and package list. When no workspace is selected, the package Settings section renders an instruction to select a workspace and sends no package list or mutation request. This applies to direct `settings=packages` routes, a remote machine without a selected workspace, and a workspace removed while Settings is open. A request admitted with a selected workspace captures that machine ID and canonical workspace path. If selection changes, list requests are aborted and mutation result publication is retired, while the server-side mutation continues once with its captured `cwd` and outbox owner. A subsequent workspace cannot display the prior request's package data or result. `SettingsDialog` receives the selected workspace path from `PiWebUiApp`, passes it to `loadPiPackagesData` and every install, remove, and update call, and retires a package request when that selected workspace changes. The route normalizes the path before service dispatch. `createActiveProfilePiPackageService` no longer captures `process.cwd()` for these operations. The package service constructs `SettingsManager` and `DefaultPackageManager` for the request `cwd`, so the list, mutation, flush, and evidence observation address the same workspace. Remote machine requests carry the selected remote workspace path through the existing machine API.

The package service uses a checked settings adapter. `flushChecked()` awaits `SettingsManager.flush()` and then drains `SettingsManager.drainErrors()`. Any returned `SettingsError` is a persistence failure even when `flush()` resolved. `observeChecked(scope, cwd, agentDir)` creates or reloads a manager, drains construction and reload errors, distinguishes a missing file from a failed read, and hashes only the requested successful layer. Failed reads and writes never authenticate commit evidence. The checked settings adapter is shared by the gateway mutation services and sessiond's invalidation route. Sessiond rejects evidence when its construction, reload, or settings-layer read reports any drained SDK error, even when a returned settings object is available.

The update adapter provides a quiescent boundary. It never uses one rejected `DefaultPackageManager.update()` promise as the terminal signal because the Pi SDK can reject `Promise.all(tasks)` while sibling update workers continue. It reads configured package entries from checked global and project settings, then processes each `(source, scope)` entry sequentially. For one entry, it constructs a `DefaultPackageManager` with the real `cwd` and `agentDir` and a read-only `SettingsManager` view containing that single entry in only its original scope. It awaits `update(source)` before starting the next entry. Thus each SDK update invocation can start work for only one package and scope, and its promise settles only after that package's npm operation or git worker settles. If one entry fails, the adapter records the failure, continues awaiting any already-started work, then stops starting later entries and returns the first error after the active invocation has settled. The `INVOKING` fence and catalog-read block remain until this boundary settles. A rejected update therefore records `UNKNOWN_COMMITTED`, observes settings only after quiescence, drains invalidation, and preserves the original update error after acknowledgement.

The following operations create records. Each record carries the effective settings `cwd` used by the mutation. Pi package operations use the `cwd` from the request and construct the package runtime for it. Package-plugin operations use the normalized request `cwd`. The `configurationScope` maps package `user` scope to `global` and otherwise follows the operation's actual settings layer.

| Existing operation | Outbox operation | Package identity |
| --- | --- | --- |
| `PiPackageService.install` | `pi-package-install` | source plus user scope |
| `PiPackageService.remove` | `pi-package-remove` | source plus requested scope |
| `PiPackageService.update` | `pi-package-update` | source or `"*"` plus user scope |
| package-plugin `install` | `pi-package-install` | source plus selected scope |
| package-plugin `remove` | `pi-package-remove` | source plus selected scope |
| package-plugin `update` | `pi-package-update` | source or `"*"` plus selected scope |
| package-plugin `enable` | `pi-package-enable` | source plus selected scope |
| package-plugin `disable` | `pi-package-disable` | source plus selected scope |

The package plugin service flushes `PiPackagePluginsSettingsManager` before acknowledgement. It acknowledges before `readPlugins()` response shaping. A failure while reading the post-mutation plugin response therefore cannot cause the package operation to execute a second time.

The gateway list paths for Pi packages, package plugins, and skills drain only the records for their current active profile. The direct local prefixes and the remote machine gateway both use the same behavior through their local `buildApp` composition.

## 7. Graph availability controller

### 7.1 Controller interface

Create `src/client/src/controllers/sessionGraphAvailabilityController.ts`.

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
  setOwners(owners: {
    readonly railVisible: boolean;
    readonly dialogVisible: boolean;
    readonly documentVisible: boolean;
  }): void;
  refresh(): Promise<void>;
  snapshot(): PluginSessionGraphAvailability;
  dispose(): void;
}
```

The controller owns the current `PluginSessionLinks` subscription, the resolver classification cache, the complete graph projection, one fixed-delay timer, one operation abort controller, and one operation token. It is constructed and disposed by `PiWebUiApp`.

The controller is active when `railVisible || dialogVisible`, a target exists, a links service exists, and the document is visible. A plugin unload, machine capability suppression, missing selected session, or `PiWebUiApp.disconnectedCallback` retires the operation and stops the timer. `PiWebUiApp` calls `dispose()` when neither the tray contribution nor the graph dialog owns the controller, and constructs or reinitializes the controller when a later owner appears. The controller clears its projection when no target exists.

### 7.2 Resolution lifecycle

On a new target or links service, the controller subscribes once, reads the current snapshot, and resolves only snapshots with status `"ready"` or `"incomplete"`. It publishes `loading` before the operation begins. It uses `resolveLatestGraph` with the existing `PROBE_BUDGET`, `READ_BUDGET`, `PROBE_BYTES`, content signals, ordinal ordering, verification, and newer-unreadable result rules.

The resolver must call the supplied probe and read functions as follows.

```ts
probe(link, {
  maxBytes: PROBE_BYTES,
  bypassCache,
  signal,
});

read(link, {
  bypassCache,
  signal,
});
```

The controller passes `bypassCache: false` for initial and ordinary snapshot-driven resolution. It passes `bypassCache: true` for manual Refresh and scheduled revalidation. The resolver's classification cache is skipped on bypass passes. A bypass pass still uses the existing operation and current-link fences.

The controller publishes only when all of these match the operation admission.

- Operation token.
- Target key.
- Machine ID, session ID, and branch epoch from the snapshot.
- Snapshot status.
- Link-set key.
- Links service identity.
- Non-aborted operation signal.

For every published resolution, `sourceSnapshot.status` and `sourceSnapshot.incompleteReason` are captured from the exact snapshot whose links were resolved. A ready result from an incomplete snapshot retains that incomplete status and its `scan-budget` or `journal-overflow` reason in the same projection. The dialog renders its source-incomplete warning only from this projection.

A `ready` graph result makes the badge available. `empty`, `error`, and `incomplete` results keep it unavailable. A `ready` result found while the source snapshot was `incomplete` still makes the badge available and carries the existing incomplete-source metadata to the dialog.

A probe/read failure publishes an error projection with the existing `GraphResolution.error` when available. It preserves the dialog's existing diagnostic fields until a current result replaces them. The badge checks the top-level controller status and therefore disappears on failure. A stale error from an older operation is discarded.

### 7.3 Manual refresh and deadline behavior

`refresh()` first calls `PluginSessionLinks.refresh()`. The controller waits until the authoritative daemon response has been merged, then resolves the current snapshot with `bypassCache: true`. A Refresh request has its own refresh token. A newer Refresh supersedes the older request and prevents the older completion from publishing.

While either owner is visible and the document is visible, the controller schedules the next pass 30,000 ms after the previous pass settles. It never starts a second pass while one is active. Each pass has a 30,000 ms total deadline, including all probes and reads. The deadline aborts the operation, publishes no positive result, and retires the pass token. The retry timer is scheduled 30,000 ms after that pass is settled. A late resolver completion is ignored.

Changing document visibility to hidden clears the timer and aborts the active pass. Becoming visible schedules one current-target pass immediately when an owner remains. Hiding both owners clears the timer and aborts the active pass. Reopening the dialog or making the rail visible schedules a current-target pass when no result is active.

### 7.4 PiWebUiApp synchronization

`PiWebUiApp` calls `SessionGraphAvailabilityController.setTarget` when the selected machine, workspace, session, archive flag, or `sessionLinks` service changes. It calls `setOwners` after plugin registry projection and after active-dialog changes.

The rail owner is true only when the qualified Session Graph contribution is present in the plugin registry and its host is eligible to display the selected session. The dialog owner is true when the captured Session Graph contribution is mounted in `PluginActivityDialog`. The graph controller is allowed to remain active with `railVisible: false` while the dialog owner is true.

The controller's `onChange` callback updates the host projection and calls the existing Activity Rail `requestRender()` callback. The graph panel never calls the resolver directly.

## 8. Activity Rail and dialog behavior

### 8.1 Contribution and display types

Add `badgeLabel?: string` to `ActivityRailContribution` and `ActivityRailDisplayItem`. `visibleActivityRailItems` copies the field with the item ID, title, icon, and badge.

The Session Graph contribution uses these rules.

```ts
visible: (context) =>
  context.state.selectedSession !== undefined
  && context.sessionLinks !== undefined
  && context.state.projectManagerSkillInstalled === true,

badgeLabel: "progress graph available",

badge: (context) =>
  context.sessionGraphResolution?.status === "ready"
    ? html`<span data-activity-rail-badge="availability" class="activity-rail-availability-dot"></span>`
    : undefined,
```

The badge callback also requires `context.sessionGraphResolution.resolution?.status === "ready"`. A `ready` controller status with a missing ready resolution is treated as no badge.

The dot is decorative and has `aria-hidden="true"`. `ActivityRail.pluginAriaLabel` uses `badgeLabel` only when a badge is present. The accessible label becomes `"Progress graph, progress graph available"` while the dot is shown and `"Progress graph"` otherwise. The generic count badge behavior for other contributions remains available.

The Activity Rail styles render the availability marker as one 8px circular dot at the upper-right position. The marker uses the active accent token for its border and success surface token for its fill. It has no text, count, padding, or pill shape. Existing count badges retain their current dimensions.

### 8.2 Host-owned graph dialog

`session-linked-graph` receives `ActivityRailContext.sessionGraphResolution` and renders its current state. It does not subscribe to `PluginSessionLinks`, create a resolver, or start a second read operation.

The graph Refresh action calls `context.host.refreshSessionGraph?.()`. The host action performs the authoritative links refresh and the controller's bypass-cache resolution. The element keeps the current error and incomplete messages from the shared projection.

The element preserves these existing presentation rules.

- The graph text is rendered inside `<pre>` with `white-space: pre`.
- The graph area has horizontal overflow scrolling.
- The metadata rail and responsive breakpoint remain in their current layout.
- File links retain Copy path. HTTP(S) links retain Open.
- The source label and link label remain metadata only. They never participate in graph classification.

### 8.3 Active-dialog resolution

The current `activeActivityRailItem()` path applies the contribution's `visible` predicate, which closes a mounted dialog when a same-target skill refresh temporarily makes the tray item invisible. Replace that behavior with captured active-dialog resolution.

When `openActivityRailItem` succeeds, capture these values.

```ts
interface CapturedActivityRailDialog {
  readonly contributionId: QualifiedContributionId;
  readonly contribution: QualifiedActivityRailContribution;
  readonly generation: number;
  readonly target: SelectedFeatureTarget;
}
```

The captured contribution object identity must match the current plugin registry entry. `activeActivityRailItem()` resolves the captured contribution by ID and instance identity, creates a fresh context, and bypasses `visibleActivityRailItems` for this active dialog only. `openActivityRailItem()` continues to apply the visibility predicate and therefore cannot open a hidden item.

The active dialog remains mounted through these same-target states.

- Catalog loading.
- Catalog failure.
- Active-session resource loading.
- Active-session resource failure.
- Confirmed negative skill result.
- Graph loading, failure, empty, and incomplete results.

`updated()` closes the captured dialog when any selected target field changes or when the captured contribution instance is unloaded. A same-target visibility change does not close it. The host closes the dialog through the captured generation guard.

### 8.4 Focus and scroll preservation

The graph element captures the graph frame's `scrollLeft` and the focused action identity before a projection update. It restores the scroll position after rendering the same graph or a background status update. The implementation must avoid replacing the graph subtree when the graph text, selected link, and metadata are unchanged.

If a focused action is removed by a new graph result, focus moves to the graph heading. The heading has `tabindex="-1"` and a stable semantic selector. The dialog close action restores the original rail button when it remains connected.

`PiWebUiApp.restoreActivityRailFocus` uses this order.

1. The original source element when connected.
2. The compact Activity Rail launcher when the narrow layout owns the launcher.
3. The always-present Activity Rail Settings button on desktop.
4. The current compact launcher lookup as the final narrow-layout fallback.

`ActivityRail` exposes a small focus method or a host callback that can focus its Settings button without reaching into private shadow DOM from unrelated code. Focus restoration is performed after `updateComplete` and only when the active dialog generation is still closed.

## 9. Theme and layout contract

Replace all graph-specific fallback variables in `linkedGraphElement.ts` with established PI WEBUI tokens.

| Surface | Required token |
| --- | --- |
| Graph surface and edge fade | `--pi-bg` |
| Graph border | `--pi-border-muted` |
| Primary graph text | `--pi-text` |
| Secondary labels and scroll hint | `--pi-text-secondary` |
| Warning text | `--pi-warning` |
| Error text | `--pi-danger` |
| Skeleton or neutral raised surface | `--pi-surface` |

The graph `<pre>` receives `border: 1px solid var(--pi-border-muted)`, `background: var(--pi-bg)`, `color: var(--pi-text)`, and `overflow-x: auto`. The edge fade ends in `var(--pi-bg)`. Warning and error blocks retain a readable text color and use the accent tokens as foreground colors only when the contrast remains supplied by the active theme.

The graph host must not use `--surface-raised`, `--text-primary`, `--text-secondary`, `--text-warning`, `--text-danger`, or a hard-coded near-black graph surface. The responsive metadata layout stays at the existing `719px` breakpoint and keeps the current columns and minimum widths.

## 10. URL and path boundaries

All new browser-owned application references follow the current PI WEBUI URL convention.

- `sessionSkillResourcesPath(machineId, sessionId, cwd)` returns an unresolved application-relative path beginning with `api/machines/...` and uses `encodeURIComponent` for `machineId` and `sessionId`.
- The cwd query uses `URLSearchParams`.
- `skillsConfigApi.list` passes the unresolved path to `request`, which resolves it exactly once with `resolveAppUrl`.
- Direct browser APIs receive an absolute URL only from an existing URL helper. No new raw leading `/api` or `/pi-webui-plugins` reference is introduced.
- The Session Graph plugin continues to use `resolvePluginModuleUrl` for plugin module references.
- File artifact targets remain query values to `sessionArtifactPath`. They are never concatenated into a path segment.
- HTTP(S) graph targets are passed to the existing external fetch adapter. URL fragments remain excluded from the fetch identity as defined by `canonicalSessionLinkTarget`.
- Extensionless files and extensionless HTTP(S) URLs are treated by target kind and content type. No extension check is added to either path.

The local browser paths are available through both existing prefixes.

```text
api/machines/local/sessions/:sessionId/skill-resources?cwd=...
api/sessions/:sessionId/skill-resources?cwd=...
```

The remote selected-machine path is:

```text
api/machines/:machineId/sessions/:sessionId/skill-resources?cwd=...
```

The gateway strips the machine prefix and forwards `/api/sessions/:sessionId/skill-resources?cwd=...` to the remote machine. The remote machine then resolves its own active profile, sessiond, runtime, filesystem, and skill catalog.

## 11. Route registration and federation

Add this route specification to `FEDERATED_HTTP_ROUTES`.

```ts
{ method: "GET", path: "/sessions/:sessionId/skill-resources" }
```

Register the route in the session route table through `registerSessionRoutes`. The existing `registerSessionProxyRoutes` wildcard must forward it for both `/api` and `/api/machines/local` prefixes. Its GET request must carry reply disconnect cancellation to the session daemon.

The session proxy's cancellable-read classification must include this route when `cwd` is present. A disconnected browser cancels the transport and removes a queued skill-resource waiter. It never cancels an already-started Pi runtime discovery operation.

Remote machine federation must include the route in `REMOTE_HTTP_ROUTES` through `FEDERATED_HTTP_ROUTES`. A remote GET uses the existing machine request timeout and disconnect signal. A remote selected session response must come from the remote machine's sessiond. A local runtime or local catalog cannot satisfy a remote machine ID.

The internal `POST /skills/catalog-generation` route is called by `SessionDaemonClient` with the sessiond path `/skills/catalog-generation`. It is not added as a browser-facing client method. The existing internal session proxy wildcard may transport it, but the route validates the profile identity and mutation receipt on every request.

## 12. Error semantics and recovery

### 12.1 Graph errors

The existing graph error codes and user messages remain authoritative.

- `denied` preserves the external path access guidance.
- `not-found` identifies the current link target.
- `session-mismatch` is treated as stale and never displayed from an old operation.
- `unsupported`, `too-large`, `malformed`, `network`, `cors`, `status`, and `unavailable` remain diagnostic result codes.
- `stale` retires the operation without publishing an error over a newer snapshot.
- Resolver probe or read budget exhaustion produces `incomplete` and no badge.
- A deadline produces a controller error or unknown state and no badge. It schedules the next fixed-delay pass.

### 12.2 Skill discovery errors

A failed catalog or active-resource request does not set the global app error and does not produce a visible Activity Rail item. The controller reports the error through its injected background-error hook and leaves its value `undefined`.

A server response with `runtimeStatus: "discovering"`, `ready: false`, and HTTP 200 is a valid pending-runtime state. The client keeps the contribution hidden and retries after the selected-session readiness callback or the next explicit refresh. A response with `runtimeStatus: "absent"` is an authoritative inactive-runtime result and lets a successful negative catalog publish false.

A `409` profile or mutation identity conflict is a non-retryable invalidation error. A `409 SKILLS_CATALOG_MUTATION_STALE_EVIDENCE` is retryable internally by reloading and resending the latest durable outbox evidence. A `502`, `503`, or `504` from a selected remote machine is retryable and leaves the client projection undefined.

### 12.3 Package mutation errors

The package mutation wrapper uses these categories.

| Condition | Client-visible result | Outbox state |
| --- | --- | --- |
| Outbox cannot persist before manager invocation | Retryable persistence error | No mutation started |
| Validation fails before manager invocation | Existing validation error | No record or record removed |
| Manager rejects after the invocation fence | Existing manager error | Record becomes `UNKNOWN_COMMITTED` and may be removed only after successful conservative acknowledgement |
| Manager may have committed and acknowledgement is unavailable | Unknown outcome with mutation ID | Record retained |
| Mutation committed and acknowledgement succeeds | Existing success response | Record removed |
| Mutation committed, acknowledgement succeeds, response shaping fails | Response error | Record removed, later list observes durable state |
| Sessiond rejects metadata identity | Conflict error | Record retained for diagnosis and list remains blocked for that profile |

The response body for an unknown package mutation includes `mutationId`, `retryable: true`, `code: "PI_PACKAGE_MUTATION_UNKNOWN"`, and the existing error message. Add this structured error to both `src/server/piPackageRoutes.ts` and `src/server/piPackagePluginsConfigRoutes.ts`. Their catch handlers preserve the typed fields when the thrown error is a package mutation unknown-outcome error and retain the existing `{ error }` compatibility shape for other errors.

Extend the standard client HTTP error parser in `src/client/src/api/http.ts` with optional `code`, `mutationId`, and `retryable` fields. Package API clients preserve those fields on the rejected error object. The package mutation controllers expose the mutation ID and retryability to `ProjectManagerSkillController` and the settings UI, which can trigger the outbox-drain or catalog refresh path after acknowledgement recovery. A client that receives the unknown result never repeats the package operation. Tests cover both package route families, the HTTP parser, and client preservation of the mutation identity.

The package manager is never retried by the outbox.

### 12.4 Archived-session safety

The client skips the active-session skill-resource request for archived sessions. The installed catalog still loads for an archived selected session, so an installed Project Manager skill can make the graph item available when archived links can be read.

The server endpoint uses active runtime lookup only. It returns an empty, not-ready response for an archived session and never opens it. Tests must instrument the session service and assert that `getActive`, `getOrOpen`, and runtime creation are not called.

Archive and restore transitions retire the resource-read request. A completion from a pre-archive runtime generation cannot set the Project Manager projection for the restored or newly selected target.

## 13. Focused tests

Use the repository's Vitest and real DOM conventions. Test the smallest seam that proves each contract, then run the cross-cutting verification command.

### 13.1 Graph resolver and artifact adapters

Extend `pi-webui-plugins/session-graph/linkedGraph.test.ts` or add a focused resolver test file with these cases.

- A readable graph in an extensionless file target returns `ready`.
- A readable graph at an extensionless HTTP(S) URL returns `ready`.
- A graph with a misleading non-graph label returns `ready` when its content signals pass.
- A non-graph artifact whose label or filename contains `progress`, `graph`, `done`, or `pending` returns `empty`.
- A PM-named filename with graphless content returns `empty`.
- Probe and read budgets preserve `incomplete` behavior.
- The resolver forwards `bypassCache` to both `probe` and `read`.
- A cached HTTP failure followed by a bypass pass reaches the newly available URL content.

Extend `src/client/src/controllers/sessionLinksController.test.ts` with these adapter cases.

- A bypass probe reaches the URL adapter with `cache: "no-store"`.
- An ordinary probe reaches the URL adapter with `cache: "default"`.
- File probe bypass keeps path authorization and byte-limit behavior.
- Aborting a bypass probe retires the feature operation and publishes a stale result.

### 13.2 Graph availability controller

Create `src/client/src/controllers/sessionGraphAvailabilityController.test.ts` with deterministic timers and controllable promises.

- Initial `ready` and `incomplete` link snapshots resolve once.
- A ready resolution from an incomplete source snapshot enables the badge and publishes `sourceSnapshot.status === "incomplete"` with the exact `scan-budget` or `journal-overflow` reason from the snapshot used for resolution.
- Empty, error, incomplete, loading, and idle results leave the badge absent.
- A status-only snapshot transition aborts the current resolution.
- A message-only revision with an unchanged link-set key does not restart resolution.
- A machine, workspace, session, archive, branch epoch, or links-service change retires the old result.
- A stale completion cannot publish after a target change.
- Manual Refresh calls `links.refresh()` before the bypass resolver pass.
- Scheduled passes use a 30-second post-settlement delay and a 30-second total deadline.
- A deadline publishes no positive result and ignores a late resolver completion.
- Hiding the document or both owners stops the timer and aborts the current pass.
- A visible dialog keeps the controller active while the rail owner becomes false.
- Badge and dialog projections read the same resolution object identity.

### 13.3 Skill catalog service and resource route

Extend `src/server/skills/skillsConfigService.test.ts` with these cases.

- Global, project-local, explicit-path, configured-package, and extension-contributed resources are returned by the loader adapter.
- Identical `(agentDir, cwd, mutationGeneration)` reads coalesce.
- One active reload plus one pending reload is enforced.
- A newer pending catalog key settles every displaced non-aborted waiter with `SKILLS_CATALOG_SUPERSEDED` and HTTP 503 retryable error.
- An aborted pending waiter settles with the existing cancellation error without affecting other waiters.
- A digest mismatch returns a typed pending response, increments no generation, and permits a retry with the same mutation identity and a strictly higher evidence revision after a new settings observation.
- A lower evidence revision racing a later persisted revision receives retryable `SKILLS_CATALOG_MUTATION_STALE_EVIDENCE`; the gateway reloads and retries the latest durable evidence without losing the outbox entry.
- Reusing a pending mutation ID with changed operation, profile, package, cwd, or configuration scope returns a conflict; exact pending evidence replay is idempotent, while changed evidence requires a strictly higher revision.
- A successful retry after an evidence mismatch returns one acknowledgement and increments generation exactly once.
- An injected persistence failure after generation calculation but before the durable envelope replacement returns retryable failure, and replay after restart produces one acknowledgement tied to one generation without package replay.
- A repeated acknowledged request with a newer evidence revision returns the original generation and does not increment again.
- A project-scoped Pi package removal hashes and validates settings for the same request `cwd` used by the package manager.
- A user-scoped package mutation maps evidence scope to global settings and uses the active profile's agent directory.
- A recovered `INVOKING` record becomes evidence-backed `UNKNOWN_COMMITTED`, and never repeats the package operation.
- A durable `PREPARED` record with `invocationState: "NOT_STARTED"` is closed as `ABANDONED_BEFORE_MUTATION` during startup recovery and does not block catalog reads.
- Every package-manager rejection after `INVOKING` becomes `UNKNOWN_COMMITTED`, triggers invalidation without operation replay, and preserves the manager error after acknowledgement.
- A read started with `NOT_STARTED` is invalidated when the record enters `INVOKING` and cannot publish a stale post-mutation result.
- `invocationStartedAt` remains unchanged across every evidence refresh and digest-mismatch retry.
- A typed identity conflict remains visible and blocks applicable catalog reads until reconciliation.
- The outbox `executeMutation` input carries only immutable mutation identity and the mutation callback, with no post-mutation state or evidence.


- The catalog coordinator coalesces an identical pending key and supersedes a different pending key with `SKILLS_CATALOG_SUPERSEDED`; it has no `SKILLS_CATALOG_BUSY` admission.
- An identical pending revision replay returns the same pending response after a lost response and does not become a conflict.
- Gateway restart after a persisted pending response rereads settings, records a higher evidence revision, and reaches acknowledgement without package replay.
- A settings write failure returned through `drainErrors()` after a resolved `flush()` becomes a persistence error, preserves the original mutation error after conservative invalidation, and cannot produce `FLUSHED` evidence.
- A settings load or reload error cannot authenticate an empty or retained settings layer.
- An absent global or project settings file is accepted as a successful empty layer and produces the canonical digest of that empty layer.
- A malformed settings file or injected storage read failure cannot authenticate an empty or retained layer, even when `SettingsManager` returns a settings object and records a drained error. Exercise the checked adapter through both package service families and the sessiond evidence-validation path.
- A sequential update adapter stops starting later entries after a rejection, keeps the catalog read fence until the active package worker settles, then performs one invalidation and preserves the original error.
- A durable `PREPARED` record with `invocationState: "INVOKING"` becomes `UNKNOWN_COMMITTED` and requires fresh configuration evidence before invalidation.
- A crash between the invocation fence and package-manager call never repeats the package operation.
- A removed extension file disappears from the next catalog.
- Two resources with the same name but different file paths remain distinguishable.

Extend `src/server/sessions/sessionRoutes.test.ts` and `src/server/sessions/piSessionService.*.test.ts` with these cases.

- An active ready runtime returns the selected session ID, generation, readiness, and current skill resources.
- An active runtime in discovery returns `runtimeStatus: "discovering"`, `ready: false`, and an empty list.
- A runtime-generation change during resource reading returns `runtimeStatus: "discovering"`, `ready: false`, and no stale resources.
- A malformed or deleted `SKILL.md` is omitted after parser verification.
- An archived session returns `runtimeStatus: "absent"`, generation `0`, and an empty not-ready response without opening a runtime.
- A missing active runtime returns `runtimeStatus: "absent"`, generation `0`, `ready: false`, and an empty list.
- A cwd/session mismatch returns the existing session identity error path.

Create route parser assertions for `parseSessionSkillResourcesResponse` in `src/client/src/api/parsers.test.ts` or a focused parser test file. Assert that malformed names, file paths, sourceInfo records, generation values, and readiness values are rejected.

### 13.4 Project Manager controller

- Create `src/client/src/controllers/projectManagerSkillController.test.ts` for resource request ownership and target fencing.
- Extend `src/client/src/controllers/sessionController.refresh.test.ts` and `src/client/src/controllers/sessionController.reloadSelection.test.ts` with caller-level assertions that initial readiness, successful selected-session recovery, and successful builtin `/reload` deliver `onSelectedSessionReady` to the still-selected target. Failed reload and completion after machine, workspace, session, archive, or runtime-generation changes must not publish for the old target.
- Extend `src/client/src/components/PiWebUiApp.activityRail.test.ts` to prove those production callbacks trigger a trailing resource read through the app-owned controller.
- A misleading filename, package source, description, or command name does not enable it.
- A global or project resource with a fresh exact file-path match enables it after a catalog-positive result.
- A negative catalog plus a stale user/project session resource leaves the projection disabled after the authoritative resource result.
- A temporary resource with `scope: "temporary"` and `source: "extension:..."` enables it.
- A temporary resource with another source does not enable it.
- An extension resource whose current file is removed is rejected by the server and leaves the projection negative or pending according to the response.
- A live session with a negative catalog waits for the active-resource read.
- An archived session with a negative catalog skips the active-resource read and publishes false.
- A missing active runtime with a negative catalog receives `runtimeStatus: "absent"` and publishes false.
- An active runtime with `runtimeStatus: "discovering"` leaves the projection undefined until readiness.
- Initial selected-session readiness invokes the trailing resource read for the still-selected target.
- Successful selected-session recovery invokes the same callback and resource read.
- Successful in-place reload invokes the callback only when the reloaded session remains selected.
- A readiness callback for a stale machine, workspace, session, archive, or runtime generation cannot publish a resource result.
- Catalog and resource requests are cancelled on target changes.
- A late same-target success or failure loses to a newer request ID.
- One active request and one latest pending target are enforced.
- A post-mutation refresh is trailing and cannot join a pre-mutation read.
- A remote selected session uses the selected remote machine ID for both reads.

### 13.5 Activity Rail and graph dialog

Extend `src/client/src/components/ActivityRail.test.ts`, `src/client/src/components/PiWebUiApp.activityRail.test.ts`, `src/client/src/components/PiWebUiApp.activityRail.focus.test.ts`, and `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`.

- The Session Graph contribution is hidden until `projectManagerSkillInstalled === true`.
- The availability dot appears only for a current `ready` graph projection.
- The dot is hidden for pending, empty, incomplete, failed, and timed-out projections.
- The accessible name includes `progress graph available` only while the dot is present.
- Extend `src/client/src/components/PiWebUiApp.activityRail.test.ts` with a host/dialog path that uses the real graph-controller projection. For `scan-budget` and `journal-overflow`, assert the exact controller-produced status and reason, pass that same projection through PiWebUiApp to the dialog, and assert the matching rendered warning while the badge remains ready. Do not seed warning metadata directly into dialog context.
- The open graph dialog remains connected through same-target skill pending, failure, and negative transitions.
- The same dialog closes after machine, workspace, session, or archive identity changes.
- The active-dialog lookup still works when the contribution is hidden from the tray.
- Dialog Refresh works after the tray contribution becomes hidden.
- A changed graph that removes the focused action focuses the heading.
- Unchanged background publication preserves the graph horizontal scroll position and focused action.
- Desktop close fallback focuses Settings. Narrow close fallback focuses the compact Activity Rail launcher.
- Existing count badges retain their accessible labels and visual behavior.

### 13.6 Federation, proxy, and package outbox

Extend these current tests or add focused files near their existing modules.

- `src/shared/federatedRoutes.test.ts` asserts the new GET route is present exactly once.
- `src/server/sessiond/sessionProxyRoutes.test.ts` asserts local prefix forwarding, disconnect cancellation, and route path stripping.
- `src/server/machines/machineProxyRoutes.test.ts` asserts remote forwarding, selected machine identity, timeout, and disconnect handling.
- A remote selected-session skill-resource read is served by the remote sessiond fixture. A local runtime fixture cannot satisfy it.
- Two distinct valid mutation IDs racing against one profile persist both acknowledgements with distinct monotonically increasing generations after restart.
- Duplicate concurrent requests for one mutation ID produce one generation advance and return the same durable acknowledgement to both callers.
- A direct skill mutation interleaved with a gateway acknowledgement cannot lose either generation advance or the gateway receipt.
- The sessiond generation store fails before rename and preserves the prior envelope. It fails after rename or during directory sync and returns retryable failure, then restart plus replay converges on one acknowledgement and one generation.
- A gateway outbox fence holds the temporary-file sync and containing-directory sync pending and invokes no package callback until both barriers succeed.
- A gateway outbox fence failure before rename preserves the prior envelope and invokes no package callback. A failure during post-rename directory sync returns retryable failure, preserves the complete new envelope when present, and restart recovers the original `INVOKING` identity without replaying the package operation.
- An interrupted higher-evidence-revision outbox publication retains a complete retryable observation under the original mutation identity.
- `src/server/skills/skillCatalogInvalidation.test.ts` covers generation advancement, idempotent duplicate acknowledgement, mutation ID conflict, profile mismatch, serialized concurrent read-modify-write, direct mutation interleaving, and crash recovery at sessiond and gateway file and directory sync barriers.
- `src/client/src/components/SettingsDialog.test.ts` asserts that a direct package Settings route without a selected workspace shows the selection instruction and emits no package requests.
- Changing or clearing the workspace while package loading aborts publication, and while a mutation is active retires its result without repeating or cancelling the server operation.
- A remote machine without a selected workspace follows the same empty-state behavior.
- A failed npm update stops starting later entries, keeps the outbox and catalog read fence active until the active package worker settles, then performs one invalidation and preserves the original error.
- A failed git update worker keeps the outbox and catalog read fence active until that worker settles.
- Both package service families use the same checked settings adapter and quiescent update adapter.
- A GET catalog request blocks behind a pending invalidation and returns retryable failure when the acknowledgement remains unavailable.
- A later successful acknowledgement permits the catalog read and exposes the new Project Manager skill without restarting the browser.

### 13.7 Theme and static layout assertions

Extend `pi-webui-plugins/session-graph/linkedGraph.test.ts` with DOM and style-string assertions.

- The rendered graph contains `--pi-bg`, `--pi-border-muted`, `--pi-text`, and `--pi-text-secondary`.
- The old undefined token names are absent from the graph style block.
- The `<pre>` retains `white-space: pre` and horizontal overflow.
- The responsive metadata layout remains available at the existing breakpoint.

## 14. Implementation file inventory

The following inventory is the intended implementation surface. This D2 amendment records the amended design contract and specification; implementation follows the listed production owners.

### Shared and public plugin contracts

- Modify `src/shared/apiTypes.ts` with skill-resource, graph-projection, catalog-invalidation, and `SlashCommand.skillResource` types.
- Modify `src/plugin-api.ts` with graph projection, runtime-state, Activity Rail host, and contribution fields.
- Modify `src/client/src/plugins/types.ts` with the mirrored internal plugin contracts.
- Modify `src/client/src/plugins/activityRail.ts` with `badgeLabel` projection.

### Client API and controllers

- Modify `src/client/src/api/urls.ts` with the session skill-resource path helper.
- Modify `src/client/src/api/clients.ts` with abortable skills list and session skill-resource methods, plus graph probe option propagation.
- Modify `src/client/src/api/parsers.ts` with strict skill-resource and command metadata parsers.
- Modify `src/client/src/controllers/sessionLinksController.ts` with probe bypass propagation.
- Modify `src/client/src/controllers/sessionController.ts` with selected-session readiness callbacks after recovery and successful in-place reload. The client command-completion callback is owned by `SessionController.deliverCommandToSession()`.
- Modify `src/client/src/api/http.ts` with structured package mutation error fields and preservation.
- Create `src/client/src/controllers/sessionGraphAvailabilityController.ts`.
- Create `src/client/src/controllers/projectManagerSkillController.ts`.
- Modify `src/client/src/components/PiWebUiApp.ts` with controller ownership, target synchronization, runtime-ready refresh hooks, Activity Rail context projections, captured active-dialog lookup, and focus fallback.
- Modify `src/client/src/components/ActivityRail.ts` with badge-label handling, dot styling, and Settings focus support.
- Modify `src/client/src/components/PluginActivityDialog.ts` only where the captured graph context or focus lifecycle requires it.
- Modify `src/client/src/components/SkillsConfigDialog.ts` with the additive mutation callback.
- Modify package settings and plugin configuration call sites to request the trailing skill refresh after acknowledged mutations.

### Session graph plugin

- Modify `pi-webui-plugins/session-graph/graphResolver.ts` with the shared result type and probe/read bypass options.
- Modify `pi-webui-plugins/session-graph/linkedGraphElement.ts` to consume the host projection, delegate Refresh, preserve focus and scroll, and use PI WEBUI theme tokens.
- Modify `pi-webui-plugins/session-graph/pi-webui-plugin.ts` with Project Manager visibility and the availability dot projection.

### Server, sessiond, and federation

- Modify `src/server/sessions/sessionService.ts` with `skillResources`.
- Modify `src/server/sessions/piSessionService.ts` with active-runtime-only resource reads and runtime generation/readiness fencing.
- Modify `src/server/sessions/sessionRoutes.ts` with the GET route and disconnect handling.
- Modify `src/server/skills/skillsConfigService.ts` with catalog read serialization, direct mutation generation advancement, and the injected profile-scoped generation store used by both reads and invalidations.
- Modify `src/server/skills/skillsConfigRoutes.ts` with cancellable list handling and catalog-generation acknowledgement.
- Modify `src/server/piPackageRoutes.ts` and `src/server/piPackagePluginsConfigRoutes.ts` with structured unknown-outcome mutation responses.
- Create a focused skill catalog generation or invalidation store beside the skills service.
- Modify `src/server/sessiond.ts` to compose the generation store, skill service, and route.
- Modify `src/server/sessiond/sessionProxyRoutes.ts` with cancellable skill catalog reads and the session skill-resource proxy path.
- Modify `src/sessiond/sessionDaemonClient.ts` only if the invalidation response needs a typed helper beyond the existing request interface.
- Modify `src/shared/federatedRoutes.ts` with the active-session skill-resource GET route.
- Modify `src/server/machines/machineProxyRoutes.ts` only where the new route needs explicit proxy behavior beyond the route table.
- Modify `src/server/app.ts` to compose the gateway outbox and pass it to package mutation services and catalog list gates.
- Modify `src/server/piPackageService.ts` and `src/server/piPackagePluginsConfigService.ts` with outbox-owned mutation sequencing.
- Create a gateway outbox module under `src/server/storage` or `src/server/skills` following the existing PI WEBUI data-dir atomic-write convention.

### Focused tests

- Modify or create the resolver, controller, parser, Activity Rail, Session Route, Skills Config, package service, outbox, session proxy, machine proxy, and federation tests named in Section 13.

### Release follow-up

The implementation follow-up must update the canonical plugin guidance pages and add the user-visible Changeset required by the approved design. Those files are outside this specification-only change.

## 15. Verification commands

Run these commands from `/data/home/guest/Development/pi-webui` while implementing the specification.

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
npm run typecheck
npm run lint
npm run knip
npm run verify:fast
```

Run these specification-only checks from the integration worktree.

```bash
sha256sum docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-design.md
git log -1 --format='%H %s' -- docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-design.md
rg -n 'TODO|TBD|FIXME|<placeholder>' docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-spec.md | rg -v 'rg -n' || true
rg -n '[[:blank:]]+$' docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-spec.md
git diff --check -- docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-design.md docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-spec.md
git status --short --untracked-files=all
```

The design hash command must print `581158fc0608eec742a4eb468d2945cffd8fd9a38e93e548fa5038066c402306`. The design-path log command must identify commit `96c6c424148ea2ed1efbc3f35f93455fa47a8aef`, the latest committed revision that changed the pinned design file. The final worktree check must show only the pre-existing implementation plan as an untracked path, with no implementation, documentation, test, or configuration mutation.
