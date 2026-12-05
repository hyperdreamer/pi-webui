# Session Graph availability, theme, and skill visibility design

**Date** 2026-11-24  
**Status** Revised for D2 design pivot and independent review
**Topic** `session-graph-badge-and-theme`

## Background

The Session Graph Activity Rail icon currently appears for every selected session. Users must open it to discover whether a progress graph is available. Its graph panel also uses fallback colors that render as a near-black surface in light themes. The plugin has no check that the Project Manager skill is installed for the selected machine and workspace.

The resolver already classifies graph content by probing and reading session links. It supports file and URL links, including extensionless files. Its budgets and incomplete states prevent it from claiming a graph when the search did not establish one.

PI WEBUI already has a machine- and workspace-aware skills list. The `skillsConfigApi.list(cwd, machineId)` endpoint uses the active machine's Pi resource loader with the requested workspace as its working directory. The selected live session also exposes its effective skill resources after extension discovery. Together, these inputs cover installed skill locations and resources contributed by active-session extensions.

## Goals

- Show the selected badge treatment, a small availability dot on the Session Graph tray icon, only after the existing resolver confirms a readable progress graph.
- Preserve the graph's text formatting and horizontal scrolling while making its surface and text readable with the active PI WEBUI theme.
- Show the Activity Rail icon only when the Project Manager skill is present in the selected machine and workspace's discovered skill resources.
- Respect installed skills from global, project-local, explicitly configured skill locations, configured packages, and skills contributed to a live session by its extensions.
- Reuse existing APIs, controllers, resolver rules, and Activity Rail callbacks where they fit.

## Non-goals

- No unread or seen state. The dot means a graph is currently available.
- No changes to graph link extraction, authorization, network policy, or graph classification rules.
- No new skill installation interface or skill-location configuration.
- No redesign of the graph panel, plugin dialog, or other Activity Rail items.
- Archived sessions do not trigger a command/resource read that could instantiate an archived runtime. The installed filesystem catalog remains available for archived-session selection.

## Badge appearance

The chosen treatment is a small dot positioned at the graph icon's upper-right corner. It appears only when the selected session's graph resolution returns `ready`. The dot uses a theme token and has an accessible label on the rail button when present. It is hidden while resolution is pending, empty, incomplete, or failed.

The dot is an availability indicator, not a count. It does not say that a graph is new or unread.

## Graph availability flow

A host-owned `SessionGraphAvailabilityController` lives in `src/client/src/controllers` and is synchronized by `PiWebUiApp` with the current Activity Rail contribution. It owns the current `sessionLinks` subscription, resolver cache, complete `GraphResolution`, fixed-delay timer, and abort controller. `PiWebUiApp` disposes it when neither the tray contribution nor its graph dialog is visible, when the machine plugin is suppressed, when the selected session disappears, or when the app disconnects.

The controller calls the existing `resolveLatestGraph` through an injected resolver dependency, using the service's `probe` and `read` methods. It uses the resolver's bounded budgets and content classification. It never inspects labels, filenames, or extensions. It admits snapshots with status `ready` or `incomplete`, because an incomplete retained prefix may still contain a confirmed readable graph. It does not resolve `loading`, `idle`, or `error` snapshots, even when an error snapshot retains prior links. A status-only transition invalidates an existing result and aborts any in-flight resolution even when the links are unchanged.

`PluginSessionLinks.probe` adds an optional `bypassCache` request option, matching the existing read option. The resolver passes `ClassificationOptions.bypassCache` into each `probe(link, { maxBytes: PROBE_BYTES, bypassCache })` call and its corresponding full read. The injected controller adapters preserve that flag through `PluginSessionLinks.probe`, `SessionLinksController.probe`, the controller's `probeUrl` dependency, and `probeSessionLinkUrl`. The URL helper selects `fetchExternal(..., bypassCache ? "no-store" : "default")`. File probes retain their existing authorization and byte limits. Manual Refresh and scheduled revalidation set `bypassCache` for probes and reads. A fetch-boundary regression observes the request cache mode through the real resolver and controller adapters.

