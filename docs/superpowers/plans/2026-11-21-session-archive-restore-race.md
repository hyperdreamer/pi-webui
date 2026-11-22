# Session archive and restore race implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the deterministic
> subagent-driven-development controller to implement this plan task-by-task.

**Goal:** Keep sessions restorable when delayed writes finish after archive, and recover narrowly identified historical metadata orphans without losing existing bytes.

**Architecture:** A synchronous manager append guard and service-owned retirement and archive markers fence late writers and runtime opens. Descriptor-bound snapshots, exclusive destination-local publication, a durable archive index, and a strict orphan predicate protect files through archive, restore, quarantine, and startup reclaim.

**Tech Stack:** TypeScript, Node.js filesystem APIs, the installed Pi coding-agent SDK, Vitest, Changesets.

## Global Constraints

- The approved authority is `docs/superpowers/specs/2026-11-21-session-archive-restore-race-spec.md`, including sections 2–11 and its five Resolved decisions. Read it in full before each task. The companion design and requirements are `docs/superpowers/specs/2026-11-21-session-archive-restore-race-design.md` and `docs/superpowers/specs/2026-11-21-session-archive-restore-race-requirements.md`. Where they differ, the specification and its Resolved decisions govern.
- Execute Tasks 1–9 in one sequential lane. Earlier committed task outputs are inputs to later tasks. Every commit must compile and keep the existing and newly applicable suite green.
- Change only the exact created and changed paths in specification section 2. Keep the specifically retained source and tests byte-preserved except for the explicitly allowed test adjustments. Do not alter dependencies, generated output, package versions, archive/index/JSONL formats, migration behavior, API shapes, sessiond protocol, or the approved inputs.
- Use the specification's precise TypeScript signatures, messages, first-rejection order, diagnostic fields, state transitions, mutation reporting, error identities and durability requirements. Type-only imports use `.js` specifiers.
- Apply the single-writer assumption for the session and archive directories, and support an archive data directory on another filesystem. Never infer restore ownership from byte equality.
- Each quoted name in a task is one distinct top-level `it` or `test` with exactly that name. Implement the corresponding required assertion in the specification's section 9 table, including the described matrices, plus the fixtures and observations in section 8. Retain all pre-existing tests named in sections 9.3 and 9.6–9.10.
- Use real temporary directories, deferred promises, real SDK integration where specified, and no timing sleeps. Release deferred work, dispose services, restore mocks, and clean owned fixture roots. Record explicit platform skips for unavailable FIFO/socket or second-filesystem fixtures.
- Preserve the installed SDK and lockfile versions. Discover the manager's append surface by walking its prototype chain, record the observed installed SDK version, compare it with the eleven-method specification inventory, and exercise real persisted bytes.
- Run focused tests first, then `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial` at each task commit. Run the full serial suite alone, without other heavy jobs. Record exact command exits and test counts. If a staged export is unused, exercise its real contract in the owned named tests rather than adding a no-op consumer or ignoring Knip.
- Follow `.agents/skills/code-quality-architecture/SKILL.md`, `.agents/skills/testing-guide/SKILL.md`, and `.agents/skills/changeset-changelog/SKILL.md`.
- Do not reboot, power off, restart sessiond, or perform any host transition during plan execution. The implementation handoff must state that the long-lived session daemon needs a manual restart to load the delivered code.
- Before final acceptance run the complete section 11 verification commands and obtain an independent frontier implementation audit with zero defects, including the specified disposable mechanism-negative controls.

## Task 1: Guard the installed SDK append boundary

**Implementer tier:** Advanced

**Files:**

- Create: `src/server/sessions/sessionManagerWriteGuard.ts`
- Test: `src/server/sessions/sessionManagerWriteGuard.test.ts`

**Interfaces:**

- Consumes: SDK `SessionManager` and its private callable `_appendEntry(entry: SessionEntry): void`, plus the existing `PiSessionManager`, `PiAgentSession`, and `PiSessionLogger` types from `piSessionService.ts`.
- Produces: `MetadataWriteSuppressionReason = "retired" | "archiving"`, `MetadataWriteResult = { status: "written" } | { status: "suppressed"; reason: MetadataWriteSuppressionReason }`, `SessionManagerWriteLifecycle` with `decorate(manager: PiSessionManager): void` and `register(session: PiAgentSession): void`, and `guardSessionManagerWrites(manager, suppressionReason, logger): void` with the exact signature in specification section 3.1.

- [ ] **Step 1: Write the SDK contract tests.** In a new test file use real persisted SDK managers and the fixture requirements in sections 8.4 and 9.5. Add these exact names, with every live and suppressed byte assertion from section 9.5.

```text
guards every installed SDK append method after retirement
guards every installed SDK append method during archive admission
preserves SDK instance identity and forwards non-appending methods
installs one wrapper when a manager is decorated repeatedly
propagates a genuine SDK append exception unchanged
fails explicitly when the real SDK append choke point is unavailable
retains public append return shapes when an append is suppressed
```

