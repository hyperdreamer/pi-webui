# Session archive/restore race for sessions archived before the first assistant response

Date: 2026-11-21
Status: Revision 2 — resolves design review DR-1 … DR-9

## Revision history

| Revision | Change |
| --- | --- |
| 1 | Initial approved design. |
| 2 | Replaces the active-registry identity check with an explicit retirement lifecycle, serializes archive against in-flight metadata mutations, replaces orphan deletion with quarantine, adds no-overwrite restoration, preserves caller persistence-error contracts, and extends the test matrix. Each change answers a numbered review finding. |

## Background

A session can be archived before it produces its first assistant response. Archiving
closes the live runtime and moves the session JSONL file from the active session
directory into the archive directory. Title generation and several metadata operations
are asynchronous. When one of them resolves after the archive has removed the live
runtime and its file, the Pi SDK appends an entry to the removed path. The SDK creates
that path again as a headerless, single-line JSONL file containing one `session_info`
record.

The recreated file breaks two things:

1. `restoreSessionFile()` refuses to move the archived file back whenever anything exists
   at `originalPath`, so the affected session cannot be restored without deleting a file
   by hand.
2. The `pi-hermes-memory` extension's startup backfill scans the session directory and
   reports a generic per-file parse error for every file whose first record is not a
   `session` header.

### Verified failure mechanism

Observed in this tree at `56d7e7a`:

- `PiSessionService.archive()` calls `closeActive()`, then `archiveStoreArchive()`,
  which copies the file to the archive directory, writes the archive record, and
  unlinks the active file.
- `maybeGenerateSessionName()` starts title generation as a detached promise. Archiving
  does not cancel it.
- `applyGeneratedSessionName()` returns early when `isCurrentActiveSession(session)` is
  false. That guard, its comment, and the regression test "does not apply a late
  generated title to an archived session" stay.
- The SDK's `appendSessionInfo()` writes
  `{"type":"session_info","id":…,"parentId":<leafId>,"timestamp":…,"name":…}` and the
  append path recreates a removed parent directory.
- `restoreSessionFile()` rejects any existing `originalPath` with
  `Cannot restore archived session because a session already exists at <path>`.
- `session_info` carries **no session id**. Entry ids are only collision-checked inside
  one manager, so a file's bytes alone cannot prove which session produced it.
- `appendSessionInfo()` uses `this.leafId`, which `branch()` and `resetLeaf()` can move
  without touching the last on-disk record, so a genuine stub's `parentId` is not
  necessarily the last record of the archived file.
- `closeActive()` awaits pending session opens **before** it deletes the `active` entry,
  and `getActive()` opens an archived session file and registers that runtime in
  `active`. Registry membership therefore neither changes early enough to be the archive
  boundary nor proves a session is writable.
- The SDK appends on paths that pi-webui does not call directly:
  `AgentSession.setModel()` appends `model_change` after an `await`
  (`agent-session.js` 2026-2033), and `sendCustomMessage()` can append through
  `_appendCustomMessage()` later (`agent-session.js` 1898, 1917).
- `create()` runs `initializeCompleteSessionModelPolicy()` — which appends the model
  policy and creation-source entries — **before** `bindRuntime(active)` registers the
  session, so an "is it in `active`" write guard would suppress legitimate
  initialization.
- `readSessionListEntry()` returns `undefined` when the first parsed record is not a
  `session` header, and Pi's own `SessionManager.list()` is best-effort. The
  `(N file errors)` startup line comes from the external `pi-hermes-memory` backfill,
  which parses the directory itself.

## Goals

1. A session archived before its first assistant response stays restorable even when any
   asynchronous title or metadata operation completes after the archive.
2. Sessions already damaged by the released bug can be restored without hand-editing the
   filesystem, and their orphan stub stops producing the generic startup/backfill error.
3. No existing file is ever overwritten, and no file's bytes are ever destroyed.

## Non-goals

- Changing the archive record format, archive layout, or migration behaviour.
- Repairing headerless transcripts that contain real messages.
- Cancelling the SDK's in-flight title request; the SDK exposes no cancellation.
- Changing Pi's best-effort session listing.

## Architecture

### 1. Explicit retirement lifecycle (DR-5, DR-6, DR-7)

Registry membership is replaced as the write gate by an explicit, permanent retirement
mark on the runtime object:

```ts
/** Sessions whose lifecycle ended; a late continuation must never write. */
private readonly retiredSessions = new WeakSet<PiAgentSession>();

private retireSession(session: PiAgentSession): void {
  this.retiredSessions.add(session);
}

private sessionMetadataWritable(session: PiAgentSession): boolean {
  return !this.retiredSessions.has(session);
}
```

Retirement is recorded:

- **at the top of `closeActive()`, before its first `await`**, for the session currently
  registered under that id (correcting revision 1, which wrongly claimed the deletion was
  already synchronous);
- **again after the pending-open `await`**, for every session then registered under that
  id, so a pending open cannot resurrect an un-retired object;
- in `dispose()`, `stop()`, `reloadSessionRuntime()`, `restore()` and the delete paths,
  which all end a runtime's writable life.

A `WeakSet` keyed by the runtime's session object is used deliberately: a re-opened
archived session is a *different* object and is therefore not marked, while every
continuation that captured the closed object is refused permanently, even after the id is
restored later. No per-id generation is needed because the object identity is the
generation.

`assertWritable()` keeps refusing archived sessions at the service boundary, so a
re-opened archived runtime is never passed to a metadata writer by this service.

Initialization is authorized because a freshly created session is never retired: `create()`
calls `initializeCompleteSessionModelPolicy()` before `bindRuntime(active)`, and that path
is neither retired nor archived.

### 2. One guarded metadata write boundary (DR-4, DR-8)

Every pi-webui-owned metadata write goes through one helper with a discriminated result:

```ts
type MetadataWriteResult =
  | { status: "written" }
  | { status: "suppressed"; reason: "retired" };

private writeSessionMetadata(
  session: PiAgentSession,
  description: string,
  write: () => void
): MetadataWriteResult
```

- `suppressed` is returned only when `sessionMetadataWritable(session)` is false. It is
  logged once at info level with the session id and description and is not an error: the
  archive already owns the outcome.
- A thrown SDK write failure is **rethrown unchanged**, never converted to `suppressed`
  or to success, so existing rollback and error reporting keep working
  (`initializeCompleteSessionModelPolicy` rollback, `applySessionModelPolicy` restore,
  `SessionCommandService.nameSession` failure reporting).

Callers that already have a caller-facing failure contract wrap the helper's
`suppressed` result into that contract rather than inventing a new one.

### 3. Archive is serialized against in-flight metadata mutation (DR-4)

`setModel()` and `sendCustomMessage()` append *inside* the SDK after an `await`, so no
write-site guard can interrupt them. The race is closed at the other end instead: archive
must not begin while a metadata mutation that can append is in flight.

`archive()`, `archiveMany()`, `archiveTree()`, `cleanup()` and `forceCleanup()` extend
their existing `hasActiveWork()` precondition with the two existing predicates
`isSessionEntryMutationActive(session)` and `isModelPolicyMutationActive(session)`, and
reject with the existing message `Stop current session activity before archiving`.

Ordering then becomes:

1. the archive precondition observes no in-flight appending mutation;
2. `closeActive()` retires the session object before its first `await`;
3. any continuation that still resumes later is refused by the retirement mark;
4. only then is the file copied, recorded, and unlinked.

Existing archive ordering and the session-order queue are unchanged.

### 4. Conservative quarantine, never deletion (DR-1, DR-2, DR-3)

`sessionArchiveOrphan.ts` inspects a candidate at the archived record's `originalPath`.

**Shape predicate** (all required):

1. `lstat()` reports a regular file. A symlink — including a symlink to a regular file —
   directory, FIFO, socket, or device is rejected by the `lstat` verdict itself, never
   followed.
2. The file is opened read-only with `O_NOFOLLOW | O_NONBLOCK`, the opened descriptor is
   `fstat()`ed and must be a regular file, and the descriptor's device/inode must equal
   the `lstat` result. A mismatch aborts the inspection: the path changed underneath us.
3. The bytes are UTF-8 with no `\r`, no BOM, exactly one line terminator at end of file,
   and exactly one JSON object before it. A second line, trailing bytes, a blank line, or
   unparseable content is rejected.
4. The object's `type` is exactly `"session_info"` and its keys are a subset of
   `type`, `id`, `parentId`, `timestamp`, `name`. Unknown keys are rejected, so a future
   SDK shape fails safe.