A stable link-set key covers machine, session, branch epoch, and every link's identity, target, kind, and ordinal. A snapshot revision that changes only because another message arrived does not restart resolution when this key is unchanged. One current operation runs at a time. Scope, link-set, or status changes abort it, and a completion publishes only if its operation token, target identity, status, and snapshot key still match. The Activity Rail host's existing `requestRender()` callback republishes the result.

The complete `GraphResolution` is shared with `session-linked-graph` through the Activity Rail context. The panel does not run a second resolver for the same selected snapshot. Its Refresh action first calls `sessionLinks.refresh()` to obtain the authoritative link snapshot, then invokes the host's graph-refresh method for one bypass-cache resolution. Periodic revalidation also uses bypass-cache for both probes and reads. URL probes and reads use `cache: "no-store"` for those passes. A cached HTTP failure must not prevent reading a newly created graph at the same URL.

While the Activity Rail contribution or its dialog is visible and the document is visible, the controller uses fixed-delay scheduling. It waits 30 seconds after a resolution settles before beginning revalidation, so passes never overlap. Each pass has a 30-second total deadline. A pass that reaches the deadline publishes no positive result and schedules its retry 30 seconds after settling. The 30-second value is a polling delay, not a freshness guarantee. Resolver budget exhaustion or repeated deadlines leave availability unknown and do not establish an upper bound for discovering changed content. Hiding both owners or the document stops the timer.

A `ready` resolution carries the source snapshot status and, when incomplete, its exact source reason (`scan-budget` or `journal-overflow`) in `PluginSessionGraphAvailability.sourceSnapshot`. This metadata is captured atomically with the resolution and snapshot revision. The dialog uses this projection for the incomplete-source warning, so a ready graph found in retained links keeps the matching warning without reading a newer `PluginSessionLinks` snapshot.

## Skill availability flow

A host-owned `ProjectManagerSkillController` tracks the selected machine and workspace. It requests `skillsConfigApi.list(workspace.path, machineId, signal)` and uses the existing request parser. The list is loaded by the selected machine's active Pi profile with that workspace as its working directory. The availability check therefore uses Pi's discovered skill resources across global, project-local, explicitly configured skill paths, and configured packages. It does not construct or probe a presumed install path.

For a selected non-archived session, the controller may also read an active-session skill-resource endpoint. The host triggers this read after `SessionController.onSelectedSessionReady` and after each successful selected-session recovery refresh or session reload, once the selected session's runtime has completed extension resource discovery. The endpoint reads only an already active live session's `resourceLoader.getSkills()` and never calls `getOrOpen` or opens a runtime. It returns `{name, filePath, sourceInfo}` for each resource. If the runtime is absent or no longer matches the selected session, it returns an empty list. Archived sessions skip this endpoint and use only the installed catalog. If the session is archived or the selection changes while a read is in flight, the client cancels the request and the server rechecks session identity and active-runtime generation before returning resources.


The skill identity is the canonical resource-loader name `project-manager`, compared case-insensitively after trimming. A successful catalog response containing the skill enables the contribution. A session resource also enables it when Pi reports `sourceInfo.scope: "temporary"` and `sourceInfo.source` begins with `extension:`. The active-session endpoint verifies the resource's current file contents with Pi's SKILL.md parser and confirms the parsed name is `project-manager` before returning it. A session resource with `user` or `project` scope must match the fresh catalog's name and `filePath`. A resource loaded from an explicit path is accepted through that same fresh catalog match, even if Pi classifies its session copy as temporary. Temporary scope alone does not establish an extension resource.

A negative catalog result is authoritative after the catalog succeeds and either the selected session is archived or the active-session response is `runtimeStatus: "absent"`. An existing runtime with `runtimeStatus: "discovering"` remains pending until readiness. Failures and pending reads keep the contribution hidden.