- [ ] **Step 2: Confirm the new boundary fails before implementation.** Run `npm test -- --run src/server/sessions/sessionManagerWriteGuard.test.ts` and record the expected missing-module or behavioral failure. Confirm the discovered append inventory consists of `appendMessage`, `appendThinkingLevelChange`, `appendModelChange`, `appendUsage`, `appendCompaction`, `appendCustomEntry`, `appendSessionInfo`, `appendCustomMessageEntry`, `appendContextEdit`, `appendLabelChange`, and `branchWithSummary`.
- [ ] **Step 3: Implement the in-place guard.** Add the exact types in section 3.1. Keep a module-local `WeakMap<PiSessionManager, InstalledSessionManagerGuard>` and preserve object identity and prototype. Lightweight non-SDK managers are a no-op. A real manager without a callable private choke point throws the specified compatibility error. Cross the private boundary through `unknown` and `AppendEntrySurface`; capture the original method only once. Re-decoration updates stored callbacks and logger. The wrapper is a regular function and checks the current suppression reason immediately before `original.call(manager, entry)`.

```ts
const reason = installed.suppressionReason();
if (reason !== undefined) {
  installed.logger.info(
    { sessionId: manager.getSessionId(), reason, description: `SDK append ${entry.type}` },
    "suppressed session metadata write",
  );
  return;
}
original.call(manager, entry);
```

Preserve SDK validation, bookkeeping, return shapes, genuine error identity, and the OQ-5 shared-manager limitation.
- [ ] **Step 4: Verify and commit.** Run `npm test -- --run src/server/sessions/sessionManagerWriteGuard.test.ts`, `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit only these two files with message `fix(sessions): guard SDK session manager appends`.

## Task 2: Add descriptor-bound snapshots and exclusive file publication

**Implementer tier:** Advanced

**Files:**

- Create: `src/server/sessions/sessionArchiveFiles.ts`
- Test: `src/server/sessions/sessionArchiveFiles.test.ts`

**Interfaces:**

- Consumes: Node `lstat`, `open`, descriptor `stat`/`readFile`/`sync`/`close`, `link`, `unlink`, SHA-256, and bigint device/inode values.
- Produces: the exact `SessionFileIdentity`, `SessionFileSnapshot`, `SessionFileReadResult`, `SessionFileIntegrityError`, `readSessionFileSnapshot(path): Promise<SessionFileReadResult>`, `publishSessionFile(snapshot, destinationPath, onPublished?): Promise<SessionFileSnapshot>`, `removeVerifiedSessionFile(snapshot): Promise<void>`, and `syncSessionDirectory(path): Promise<void>` declarations in specification section 3.2.

- [ ] **Step 1: Write the filesystem contract tests.** Add these exact names and the full section 9.1 assertions with real file and path fixtures.

```text
reads a regular session file through a matching non-following descriptor
rejects a symlink or non-regular file without following or blocking on it
rejects a path replacement between lstat and open
publishes through an exclusive sibling temp and a no-replace link
preserves an occupied publication destination including a broken symlink
removes only its own temp after a publication write failure
preserves a temp collision that it did not create
rejects corrupted temp bytes before linking the destination
preserves a published destination when later verification or synchronization fails
removes a source only after rechecking its inspected device and inode
closes directory handles after successful and failed synchronization
```

- [ ] **Step 2: Run the red check.** Run `npm test -- --run src/server/sessions/sessionArchiveFiles.test.ts` and record the expected missing-module or behavior failure.
- [ ] **Step 3: Implement the three file operations and directory sync.** For snapshots, `lstat` with bigint, open `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, match regular-file device/inode with `fstat`, read through the handle, hash the exact independent buffer, preserve original exceptions, and close in `finally`. For publication follow section 6.1 in order: acquire `<destination>.pi-webui-<uuid>.tmp` with `wx`, write/sync/close, reopen and verify length/hash, `link` to destination without replacement, invoke `onPublished` immediately, remove only the owned temp, verify destination length/hash and linked inode, sync destination and its directory. Keep the source and published path on later failures. For removal perform the fresh bigint `lstat` identity check immediately before unlink, with the exact integrity error on mismatch. Open directories with `O_RDONLY | O_DIRECTORY`, sync, and always close.

```ts
if (current.dev !== snapshot.identity.dev || current.ino !== snapshot.identity.ino || !current.isFile()) {
  throw new SessionFileIntegrityError(snapshot.path, "source-identity-changed");
}
await unlink(snapshot.path);
```