5. `id` is a non-empty string, `timestamp` parses as an ISO-8601 instant, `name` trims to
   non-empty, and `parentId` is `null` or a non-empty string.
6. The archived file exists, its first record is a `session` header whose `id` equals the
   archive record's `sessionId`, and the stub's `parentId` is `null` or equals the `id` of
   **any** record in the archived file. Requiring any record rather than the last one is
   what makes a genuine stub after `branch()` or `resetLeaf()` recoverable.
7. The candidate's absolute path equals the archive record's recorded `originalPath`, and
   the archive record has a non-empty `archivePath`.

**No deletion.** Because `session_info` cannot prove provenance absolutely, a matching
candidate is **quarantined**, not unlinked:

- it is moved to `<archiveDir>/orphans/<basename>` with no-overwrite semantics;
- if that name is taken, the destination becomes
  `<archiveDir>/orphans/<basename>.<sha256-of-bytes-prefix>`; the suffix is deterministic,
  so repeated runs converge instead of piling up files;
- a destination that already exists with different bytes is never overwritten — a
  further `.1`, `.2` suffix is appended deterministically;
- the quarantined bytes are reported in the operation result and logged.

Quarantine satisfies both requirements: the active path no longer holds a headerless file
so restore can proceed and the backfill stops erroring, and a file that might belong to
another session is preserved byte-for-byte rather than destroyed.

`SessionArchiveStore` gains:

```ts
async restore(sessionId: string): Promise<void>
async reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>
```

`restore()`:

1. If `originalPath` is absent, move as today.
2. If present and the predicate matches, quarantine it, then move the archived file.
3. If present and the predicate does not match, throw the existing
   `Cannot restore archived session because a session already exists at <path>` and change
   nothing.

**No-overwrite move (DR-3).** The destination move becomes:

- `link(archivePath, originalPath)` — fails with `EEXIST` instead of replacing — then
  `unlink(archivePath)`;
- on `EXDEV`, `copyFile(archivePath, originalPath, COPYFILE_EXCL)` then `unlink`;
- on any failure after the candidate was quarantined, move the quarantined stub back to
  `originalPath` (best effort, no-overwrite) and keep the archive record, so a failed
  restore leaves the system as it was rather than losing the active path.

`reclaimOrphans()` applies the same predicate across archive records. It never creates,
overwrites, or repairs anything, and returns the quarantined paths plus preserved
candidates with reasons.

### 5. Startup reclaim (DR-9)

`runSessionDaemonStartup()` gains one optional step, `reclaimArchiveOrphans`, executed
after the existing archive migration and before `createRuntime()`.

This is the narrowest correct integration point: the reported `(N file errors)` line is
produced by the external backfill, which parses the session directory itself, and Pi's
`SessionManager.list()` plus pi-webui's `readSessionListEntry()` already skip headerless
files silently — so no read-path filter inside pi-webui can suppress that message. Only
removing the stub from the sessions directory before the extension scans can.

Documented limit: this orders reclaim before every runtime this daemon creates. An
independently started Pi process that runs the same extension before sessiond starts is
not ordered by it; the restore path still recovers the session in that case.

A reclaim failure is logged as a warning naming the path and does not stop startup:
refusing to start because one stub could not be quarantined would be worse. Unrelated
malformed files are never touched.

## Data flow

Future race:

```
prompt → maybeGenerateSessionName (detached)
       → archive: precondition sees no in-flight appending mutation
       → closeActive: retire object (before any await) → teardown → active.delete
       → archiveStore: copy → record → unlink
       → title resolves → applyGeneratedSessionName → writeSessionMetadata
       → suppressed (retired) → no write → no file recreated
```

Historical stub:

```
archived record (originalPath, archivePath) + headerless one-line session_info
  → restore → inspectArchiveOrphan
      → match   → quarantine stub → link/unlink move → drop archive record
      → no match→ existing conflict error, everything preserved
```

Startup:

```
sessiond start → migrate legacy archive → reclaimArchiveOrphans (quarantine only)
              → createRuntime → backfill sees no headerless stub
```

## Error handling

- Suppressed late write: `{status:"suppressed"}`, logged once, no error surfaced.
- Genuine persistence failure: rethrown unchanged, preserving rollback and reporting.
- Restore conflict: existing message byte-for-byte.
- Quarantine failure or ambiguity: preserve, report the reason, keep the conflict.
- Restore failure after quarantine: put the stub back, keep the record, report the move
  error.