The active-session resource contract is `GET /sessions/:sessionId/skill-resources`, with a response containing `{ sessionId, runtimeGeneration, runtimeStatus, ready, skills }`. `runtimeStatus` is `"absent"` with generation `0` when no active runtime exists, `"discovering"` with `ready: false` for an existing runtime before resource discovery completes, and `"ready"` with `ready: true` after discovery. Each skill contains `{ name, filePath, sourceInfo }`. The strict browser API parser and client select the machine with the existing machine-aware request boundary. The client constructs the application-relative `api/sessions/${encodeURIComponent(sessionId)}/skill-resources` path and supplies the selected machine ID. Register `GET /sessions/:sessionId/skill-resources` in `FEDERATED_HTTP_ROUTES`, the sessiond route table, and the gateway/sessiond proxy allowlists alongside the existing extension-entries read. A remote request reaches that machine's active runtime and profile. Federation tests exercise a remote selected session and prove that a local runtime cannot supply its skills.

The endpoint returns the selected session ID, active-runtime generation, and runtime readiness. Starting an in-place session reload increments the generation and marks resources not ready before extension discovery runs. The endpoint returns no resources while readiness is false. After successful extension discovery and resource-loader publication, the runtime becomes ready for that generation. The host triggers a trailing read after initial selected-session readiness, successful recovery refresh, and successful reload. Archive and selection transitions abort the client read. The server returns resources only if the same active runtime generation, readiness value, and session identity still exist when the read completes. It never opens or reloads an archived or inactive runtime.

The public plugin runtime state carries an optional `projectManagerSkillInstalled` projection. It is bound to a target key containing machine ID, project ID, workspace ID, workspace path, session ID, and archive status. A target change clears the prior projection immediately. Each refresh has a monotonically increasing request ID. A newer request supersedes an older same-target result. A positive current catalog result or a verified extension resource enables the contribution. A negative catalog result is authoritative when the selected session is archived or the active-session response reports `runtimeStatus: "absent"`. An existing runtime with `runtimeStatus: "discovering"` remains pending. Failures and pending reads keep the contribution hidden.

A post-mutation catalog refresh is a trailing read and never joins a catalog operation that started before the mutation. Same-target request IDs prevent older results from publishing over newer ones. The controller coalesces ordinary same-target refreshes. It permits one catalog request in flight across target changes and keeps only the latest queued target. It does not start another catalog load until the active load settles.

`SkillsConfigService` serializes catalog reloads, coalesces an identical `(agentDir, cwd, mutationGeneration)` request, and permits at most one active reload plus one replaceable pending request. A newer pending key replaces the prior pending request and settles its waiters with `SKILLS_CATALOG_SUPERSEDED`; an identical pending key coalesces. There is no third queue state or `SKILLS_CATALOG_BUSY` branch. Successful skill install, update, and toggle operations advance `mutationGeneration` in sessiond. Successful Pi package install, remove, update, enable, and disable operations run in the web/API process. The gateway uses a checked settings adapter that inspects `SettingsManager.drainErrors()` after construction, reload, and each flush. Fresh digest observations come from successful disk reads, distinguish missing settings files from storage or parse errors, and cannot authenticate a failed settings layer. The same checked reader is used by sessiond invalidation validation, which rejects evidence after any construction, reload, or layer-read error even if the SDK returned a settings object. The outbox advances the shared catalog generation only after successful checked flush or a successful fresh disk observation for `UNKNOWN_COMMITTED`. It preserves the original package or persistence error after invalidation acknowledgement.