- [ ] **Step 4: Verify and commit.** Run `npm test -- --run src/server/sessions/sessionArchiveFiles.test.ts`, `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit only the two task files with message `fix(sessions): publish archive files without replacement`.

## Task 3: Inspect and quarantine historical metadata orphans

**Implementer tier:** Capable

**Files:**

- Create: `src/server/sessions/sessionArchiveOrphan.ts`
- Test: `src/server/sessions/sessionArchiveOrphan.test.ts`

**Interfaces:**

- Consumes: `ArchivedSessionRecord` from `sessionArchiveStore.ts` and `SessionFileSnapshot`, `readSessionFileSnapshot(path: string): Promise<SessionFileReadResult>`, `publishSessionFile(snapshot: SessionFileSnapshot, destinationPath: string, onPublished?: () => void): Promise<SessionFileSnapshot>`, `removeVerifiedSessionFile(snapshot: SessionFileSnapshot): Promise<void>`, and `syncSessionDirectory(path: string): Promise<void>` from `sessionArchiveFiles.ts`.
- Produces: `ArchiveOrphanMetadata`, `ArchiveOrphanRejectionReason`, `ArchiveOrphanCandidate`, `ArchiveOrphanInspection`, `ArchiveOrphanIntegrityError`, `QuarantinedArchiveOrphan`, `ArchiveOrphanReclaimOutcome`, `ArchiveOrphanReclaimResult`, `inspectArchiveOrphan(record, candidatePath): Promise<ArchiveOrphanInspection>`, and `quarantineArchiveOrphan(candidate, orphanDirectory): Promise<QuarantinedArchiveOrphan>` exactly as specified in section 3.3.

- [ ] **Step 1: Write the predicate and quarantine tests.** Add the exact names below and each corresponding assertion in section 9.2, using the real SDK line and canonical archive in section 8.1.

```text
accepts the exact orphan line emitted by the installed SDK
accepts the final archived record as the orphan parent
accepts an earlier archived branch record as the orphan parent
accepts a null orphan parent after a leaf reset
accepts the archived header id as an any-record parent
accepts ISO timestamps with UTC and numeric offsets
rejects invalid UTF-8 without replacing its bytes
rejects carriage returns and a leading BOM
rejects empty multiline and unterminated candidate files
rejects non-JSON candidate content
rejects JSON arrays null and primitive candidates
rejects a candidate whose type is not session_info
rejects unknown candidate keys
rejects missing or empty candidate ids
rejects non-ISO impossible and non-string timestamps
rejects missing empty whitespace-only and non-string names
rejects missing empty and non-string parent ids
rejects a missing or unreadable archived file
rejects a headerless or malformed archived first record
rejects an archived header for another session
rejects a parent absent from every archived record
rejects a candidate outside the archived original path
rejects candidate symlinks directories FIFOs and sockets before reading
reports descriptor and read failures with their exact rejection reasons
returns the first rejection in predicate order
quarantines two identical candidates into different attempt directories
copies inspected bytes before checking and unlinking the candidate pathname
preserves a replacement candidate at its original path
retains both paths after quarantine byte verification fails
preserves the source and retained attempt after quarantine IO fails
preserves quarantined bytes when final directory synchronization fails after source removal
quarantines across filesystems with the same copy protocol
```

- [ ] **Step 2: Run the red check.** Run `npm test -- --run src/server/sessions/sessionArchiveOrphan.test.ts` and record the expected missing-module or behavior failure.
- [ ] **Step 3: Implement the exact ordered predicate.** Apply section 5 rules 1–7 in order and return the first literal rejection. An initial candidate `ENOENT` is absent, a later disappearance is identity-changed. Decode fatal UTF-8 with `ignoreBOM: true`, distinguish CR and leading BOM, require exactly one final LF, parse one non-array object, validate the exact allowed keys and ordered field rules, then bind the archive header ID, any-record parent ID, and resolved absolute original path. Validate the strict timestamp regex, finite `Date.parse`, Gregorian day/leap-year bounds, time components and offset ranges.

```ts
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
```

Use the inspected buffer unchanged. For quarantine, sync the parent of the orphan root every attempt, create a unique nonrecursive `<safe-session-id>-<sha256>-<suffix>` directory and sync the root, publish `session-info.jsonl` using Task 2, verify copied bytes, recheck candidate inode immediately before unlink, then sync both required directories. Translate byte/identity failures to the exact orphan integrity errors and preserve copied/current files. Follow section 6.5 for all pre- and post-unlink failures.
- [ ] **Step 4: Verify and commit.** Run `npm test -- --run src/server/sessions/sessionArchiveOrphan.test.ts`, `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit only the two task files with message `fix(sessions): quarantine recognized archive orphans`.

## Task 4: Make archive and restore durable and conservative

**Implementer tier:** Capable

**Files:**

- Modify: `src/server/sessions/sessionArchiveStore.ts:1-319`
- Modify and test: `src/server/sessions/sessionArchiveStore.test.ts`
- Modify and test: `src/server/sessions/piSessionService.sessionsChanged.test.ts`

**Interfaces:**