- Reclaim failure: warn and continue startup.

## Test strategy

Deterministic: deferred promises for continuations, real temporary directories for
filesystem behaviour, no sleeps.

`sessionArchiveOrphan.test.ts` (new)

- accepts the exact SDK shape and each accepted `parentId` case: last record, an earlier
  branch record, and `null` for an empty branch;
- rejects: two lines, empty file, non-JSON, unknown key, non-ISO timestamp, empty name,
  non-`session_info` type, archived header id mismatch, headerless archived file,
  `parentId` absent from the archived file, symlink, directory, FIFO, and a path that is
  replaced between `lstat` and `open`;
- quarantine is no-overwrite and deterministic across repeated runs.

`sessionArchiveStore.test.ts`

- restores when the original path is absent;
- quarantines the exact stub, restores the archived file, drops the record, and leaves no
  headerless file in the sessions directory;
- refuses and preserves: a valid header for a different session, a valid header for the
  archived session, unrelated valid JSONL, malformed JSON, empty file, two-line file,
  unknown-key stub, non-matching `parentId`, symlink, directory, broken symlink;
- a destination created after quarantine makes the move fail with `EEXIST`, the stub is
  restored to `originalPath`, the archive record survives, and no file is overwritten;
- `reclaimOrphans()` quarantines only matching candidates and reports the rest.

`piSessionService.*.test.ts`

- future race end-to-end: valid session file, deferred title, archive while pending,
  complete the title, then assert the original path is absent, no headerless file exists,
  the archive record remains, restore succeeds, the restored file starts with a `session`
  header, and the gateway lists it;
- same shape for a deferred related-session rename, a deferred model-policy append, a
  deferred SDK `setModel` append, and a deferred `sendCustomMessage` delivery;
- archive is refused while an entry or model-policy mutation is active;
- retirement precedes the pending-open await: an open that completes during
  `closeActive()` is retired and cannot write afterwards;
- a re-opened archived runtime is never passed to a metadata writer;
- initialization still appends policy and creation-source entries before `bindRuntime()`;
- a genuine persistence failure still throws through `writeSessionMetadata` and still
  triggers the existing rollback;
- the existing late-generated-title regression test stays unchanged.

`piSessionManagerGateway.test.ts`

- the exact stub is absent from the listing and is still absent after a second listing;
- an unrelated invalid file is skipped as today and still exists afterwards.

`sessionDaemonStartup.test.ts`

- reclaim runs before `createRuntime`;
- a reclaim failure warns and startup continues;
- a backfill-shaped scan of the session directory reports zero parse failures for the
  orphan case and still reports the unrelated invalid file, proving the reported symptom
  is gone while unrelated handling is unchanged.

`package.json` verification: `npm test -- --run <file>`, `npm run typecheck`,
`npm run lint`, `npm run knip`, `npm run test:serial`.

## Decisions and rejected alternatives

- **Rejected: registry membership as the write gate** (revision 1). `closeActive()`
  awaits pending opens first, and archived sessions are re-opened into `active`, so
  membership is neither early enough nor a writability proof.
- **Rejected: a lifecycle token keyed by session id.** Object identity already
  distinguishes the closed runtime from a later re-open; a per-id generation would add a
  second source of truth and a restore-time collision.
- **Rejected: deleting the stub.** The bytes cannot prove provenance absolutely, and
  deletion destroys a file that may belong to another session. Quarantine unblocks
  restore and backfill while preserving bytes.
- **Rejected: guarding SDK-internal appends.** They are not reachable from this codebase.
  Archive is serialized against the mutations that reach them instead.
- **Rejected: filtering the stub in the session list.** The reported error comes from an
  external backfill that scans the directory directly.
- **Rejected: a nullable `leafId` recorded in the archive.** That would change the archive
  format to fix a predicate that the "any record" rule already handles.

## Risks

- The predicate depends on the SDK's `session_info` shape; added fields make it stricter
  (preserve), which fails safe.
- Quarantine leaves bytes under `<dataDir>/archived-sessions/orphans/`; they are reported
  and never auto-deleted.
- Retirement is object-scoped. A future code path that copies a session object or writes
  through a fresh manager for an archived file would bypass it; `assertWritable()` remains
  the service-level backstop and is exercised by tests.