The gateway generates the mutation ID internally and durably records `{ mutationId, profileIdentity, packageIdentity, operation }` in PI WEBUI-managed state under `$PI_WEBUI_DATA_DIR` before executing the mutation. Each outbox envelope publication uses a unique temporary file in the outbox directory, writes the complete serialized envelope, calls `FileHandle.sync()` on the temporary file, closes it, atomically renames it over the outbox path, then opens the containing directory and calls `FileHandle.sync()` before closing it. The gateway may call the package manager only after the `PREPARED` record with `invocationState: "NOT_STARTED"` and the subsequent `INVOKING` transition have each completed both sync barriers. A failure before rename leaves the previous envelope authoritative and prevents invocation. A failure after rename or during directory sync returns a retryable persistence error, preserves the complete new envelope when present, and never replays the package operation. Recovery validates the complete envelope, ignores unrenamed temporary files, and retains any durable `INVOKING` record for conservative invalidation. After operation settlement, the gateway checks all settings persistence errors and takes a fresh disk observation before sending the recorded invalidation. A conservative invalidation is also safe when an operation fails or the gateway restarts before learning its outcome. The outbox retries only catalog invalidation. Package operations execute once per original request.

The gateway removes an outbox entry only after sessiond acknowledges it. Failed acknowledgement returns the existing unknown-outcome error with the mutation ID. A single gateway worker drains pending entries on startup, on sessiond reconnection, and through a bounded exponential retry delay of 1, 2, 4, 8, 16, then 30 seconds until acknowledgement. Shutdown stops its timer after preserving pending entries. A catalog-list request first drains pending notifications for its profile and returns a retryable error if acknowledgement still fails, so a subsequent list cannot publish a pre-mutation catalog. Invalidation is harmless if an acknowledged entry is retried after a crash before removal. A checked settings adapter wraps each Pi `SettingsManager`. After every `flush()`, it drains `drainErrors()` and treats any returned error as a persistence failure. Fresh evidence construction uses a new or reloaded manager, drains initial and reload errors, and refuses to hash a scope whose settings read failed. A missing settings file is an empty successful layer, while a parse or storage error is never converted into an empty authenticated layer. A failed flush produces `UNKNOWN_COMMITTED` evidence only after a successful fresh disk observation and preserves the persistence error after invalidation acknowledgement. If the fresh observation fails, the outbox remains unresolved and retries observation without acknowledging the mutation.

The package mutation adapter provides a quiescent update boundary for both `/pi-packages` and package-plugin update operations. It reads configured entries from checked global and project settings and processes each `(source, scope)` sequentially. For each entry it constructs a `DefaultPackageManager` using the real `cwd` and `agentDir` and a read-only `SettingsManager` view containing that entry in only its original scope, then awaits `update(source)` before starting the next entry. This limits each SDK call to one package and one scope, so its promise settles after the only started npm or git worker settles. A failure stops later entries, waits for the active call to settle, then returns the original failure. The `INVOKING` fence remains until this boundary is quiescent. A rejected update records `UNKNOWN_COMMITTED`, takes its settings observation after quiescence, drains invalidation, and preserves the update error after acknowledgement.

`skillsConfigRoutes` and the sessiond proxy pass disconnect cancellation through to queued list requests. A disconnected request is removed from the pending queue. An active `DefaultResourceLoader.reload()` cannot be stopped and is allowed to finish, while the one-active-load limit bounds extension-factory work. A full queue is never admitted as a third state. The latest pending key replaces the previous pending key, and identical pending keys coalesce. The client API accepts an `AbortSignal` and drops publication on abort. The daemon queue owns work that has already started.

The package settings section remains reachable without a workspace and shows an instruction to select one. It sends no package list or mutation request in that state, including for direct `settings=packages` routes or a selected remote machine without a workspace. A request admitted with a workspace captures its machine and canonical `cwd`. If the selection changes, list requests are aborted and mutation result publication is retired, while the server-side operation continues once with its captured `cwd` and outbox owner.