- Consumes: `readSessionFileSnapshot(path: string): Promise<SessionFileReadResult>`, `publishSessionFile(snapshot: SessionFileSnapshot, destinationPath: string, onPublished?: () => void): Promise<SessionFileSnapshot>`, `removeVerifiedSessionFile(snapshot: SessionFileSnapshot): Promise<void>`, and `syncSessionDirectory(path: string): Promise<void>` from `sessionArchiveFiles.ts`, plus `inspectArchiveOrphan(record: ArchivedSessionRecord, candidatePath: string): Promise<ArchiveOrphanInspection>` and `quarantineArchiveOrphan(candidate: ArchiveOrphanCandidate, orphanDirectory: string): Promise<QuarantinedArchiveOrphan>` from `sessionArchiveOrphan.ts`.
- Produces: unchanged `ArchiveSessionInput`, `ArchivedSessionRecord`, `SessionArchiveFile`, and `SessionArchiveMutationError` contracts; `SessionArchiveStoreOptions`, `SessionArchiveDiagnostic`, `SessionArchiveIndexWriteError`, `SessionArchiveIndexState`, `SessionArchiveIndexOperation`, `reclaimOrphan(sessionId): Promise<ArchiveOrphanReclaimOutcome>`, and `reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>` with the exact section 3.4 signatures; the section 7.1 `SessionArchiveRestoreRecordError`.

- [ ] **Step 1: Add store regressions and retarget invalidation faults.** Add the following exact names to `sessionArchiveStore.test.ts`. Preserve the nine existing names and assertions listed in section 9.3. In `piSessionService.sessionsChanged.test.ts` preserve all names and assertions in section 9.10, targeting active-source unlink and index-destination rename rather than a blanket first unlink/rename. A restore publication followed by index failure must preserve the archive source.

```text
restores an archive when its original path is absent
quarantines the historical metadata orphan before restoring its archive
refuses restore over a valid session for another id
refuses restore over a valid session for the archived id
refuses restore over unrelated valid JSONL
refuses restore over a byte-identical archive copy
refuses restore over malformed unknown empty and multiline content
refuses restore over an unknown-key metadata stub
refuses restore over a metadata stub with an unbound parent
refuses restore over symlinks directories FIFOs and sockets
refuses restore over a broken symlink
preserves a destination created after orphan quarantine
preserves all bytes when quarantine identity verification fails
reports the existing conflict when quarantine IO fails
leaves no partial destination after temp write verification or sync fails
syncs restored bytes and their directory before removing the archive record
preserves a durable restored destination when record removal fails
returns the ordinary conflict when retrying a restore whose record write failed
succeeds with an unreferenced archive warning when source removal fails
does not relink or delete an unreferenced source on a later restore
preserves an archive source replaced before its final unlink
restores a legacy record without archivePath by removing only its index entry
restores a legacy record without originalPath by removing only its index entry
restores a legacy record with equal paths by removing only its index entry
publishes archive copies exclusively and preserves a colliding file
reuses a verified archive copy after a pre-commit failure
reuses a committed archive whose active source is already absent
syncs the archive index and directory before removing active files
preserves active files when index write sync or rename fails before publication
preserves active files and archive copies when index directory sync fails
reports committed workspaces when active removal fails
reclaims only indexed matching orphans and reports every other candidate
continues orphan reclaim after an individual inspection or quarantine failure
serializes restore and reclaim with other archive mutations
```

- [ ] **Step 2: Run the red checks.** Run `npm test -- --run src/server/sessions/sessionArchiveStore.test.ts` and `npm test -- --run src/server/sessions/piSessionService.sessionsChanged.test.ts`. Record the initial results and which new contract fails. Retarget and retain these exact existing invalidation tests, with the section 9.10 assertions.

```text
broadcasts all committed archive workspaces even when active-file cleanup fails
invalidates after restore moves a file but the index write fails
does not broadcast if archive persistence never commits
```

- [ ] **Step 3: Implement durable index replacement and archive.** Keep the existing exclusive operation queue and index parser. Write the existing temp-name template with `wx`, exact formatted JSON plus LF, file sync, close, rename, and index-directory sync. On any failure re-read the index and compare each affected canonical record against both intended and previous values, reporting `intended`, `previous`, `mixed`, or `unknown` in `SessionArchiveIndexWriteError` with the original cause. Never decide commit state from the throwing syscall. Preserve all files on an ambiguous write. Prepare all archive copies before writing the index, use verified exclusive publication or verify an existing copy, preserve differing collisions, handle the existing committed record with missing active source, and only after durable index commit verify and remove each unchanged source then sync its directory. Preserve committed CWD mutation reporting.

```ts
type SessionArchiveIndexState = "intended" | "previous" | "mixed" | "unknown";
```

- [ ] **Step 4: Implement restore and reclaim.** For absent/equal record paths perform only the durable record write. Otherwise detect occupancy with `lstat`, run one exact orphan inspection/quarantine at most, preserve unknown occupants and existing conflict text, and use exclusive no-replace publication with the synchronous mutation hook. Sync the restored file and directory before index removal. Wrap record-removal failures in the specified restore-record and mutation errors. After the record is durably removed, identity-check/unlink/sync the archive source, reporting failure as `restore-unreferenced-archive` while returning success. Add targeted and one-snapshot bulk reclaim using one private helper inside the store queue, without recursively acquiring it. Contain diagnostic callback exceptions.
- [ ] **Step 5: Verify and commit.** Run the two focused commands above, `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit the three task files with message `fix(sessions): make archive restore durable and recover orphans`.

## Task 5: Inject guarded command naming

**Implementer tier:** Standard

**Files:**

- Modify: `src/server/sessions/sessionCommandService.ts:1-305`
- Modify and test: `src/server/sessions/sessionCommandService.test.ts`

**Interfaces:**

- Consumes: `MetadataWriteResult` from `sessionManagerWriteGuard.ts`.
- Produces: generic `SessionCommandNaming<TSession extends CommandSession = CommandSession>` with optional `listSessionNames` and `writeSessionName(session, name, description): MetadataWriteResult`, where `description` is exactly `"command session name" | "related session name"`. The constructor and private adapter signatures are those in specification section 3.6.

- [ ] **Step 1: Write command regressions.** Add these exact names with section 9.6 assertions, keeping every existing test and the listed fork, clone, tree and reload contracts.

```text
routes direct and related names through the injected metadata writer
returns bare done and publishes no name when direct naming is suppressed
publishes no related name when the metadata writer suppresses it
propagates a direct naming persistence failure unchanged
preserves related naming failure output for a genuine persistence exception
```

- [ ] **Step 2: Run the red check.** Run `npm test -- --run src/server/sessions/sessionCommandService.test.ts` and record the new failures.
- [ ] **Step 3: Implement the adapter.** Delegate to the injected callback if present. Otherwise invoke `session.setSessionName(name)` and return `{ status: "written" }`. `/name` returns bare `{ type: "done" }` when suppressed. Related naming returns silently on suppression, while a real exception still produces the existing `Session created, but naming failed: ...` output. Preserve naming counters, current-leaf recheck, tree replacement admission, existing responses and events.

```ts
const result = this.writeSessionName(active.runtime.session, name, "command session name");
if (result.status === "suppressed") return { type: "done" };
this.publishSessionName(active.runtime.session);
```

- [ ] **Step 4: Verify and commit.** Run `npm test -- --run src/server/sessions/sessionCommandService.test.ts`, `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit the two task files with message `fix(sessions): route command naming through metadata admission`.

## Task 6: Retire session objects and guard lifecycle writes

**Implementer tier:** Capable

**Files:**

- Modify: `src/server/sessions/piSessionService.ts:1-1580`, `src/server/sessions/piSessionService.ts:1729-1786`, `src/server/sessions/piSessionService.ts:2305-2345`, `src/server/sessions/piSessionService.ts:4334-4419`, `src/server/sessions/piSessionService.ts:4559-5055`, `src/server/sessions/piSessionService.ts:5280-5315`, `src/server/sessions/piSessionService.ts:5435-5605`, `src/server/sessions/piSessionService.ts:6086-6635`
- Create and test: `src/server/sessions/piSessionService.archiveRestoreRace.test.ts`

**Interfaces:**

- Consumes: `MetadataWriteResult`, `MetadataWriteSuppressionReason`, `SessionManagerWriteLifecycle`, and `guardSessionManagerWrites` from Task 1; `SessionCommandNaming<PiAgentSession>.writeSessionName` from Task 5; the existing runtime factory and session manager contracts.
- Produces: the section 3.5 retired-object set, archive-ID count map, manager-owner weak map and write lifecycle; `retireSession`, `sessionWritable`, `metadataWriteSuppressionReason`, `assertSessionWritable`, and `writeSessionMetadata`; the runtime-factory `sessionWriteLifecycle` option and manager decoration/registration; the specified metadata-result signatures.

- [ ] **Step 1: Add retirement and manager tests.** Create the race test file with the real gateway, real archive store, real user-only file and SDK setup from sections 8.4 and 9.4. Add the following exact names and their listed observations. Keep the existing prompt queue, lifecycle, archive cleanup, model policy, tree and fork-commit tests unchanged.

```text
restores a session archived before a deferred generated title completes
rejects a retired fork continuation after asynchronous related-name lookup
rejects a retired clone continuation after asynchronous related-name lookup
suppresses the SDK model append when deferred auth completes after archive
suppresses a related-session rename whose replacement was retired
suppresses parent and child link writes after asynchronous subsession setup
suppresses deferred tree work after its runtime is stopped
suppresses late shell and compaction appends after runtime retirement
retires the registered session before closeActive awaits a pending open
keeps the same session writable after in-place reload
retires the replaced object before an asynchronous rebind continues
retires both existing and pending sessions during service disposal
guards initial and SDK-created replacement managers before their first append
guards a manager created by the real SDK fork path
follows the replacement owner when the SDK reuses one manager for an in-memory fork
permits policy and creation-source appends before initial runtime binding
rethrows genuine metadata persistence failures unchanged
```