The controller refreshes when machine/workspace/session scope changes, after a successful skill install, update, or toggle in `SkillsConfigDialog`, after the gateway acknowledges a Pi package install/remove/update/enable/disable generation notification, after selected-session readiness/recovery/reload callbacks, and when the document becomes visible again. Same-target request ownership controls publication after each refresh.

## Catalog invalidation authority

Gateway-to-sessiond catalog invalidation carries its lifecycle state and commit evidence so sessiond can enforce the generation boundary at its own route. The shared request contract is:

```ts
export type SkillCatalogInvalidationState =
  | "FLUSHED"
  | "UNKNOWN_COMMITTED";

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
  /** Monotonic per mutation ID, incremented after each fresh observation. */
  readonly evidenceRevision: number;
  /** Timestamp of the durable NOT_STARTED-to-INVOKING transition. */
  readonly invocationStartedAt: string;
  readonly observedAt: string;
  /** SHA-256 of canonical JSON for effective settings observed after invocation started. */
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

`PREPARED` is an outbox-only record state and is never represented by a sessiond request. `FLUSHED` requests carry a fresh settings observation taken after the durable mutation flush. `UNKNOWN_COMMITTED` requests carry a fresh settings observation taken after recovery or an uncertain package-manager result. The evidence identifies the effective settings owner through the outer mutation identity. For global scope, the digest covers effective global settings for the active profile and `cwd` is the canonical settings cwd used by that service. For project scope, it covers effective project settings for that canonical `cwd`. A `user` package scope maps to the global configuration scope. Sessiond resolves the active profile and settings for `cwd`, recomputes the digest, and accepts the evidence only when the profile, effective settings cwd, scope, and digest match and `observedAt` is not earlier than `invocationStartedAt`.

Every gateway mutation path supplies the exact canonical `cwd` used for its settings manager. `PiPackagePluginsConfigService` already receives `cwd` in `PiPackagePluginMutationRequest`. The `/pi-packages` mutation request and its `PiPackageService` boundary gain the same required `cwd`; its route normalizes and forwards that value, and the service constructs the package manager for that `cwd` at the mutation boundary instead of relying on a captured `process.cwd()`. A project-scoped removal therefore records and verifies the same project settings directory that the mutation changed. The evidence `configurationScope` is derived from the effective mutation scope after `user` is mapped to `global`.

The outbox accepts a `SkillCatalogMutationIdentity` before the package operation begins. It persists a local `PREPARED` record with `invocationState: "NOT_STARTED"`, then changes it atomically to `INVOKING` immediately before calling the package manager. Each publication of the complete outbox envelope uses a unique temporary file in the outbox directory, a complete write, temporary-file `FileHandle.sync()`, close, atomic rename, and containing-directory `FileHandle.sync()` before the publication is considered durable. The package manager is called only after the `INVOKING` publication completes both sync barriers. A failure before rename leaves the previous envelope authoritative and invokes no package operation. A failure after rename or during directory sync returns a retryable persistence error, preserves the complete new envelope when present, and never replays a package operation. Recovery ignores unrenamed temporary files, validates the complete envelope, and retains a durably recorded `INVOKING` record for conservative invalidation with its original invocation identity and timestamp. A successful mutation and durable flush produce a `FLUSHED` request with `evidenceRevision: 1`. A process exit or package-manager rejection after the `INVOKING` fence produces `UNKNOWN_COMMITTED` with a fresh observation and the same identity. The package manager is never replayed for an `UNKNOWN_COMMITTED` record.

A digest mismatch returns a retryable pending response without acknowledging the mutation or advancing the generation. An identical replay of the pending identity, revision, state, and complete evidence returns the same pending response without changing stored state. A different evidence object at the same revision or changed identity is a typed conflict. A lower revision is a typed retryable stale-evidence response, and the gateway reloads its latest durable outbox record and retries that evidence. The gateway retries the exact durable outbox bytes after transport loss or restart. After receiving a pending response, it rereads the applicable effective settings for the request's immutable `cwd` and `configurationScope`, increments `evidenceRevision`, records the new observation durably, and retries the same mutation identity. This lets recovery converge after a later settings write while preserving the original mutation ID. Pending sessiond records remain durable until the gateway receives an acknowledgement or a typed identity conflict, and the gateway continues to block applicable catalog reads while the record is unresolved.

The idempotency identity consists of the fields in `SkillCatalogMutationIdentity`. These fields cannot change after the outbox writes the `INVOKING` fence. `state`, `evidenceRevision`, `observedAt`, and `configurationDigest` may advance for the same identity. `invocationStartedAt` is immutable evidence of the original invocation fence. Sessiond stores pending lifecycle observations without advancing the generation. A retry with changed evidence must use a strictly greater `evidenceRevision`. An exact pending replay returns the stored pending response. A lower revision returns a typed retryable stale-evidence response, and the gateway reloads the latest durable outbox record before retrying. A matching observation advances the generation once and stores the acknowledgement. After acknowledgement, an exact identity replay returns the original generation regardless of later evidence fields. Reuse of a mutation ID with a different identity, a different evidence object at the same revision, or malformed state/evidence combinations returns a typed HTTP 409 conflict.

The settings digest is defined identically in gateway and sessiond. `canonicalJson` recursively sorts object keys lexicographically, preserves array order, emits compact JSON in UTF-8, and uses JSON's standard omission/null behavior for undefined or null values. Global evidence hashes `SettingsManager.getGlobalSettings()` for the active profile. Project evidence hashes `SettingsManager.getProjectSettings()` for the immutable `cwd`. The two layers are never merged for this digest.

## Activity Rail integration

The plugin's `visible` callback requires a selected session, the session-link service, and `state.projectManagerSkillInstalled === true`. Its `badge` callback reads the host-owned graph-availability projection and returns the availability dot only for a ready resolution.

The plugin receives the result through an additive `ActivityRailContext.sessionGraphResolution` projection. `ActivityRailHost` adds `refreshSessionGraph()` for the dialog's Refresh action. `PluginSessionGraphResolution` carries the resolver's status and, for `ready`, the selected link, text, artifact, verification, newer-unreadable metadata, and the exact source snapshot completeness status and reason. The app controller publishes the resolution and this source metadata atomically. The Activity Rail button continues to use `badge` synchronously.

The public plugin runtime state carries the optional boolean `projectManagerSkillInstalled`. `PluginRuntimeState` exposes the field, and `PiWebUiApp` sets it only from the controller result bound to the current machine/workspace/session scope.

`ClientCommand` adds optional `skillResource` metadata with Pi's file path and `sourceInfo`. The parser preserves that metadata from the session resource endpoint. This lets the controller distinguish extension-discovered temporary resources from stale file-backed entries without guessing based on command names alone.

`ActivityRailContribution` gains an optional `badgeLabel`. `ActivityRailDisplayItem` carries that field, and `ActivityRail` appends it to the accessible button name only when a badge is present. This keeps the decorative dot hidden from assistive technology while announcing “progress graph available” when the dot appears.

`PiWebUiApp` resolves an already-open dialog directly from the current plugin registry by its captured contribution ID and plugin-instance identity. This active-dialog lookup checks the captured machine, workspace, and session identity independently of the tray's `visible` predicate. Both `activeActivityRailItem()` and the `render()` call site use this lookup, so a hidden tray contribution retains its mounted dialog. `openActivityRailItem()` continues to apply the visibility predicate when opening a new dialog. `updated()` closes the captured dialog when the selected identity changes or its plugin instance unloads. A same-target skill refresh can therefore hide the rail icon while leaving the already-open graph dialog available. A real DOM test proves the graph element remains connected through pending, failed, and negative same-target skill refreshes.

A same-target skill refresh may hide the tray icon while the graph dialog remains available. A scope change closes the dialog. `ActivityRail` adds a desktop focus fallback to its always-present Settings button. Narrow layouts use the existing compact-rail launcher. The graph panel preserves focus and horizontal scroll across background publications and focuses its heading if a changed graph removes the focused action.

## Theme and layout

The graph panel replaces undefined variables such as `--surface-raised` with established theme tokens. The graph surface uses `--pi-bg`, its border uses `--pi-border-muted`, and graph text uses `--pi-text`. Secondary labels use `--pi-text-secondary`. Warning and error accents use `--pi-warning` and `--pi-danger` without using those accent colors as the only text foreground.

The `<pre>` keeps `white-space: pre` and horizontal overflow scrolling. The edge fade follows the graph surface token. The responsive metadata layout and all graph rows remain unchanged.

## Failure and lifecycle behavior

The graph and skill controllers are owned by the mounted `PiWebUiApp`. The graph controller's selected-target input and public `PluginSessionGraphResolution` projection are updated atomically. The dialog reads that projection and does not start its own resolver operation. A `refreshSessionGraph()` host callback refreshes the authoritative link snapshot before bypass-cache resolution. Controller lifetime follows the separate tray and dialog owners. Selection-scope change or source-plugin unload closes the dialog; hiding the rail item alone does not.

An active graph dialog remains attached during same-target skill loading, refresh failure, or confirmed skill removal, even while the rail contribution is hidden. It closes when machine, workspace, or session identity changes. Controller teardown occurs after both rail and dialog ownership end. The graph panel preserves focus and horizontal scroll through unchanged background publications. When a focused action disappears because the selected graph changes, focus moves to the graph panel heading. Closing the dialog restores focus to the original rail button when connected, otherwise to the Settings button on desktop or the compact rail launcher on narrow layouts.

A failed current-target skill check hides the tray icon. A graph probe/read failure or exhausted resolver budget leaves the badge absent and preserves the graph dialog's existing diagnostics.

## Verification plan

- Resolver tests prove that availability follows content classification for PM-named and non-PM graphs, extensionless file links, HTTP(S) links, and graphless content with graph-like labels or filenames.
- Graph controller tests cover all link snapshot statuses, status-only transitions, unchanged link sets across message-only revisions, target changes, stale completion, disposal, same-target content replacement and removal, no-store scheduled probes and reads, pass deadline, fixed-delay retry, one shared result for the badge and dialog, and graph snapshot refresh after an error.
- Skill controller tests cover global, project-local and explicitly configured resources, verified temporary extension resources, removed extension files and overlapping source paths, stale file-backed session skills, missing and unavailable catalogs, archived sessions avoiding runtime reads, cold-session initialization and recovery/reload callbacks, target changes, request IDs, post-mutation trailing refresh from both SkillsConfigDialog and Pi package operations, late same-target success and failure, one active plus one pending daemon catalog load, disconnect retirement through the gateway, mutation-generation fencing, and queue saturation.
- Activity Rail tests cover hidden visibility until the installed-skill projection is true, dot presence only after a ready graph result, accessible naming only while the dot is present, an open graph dialog during same-target refresh/removal, rail visibility becoming false without closing that dialog, active-dialog Refresh after rail visibility ends, unchanged background updates preserving focus and scroll, and desktop/compact focus restoration.
- Theme tests assert use of supported `--pi-*` tokens, preserved preformatted text, and horizontal scrolling. Existing responsive layout assertions remain.
- Run the focused Session Graph and controller tests, plugin/client typecheck, lint for changed files, then `npm run verify:fast`.
- Update the canonical plugin guidance in `docs/plugins.md` and `docs/plugins.html`, and add a patch Changeset for the user-visible behavior.

## Approved mockup

![Activity Rail availability dot](assets/2026-11-24-session-graph-availability-dot.png)

The approved option is the small availability dot on the Progress graph icon. The “NEW” pill and count badge were not selected.