- [ ] **Step 2: Run the red check.** Run `npm test -- --run src/server/sessions/piSessionService.archiveRestoreRace.test.ts` and record failures in the new assertions.
- [ ] **Step 3: Install lifecycle ownership and final metadata admission.** Initialize empty collections and wire `sessionManagerWriteLifecycle` into `createRuntimeWithOneShotSessionOptions` before the injected runtime factory call and register every returned session, including SDK replacements and injected runtimes. The guard follows the current manager owner, with the marked-ID fallback before an owner exists. Retire registered objects before the first `closeActive` or `dispose` await and re-collect after pending opens. Retire an old rebind object before the first await, register the replacement, and retire failed creations before teardown. Keep in-place reload writable. Wire the seven exact metadata descriptions in section 3.5 into the generated title, command/related name, policy, creation source, parent-link and child-marker write sites. Preserve the existing generated-title identity guard and comment.

```ts
const reason = this.metadataWriteSuppressionReason(session);
if (reason !== undefined) {
  this.logger.info({ sessionId: session.sessionId, reason, description }, "suppressed session metadata write");
  return { status: "suppressed", reason };
}
write();
return { status: "written" };
```

Check `assertSessionWritable` before entry/policy counters and session-bearing tree-exclusive work, retaining the existing live tree-error priority. On suppression skip success verification and publication. Preserve real SDK error identity, initialization rollback and policy transition semantics. Follow OQ-5 for a manager shared by in-memory replacement objects.
- [ ] **Step 4: Verify and commit.** Run `npm test -- --run src/server/sessions/piSessionService.archiveRestoreRace.test.ts`, `npm test -- --run src/server/sessions/sessionCommandService.test.ts`, `npm test -- --run src/server/sessions/piSessionService.promptQueue.test.ts src/server/sessions/piSessionService.lifecycle.test.ts src/server/sessions/piSessionService.archiveCleanup.test.ts src/server/sessions/piSessionService.modelPolicy.test.ts src/server/sessions/piSessionService.tree.test.ts src/server/sessions/piSessionService.forkCommit.test.ts`, then `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit the two task files with message `fix(sessions): retire runtimes before late metadata writes`.

## Task 7: Serialize archive admission, pending opens and recovery sweeps

**Implementer tier:** Capable

**Files:**

- Modify: `src/server/sessions/piSessionService.ts:239-241`, `src/server/sessions/piSessionService.ts:493-503`, `src/server/sessions/piSessionService.ts:1225-1580`, `src/server/sessions/piSessionService.ts:1619-1728`, `src/server/sessions/piSessionService.ts:2474-2625`, `src/server/sessions/piSessionService.ts:3492-3785`, `src/server/sessions/piSessionService.ts:3982-4095`, `src/server/sessions/piSessionService.ts:4334-5055`, `src/server/sessions/piSessionService.ts:5435-5605`, `src/server/sessions/piSessionService.ts:6298-6395`
- Modify and test: `src/server/sessions/piSessionService.archiveRestoreRace.test.ts`

**Interfaces:**

- Consumes: the Task 4 `SessionArchiveStore` methods and `ArchiveOrphanReclaimOutcome`, the Task 6 retirement and write lifecycle, and the existing `PendingSessionOpen`, `PiSessionLookup`, `CreateSessionRuntimeOptions`, `ActiveSession<PiSessionRuntime>`, and notification policy types.
- Produces: the remaining section 3.5 APIs `beginArchive`, `endArchive`, `withArchiveMarkers<T>`, `assertArchiveInactive`, `hasArchiveBlockingWork`, `reportArchiveDiagnostic`, `sweepArchivedSessionOrphan`, and `resolveActiveSession`; optional repository `reclaimOrphan`; optional logger `warn`; early lookup and resolved single-flight reservations; marker-scoped archive, restore, deletion and cleanup.

- [ ] **Step 1: Add admission, open-race and failure tests.** Add the exact names below to the existing race file, with every assertion and interleaving specified in sections 8.3, 9.4 and its marker-release paragraph.

```text
rejects a deferred policy append after archive releases its marker
rejects a deferred Exact model route after archive releases its marker
suppresses an SDK custom-message drain after teardown and marker release
suppresses a parent notification after its asynchronous open was retired
finishes retired runtime teardown when a pending open reveals busy archive work
tracks an open before archive lookup and retires or refuses its late runtime
tracks a prefix lookup before session listing and refuses its late runtime
keeps resolved single-flight opening across exact and prefix lookup reservations
refuses status and runtime opens throughout restore publication
refuses create binding while its id is being archived
refuses archive while an entry mutation is active
refuses archive while a model-policy mutation is active
archives successfully while holding its own tree-exclusive reservation
serializes detach-parent file rewriting before archive removal
reserves a tracked-child open before its header read is released
reserves a parent-notification open before its header read is released
reports the affected-record state for each index write operation
preserves the candidate when the orphan root cannot be synchronized
quarantines a historical stub during the bounded post-archive sweep
preserves and reports a non-matching post-archive file
releases one archive marker reference without releasing another owner
releases restore markers after success and failure
releases deletion markers while keeping retired managers fenced
releases the marker after a pre-commit single archive failure
releases the marker after a pre-commit bulk archive failure
releases the marker after a pre-commit tree archive failure
releases the marker after a pre-commit cleanup failure
keeps a session read-only after a post-commit single archive failure
keeps sessions read-only after a post-commit bulk archive failure
keeps sessions read-only after a post-commit tree archive failure
keeps sessions read-only after a post-commit cleanup failure
releases force-cleanup markers after failure while retaining archived read-only state
releases every marker when runtime teardown or unread cleanup fails
```

- [ ] **Step 2: Run the red check.** Run `npm test -- --run src/server/sessions/piSessionService.archiveRestoreRace.test.ts` and identify failures for the new barriers and marker-release cases.
- [ ] **Step 3: Implement reference-counted markers and open reservations.** Deduplicate full IDs in first-seen order, increment them synchronously before the marked operation, and release in `finally`. Use exact and prefix marker checks without bypassing CWD authorization. Before the first async resolution, reserve `JSON.stringify(["lookup", scopedCwdOrNull, requestedId])` using `Promise.resolve().then(...)`; reserve resolved opens under `JSON.stringify(["resolved", canonicalizeStoredCwd(cwd), sessionId])`. Release only matching reservations and avoid self-wait. Include exact and full-ID-prefix reservations in `pendingSessionOpenPromises`. Reserve tracked-child and parent-notification opens before their header read. Recheck admission after each required await and immediately before creation/binding.

```ts
const ids = [...new Set(sessionIds)];
for (const id of ids) this.beginArchive(id);
try {
  return await operation();
} finally {
  for (const id of ids) this.endArchive(id);
}
```

- [ ] **Step 4: Cover all archive-family entry points.** Use the exact section 4.4 marker table for single, bulk, tree, cleanup, force-cleanup, restore and archived deletion, preserving existing order queues, busy handling and response shapes. Recheck the specified `hasArchiveBlockingWork` predicate without counting the current tree-exclusive owner. After pending opens, archive close must finish retired teardown and then throw the existing busy error when needed. After each successful archive result run one bounded targeted reclaim before marker release, with no duplicate sweep in the fallback. Initialize the logger before the default store, connect diagnostics, preserve logger receiver and use `warn` when available. Follow the section 7.3 messages and fields.
- [ ] **Step 5: Verify and commit.** Run `npm test -- --run src/server/sessions/piSessionService.archiveRestoreRace.test.ts`, `npm test -- --run src/server/sessions/piSessionService.sessionsChanged.test.ts`, `npm test -- --run src/server/sessions/piSessionService.promptQueue.test.ts src/server/sessions/piSessionService.lifecycle.test.ts src/server/sessions/piSessionService.archiveCleanup.test.ts src/server/sessions/piSessionService.modelPolicy.test.ts src/server/sessions/piSessionService.tree.test.ts src/server/sessions/piSessionService.forkCommit.test.ts src/server/sessions/sessionCleanup.test.ts`, then `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit the two task files with message `fix(sessions): fence archive operations and pending opens`.

## Task 8: Reclaim orphans before runtime startup and verify listing

**Implementer tier:** Advanced

**Files:**

- Modify: `src/server/sessiond/sessionDaemonStartup.ts:1-100`
- Modify and test: `src/server/sessiond/sessionDaemonStartup.test.ts`
- Modify and test: `src/server/sessions/piSessionManagerGateway.test.ts`

**Interfaces:**

- Consumes: `SessionArchiveStore.reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>`, `defaultSessionArchiveFilePath()`, existing `SessionDaemonStartupLogger` and migration result types, and existing gateway listing and initial commit APIs.
- Produces: optional `reclaimArchiveOrphans?: () => Promise<ArchiveOrphanReclaimResult>` on `SessionDaemonStartupSteps<Runtime>`, unchanged `runSessionDaemonStartup<Runtime>(steps): Promise<Runtime>`, and `reportArchiveOrphanReclaimResult(result, logger): void` as specified in section 3.7.

- [ ] **Step 1: Write startup and gateway tests.** Add these exact names to their respective files and implement every assertion in sections 9.8–9.9. Preserve every gateway test and the five existing startup migration tests. Add an empty injected reclaim only when needed to isolate an existing startup fixture.

`piSessionManagerGateway.test.ts`

```text
omits the exact headerless metadata stub on repeated listings without modifying it
lists a historically recovered session after restore and after a second listing
preserves unrelated invalid files while listing healthy sessions
```

`sessionDaemonStartup.test.ts`

```text
runs archive orphan reclaim after migration and before runtime creation
waits for orphan reclaim before creating any runtime
uses the configured archive store for the default startup reclaim
warns and continues startup after archive orphan reclaim rejects
reports individual reclaim failures and continues startup
removes the historical orphan before a backfill-shaped directory scan
preserves unrelated invalid files and their backfill failure handling
keeps a failed migration ahead of orphan reclaim and runtime creation
```

- [ ] **Step 2: Run the red checks.** Run `npm test -- --run src/server/sessions/piSessionManagerGateway.test.ts` and `npm test -- --run src/server/sessiond/sessionDaemonStartup.test.ts` and record the missing startup behavior.
- [ ] **Step 3: Wire reclaim at the startup boundary.** Await migration and existing reporting, stop on an eligible migration failure, then await the injected reclaim or `() => new SessionArchiveStore().reclaimOrphans()` before creating the runtime, registering routes and listening. Report each quarantine/preservation/failure with the section 7.3 details. A whole-call rejection logs the exact warning with `err` and `archiveIndexPath`, then continues. Absent and legacy outcomes remain silent. Perform the backfill-shaped scan over real directory bytes and verify the restored file through the real gateway.

```ts
const reclaimArchiveOrphans = steps.reclaimArchiveOrphans
  ?? (() => new SessionArchiveStore().reclaimOrphans());
try {
  reportArchiveOrphanReclaimResult(await reclaimArchiveOrphans(), steps.logger);
} catch (err: unknown) {
  steps.logger.warn({ err, archiveIndexPath: defaultSessionArchiveFilePath() },
    "could not reclaim archived session metadata orphans; continuing session daemon startup");
}
```

Place this block after the existing migration result and fatal-failure check and before `steps.createRuntime()`.
- [ ] **Step 4: Verify and commit.** Run the two focused commands above, `npm run typecheck`, `npm run lint`, `npm run knip`, and `npm run test:serial`. Commit the three task files with message `fix(sessiond): reclaim archived metadata orphans before startup`.

## Task 9: Add the patch Changeset and complete acceptance

**Implementer tier:** Fast

**Files:**

- Create: `.changeset/fix-session-archive-restore-race.md`

**Interfaces:**

- Consumes: the completed Task 1–8 implementation, all named acceptance tests, and package name `@hyperdreamer/pi-webui`.
- Produces: the exact patch fragment in specification section 10. This task introduces no new named tests.

- [ ] **Step 1: Create the exact Changeset with one final LF.**

```md
---
"@hyperdreamer/pi-webui": patch
---

Fix restoring sessions archived before their first assistant response when a delayed title or metadata update finishes afterward. Move leftover headerless metadata files into quarantine so they stop blocking restore or appearing as invalid sessions during startup backfill.
```

- [ ] **Step 2: Run the complete acceptance commands separately and record exits, counts, skips, installed SDK version, and lockfile SDK version.**

```bash
npm test -- --run src/server/sessions/sessionArchiveFiles.test.ts
npm test -- --run src/server/sessions/sessionArchiveOrphan.test.ts
npm test -- --run src/server/sessions/sessionArchiveStore.test.ts
npm test -- --run src/server/sessions/sessionManagerWriteGuard.test.ts
npm test -- --run src/server/sessions/piSessionService.archiveRestoreRace.test.ts
npm test -- --run src/server/sessions/sessionCommandService.test.ts
npm test -- --run src/server/sessions/piSessionManagerGateway.test.ts
npm test -- --run src/server/sessiond/sessionDaemonStartup.test.ts
npm test -- --run src/server/sessions/piSessionService.sessionsChanged.test.ts
npm test -- --run src/server/sessions/piSessionService.promptQueue.test.ts src/server/sessions/piSessionService.lifecycle.test.ts src/server/sessions/piSessionService.archiveCleanup.test.ts src/server/sessions/piSessionService.modelPolicy.test.ts src/server/sessions/piSessionService.tree.test.ts src/server/sessions/piSessionService.forkCommit.test.ts src/server/sessions/sessionCleanup.test.ts
npm run typecheck
npm run lint
npm run knip
npm run test:serial
git diff --check
```

- [ ] **Step 3: Commit the Changeset.** Commit only `.changeset/fix-session-archive-restore-race.md` with message `fix(sessions): document archive restore race recovery`.
- [ ] **Step 4: Complete independent acceptance.** Require the controller's independent frontier implementation audit to report zero defects. In disposable reviewer storage, verify the five section 11 mechanism-negative controls for metadata retirement, SDK wrapper, full-ID markers, exclusive link publication, and orphan-predicate reasons. Confirm all four requirement groups have direct passing observations, every exact new test name ran, the final tree remains within section 2's inventory, and the retained regressions are unchanged. Include the manual session-daemon restart requirement in the implementation handoff without performing a host transition.
