# Session archive/restore race for sessions archived before the first assistant response

Date: 2026-11-21
Status: Revision 4 — resolves design review DR-1 … DR-9, DR2-1 … DR2-5, DR3-1 … DR3-5

## Revision history

| Revision | Change |
| --- | --- |
| 1 | Initial approved design. |
| 2 | Replaces the active-registry identity check with an explicit retirement lifecycle, serializes archive against in-flight metadata mutations, replaces orphan deletion with quarantine, adds no-overwrite restoration, preserves caller persistence-error contracts, and extends the test matrix. Each change answers a numbered review finding. |
| 3 | Adds an in-flight archive marker that blocks new writers and re-opens during archive (DR2-1, DR2-2), binds quarantine to the inspected descriptor's identity with a defined cross-device protocol (DR2-3), makes restore retry-safe when the archive source cannot be unlinked after publication (DR2-4), and adds the Changeset deliverable (DR2-5). |
| 4 | Mutation admission also consults the permanent retirement mark so a continuation that captured its runtime before the archive cannot resume afterwards (DR-4, DR2-1, DR3-1); quarantine becomes a single atomic rename with post-move inode verification and refuses cross-device removal (DR-3, DR2-3, DR3-2); restore never infers history from byte equality and orders exclusive create → record removal → source removal (DR3-3, DR3-4); marker-release tests added for all five archive entry points (DR3-5). |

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

### 1. Explicit retirement lifecycle (DR-5, DR-6, DR-7, DR2-1, DR2-2)

Registry membership is replaced as the write gate by two complementary lifecycle facts:

- an **object-scoped retirement mark**, which stops every continuation that already holds
  a closed runtime object;
- a **session-id-scoped archive marker**, which stops a *new* runtime from being opened
  for a session id while its archive is in flight.

```ts
/** Sessions whose lifecycle ended; a late continuation must never write. */
private readonly retiredSessions = new WeakSet<PiAgentSession>();
/** Session ids whose archive/restore has begun and not yet committed or aborted. */
private readonly archivingSessionIds = new Map<string, number>();

private retireSession(session: PiAgentSession): void {
  this.retiredSessions.add(session);
}

private beginArchive(sessionId: string): void {
  this.archivingSessionIds.set(sessionId, (this.archivingSessionIds.get(sessionId) ?? 0) + 1);
}

private endArchive(sessionId: string): void {
  const remaining = (this.archivingSessionIds.get(sessionId) ?? 1) - 1;
  if (remaining <= 0) this.archivingSessionIds.delete(sessionId);
  else this.archivingSessionIds.set(sessionId, remaining);
}

private sessionMetadataWritable(session: PiAgentSession): boolean {
  return !this.retiredSessions.has(session) &&
    !this.archivingSessionIds.has(session.sessionId);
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

`beginArchive()`/`endArchive()` bracket the whole archive mutation, from immediately after
its precondition check until either the archive store has committed the record (so
`assertWritable()` starts refusing) or the operation has failed and left the session
writable. `restore()` brackets the same way so a concurrent open cannot interleave with
the move.

Three existing entry points consult the marker:

- `getActive()` and `create()` refuse to open a session whose id is marked archiving,
  throwing the existing `Session not found` wording is **not** used; they throw
  `Stop current session activity before archiving` so the caller sees the real cause.
- `assertWritable()` refuses an archiving id as well as an archived record.
- `beginSessionEntryMutation()` and the model-policy mutation entry refuse to start while
  the id is marked archiving **or while the session object itself is retired**. The
  retirement clause is what closes DR3-1: a mutation that captured its runtime before the
  archive began, suspended in validation, and resumes after `endArchive()` still holds a
  retired object and is refused. This closes DR2-1: the archive precondition was only a
  snapshot, so a writer could start after the check; now the marker and the retirement mark
  prevent new writers from starting at all.

A `WeakSet` keyed by the runtime's session object plus a per-id counter is used
deliberately. The `WeakSet` permanently refuses every continuation that captured a closed
object, even after the same id is restored later. The id counter covers the interval in
which no object is registered at all (between `closeActive()` and the archive-record
commit), which object identity cannot express. Neither substitutes for the other.

Initialization is authorized because a freshly created session is neither retired nor
archiving: `create()` calls `initializeCompleteSessionModelPolicy()` before
`bindRuntime(active)`, and that path is unaffected by the marker.

### 2. One guarded metadata write boundary (DR-4, DR-8)

Every pi-webui-owned metadata write goes through one helper with a discriminated result:

```ts
type MetadataWriteResult =
  | { status: "written" }
  | { status: "suppressed"; reason: "retired" | "archiving" };

private writeSessionMetadata(
  session: PiAgentSession,
  description: string,
  write: () => void
): MetadataWriteResult
```

- `suppressed` is returned only when `sessionMetadataWritable(session)` is false. It is
  logged once at info level with the session id, reason, and description, and is not an
  error: the archive already owns the outcome.
- A thrown SDK write failure is **rethrown unchanged**, never converted to `suppressed`
  or to success, so existing rollback and error reporting keep working
  (`initializeCompleteSessionModelPolicy` rollback, `applySessionModelPolicy` restore,
  `SessionCommandService.nameSession` failure reporting).

Callers that already have a caller-facing failure contract wrap the helper's
`suppressed` result into that contract rather than inventing a new one.

### 3. Archive is serialized against in-flight metadata mutation (DR-4, DR2-1)

`setModel()` and `sendCustomMessage()` append *inside* the SDK after an `await`, so no
write-site guard can interrupt them. The race is closed at both ends instead.

**Writer admission.** `archive()`, `archiveMany()`, `archiveTree()`, `cleanup()` and
`forceCleanup()` mark the affected ids with `beginArchive()` before they close anything,
and clear the mark in a `finally`. From that moment `beginSessionEntryMutation()` and the
model-policy mutation entry refuse to start, and `getActive()`/`create()` refuse to open
the id, so no *new* appending mutation can begin after archive admission (DR2-1).

**In-flight mutation.** The existing `hasActiveWork()` precondition is extended with
`isSessionEntryMutationActive(session)` and `isModelPolicyMutationActive(session)`, and
archive rejects with the existing message
`Stop current session activity before archiving`. A mutation that already holds a counter
finishes first; its SDK append lands while the file still exists.

Ordering then becomes:

1. the archive precondition observes no in-flight appending mutation;
2. `beginArchive()` marks the id, so no new writer or open can start;
3. `closeActive()` retires the session object before its first `await`;
4. any continuation that still resumes later is refused by the retirement mark or the id
   marker;
5. only then is the file copied, recorded, and unlinked;
6. `endArchive()` runs in the `finally` after the record is committed, at which point
   `assertWritable()` refuses the archived session.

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

**Descriptor-bound quarantine (DR2-3, DR3-2).** Quarantine uses exactly one destructive
primitive — an atomic `rename` — and verifies afterwards that it moved the inspected
inode. There is no check-then-unlink window anywhere.

1. open the candidate `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, `fstat()` it, and require a
   regular file whose device/inode match the earlier `lstat()`;
2. read the whole file from that descriptor and run the shape predicate on those bytes;
3. same filesystem: `rename(candidatePath, destination)`, where `destination` is a name in
   a per-attempt subdirectory (`orphans/<sha256-of-bytes>/<basename>`), so the destination
   cannot pre-exist and `rename` cannot overwrite anything by construction;
4. immediately `lstat(destination)` and require it to name the inspected device/inode. If
   it does not — a replacement won the race — `rename(destination, candidatePath)` puts it
   back (best effort, reported if it also fails) and the operation aborts with the path
   preserved;
5. different filesystem (`EXDEV`): quarantine is **refused**. The bytes are preserved and
   the caller gets the ordinary restore conflict plus a diagnostic naming the device
   split. Removing a path on another filesystem cannot be made atomic, so the design
   declines to guess; the deterministic retry (move the data dir, or restore by hand) is
   left to the operator.

A hardlink is deliberately not used: it would let an SDK append mutate the quarantined
bytes in place. `rename` moves the inspected inode's only directory entry, and the
verification step is what proves which inode moved.

Any failure leaves the candidate in place and reports the reason, so quarantine can never
remove a file other than the one whose bytes were inspected.

`SessionArchiveStore` gains:

```ts
async restore(sessionId: string): Promise<void>
async reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>
```

`restore()` is a short, ordered protocol whose every failure mode leaves recoverable
state (DR2-4, DR3-3, DR3-4):

1. **Conflict first.** If `originalPath` exists, it is never treated as a previous
   restore. A byte-identical copy is still an existing session file for requirement 7, so
   the only way past this step is the orphan predicate: quarantine the candidate, then
   continue. Everything else throws the existing
   `Cannot restore archived session because a session already exists at <path>` and
   changes nothing.
2. **Create the destination exclusively** from bytes read from the opened archive file:
   `open(originalPath, "wx")` in the same directory, writing those exact bytes, so a
   destination that appears concurrently causes `EEXIST` instead of being replaced. The
   written length and SHA-256 are verified against the archive bytes before proceeding.
   On any failure the partial destination is removed and the archive record is untouched.
3. **Drop the archive record.**
4. **Remove the archive source.** If this fails, the record is already gone and the
   destination is valid, so the restore has succeeded; the leftover archive file is
   unreferenced and is reported, never re-linked or deleted on a later call.

Ordering rule: the archive source is removed only after the record is gone, and the record
is removed only after the destination is durable. A retry therefore never decides, from
byte equality, that some other file was "its" earlier attempt — the ambiguous state that
DR3-3 identified does not exist. A retry that finds no record reports the session as not
archived, and a retry that finds the record with a valid destination reports the conflict
from step 1 without destroying either copy.

**No-overwrite publication (DR-3).** Step 2's exclusive create is the no-overwrite
primitive: `O_CREAT | O_EXCL` fails with `EEXIST` rather than replacing, on every
filesystem, with no separate check.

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
       → beginArchive(id): no new writer or open can start for this id
       → closeActive: retire object (before any await) → teardown → active.delete
       → archiveStore: copy → record → unlink
       → endArchive(id): assertWritable now refuses the archived record
       → title resolves → applyGeneratedSessionName → writeSessionMetadata
       → suppressed (retired/archiving) → no write → no file recreated
```

Historical stub:

```
archived record (originalPath, archivePath) + headerless one-line session_info
  → restore
      → interrupted (destination already equals archive bytes) → retry source unlink
      → destination absent            → link/copy + unlink source
      → predicate match               → quarantine stub → link/copy + unlink source
      → no match                      → existing conflict error, everything preserved
      → published but source unlink failed → keep record, retry later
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
- Quarantine failure, identity mismatch, or ambiguity: preserve the path, report the
  reason, keep the conflict.
- Publication succeeded but the archive source could not be removed: the record is already
  gone, so this is reported as a successful restore with a leftover-file warning; the file
  is never re-linked or deleted on a later call.
- Archive-record persistence failed after the destination is durable: the destination and
  the record remain, nothing is deleted, and a retry reports the ordinary conflict.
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
- a path replaced **after** `fstat` and before quarantine is detected by the post-rename
  inode verification: the replacement is renamed back, nothing is deleted, and the error
  names the identity mismatch;
- quarantine is an atomic rename into a per-attempt directory, so no destination can be
  overwritten and no unlink follows an identity check;
- a cross-device archive directory refuses quarantine and reports the device split while
  preserving both files;
- quarantine is deterministic across repeated runs.

`sessionArchiveStore.test.ts`

- restores when the original path is absent;
- quarantines the exact stub, restores the archived file, drops the record, and leaves no
  headerless file in the sessions directory;
- refuses and preserves: a valid header for a different session, a valid header for the
  archived session, unrelated valid JSONL, malformed JSON, empty file, two-line file,
  unknown-key stub, non-matching `parentId`, symlink, directory, broken symlink;
- a destination created after quarantine makes the exclusive create fail with `EEXIST`,
  both files are preserved, and the archive record survives;
- a byte-identical but independently created valid session at `originalPath` produces the
  conflict error and preserves the archive record (requirement 7), because byte equality is
  never read as a previous restore;
- a failed archive-record write after the destination is durable leaves the destination and
  the record in place with no source loss, and a retry reports the ordinary conflict;
- a failed archive-source unlink after the record is dropped reports success with a
  leftover-file warning and never deletes or re-links on later calls;
- `reclaimOrphans()` quarantines only matching candidates and reports the rest.

`piSessionService.*.test.ts`

- future race end-to-end: valid session file, deferred title, archive while pending,
  complete the title, then assert the original path is absent, no headerless file exists,
  the archive record remains, restore succeeds, the restored file starts with a `session`
  header, and the gateway lists it;
- same shape for a deferred related-session rename, a deferred model-policy append, a
  deferred SDK `setModel` append, and a deferred `sendCustomMessage` delivery;
- archive is refused while an entry or model-policy mutation is active;
- a metadata writer that starts **after** archive admission is refused because the id is
  marked archiving, and an open attempted during archive is refused for the same reason;
- a mutation that captured its runtime **before** the archive began, then resumes after the
  marker has cleared, is refused because mutation admission also checks the permanent
  retirement mark (not only the id marker) and throws the existing
  `Stop current session activity` error;
- the archive marker is cleared after a post-admission failure in each of the five entry
  points, so the session can be opened and mutated afterwards;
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

## Changeset deliverable (DR2-5)

Add one `.changeset/<kebab-name>.md` fragment with a `patch` bump for
`@hyperdreamer/pi-webui`, written for users: it states that a session archived before its
first assistant response can be restored again and that the leftover headerless metadata
file is quarantined instead of blocking recovery or reporting an invalid session.
`CHANGELOG.md` is not edited; `changeset version` generates it at release time.

## Decisions and rejected alternatives

- **Rejected: registry membership as the write gate** (revision 1). `closeActive()`
  awaits pending opens first, and archived sessions are re-opened into `active`, so
  membership is neither early enough nor a writability proof.
- **Rejected: retirement alone** (revision 2). Object retirement cannot cover the interval
  between `closeActive()` detaching the object and the archive record being committed,
  during which a fresh open could register a new unretired object; the id-scoped archive
  marker covers exactly that interval. Revision 4 therefore uses *both*: the marker for
  admission during the operation, and retirement for continuations that outlive it.
- **Rejected: re-reading the candidate path during quarantine.** A second read can observe
  a different file; the inspected descriptor's bytes and inode identity are authoritative.
- **Rejected: hardlink-based quarantine.** A hardlink shares the inode, so an SDK append
  would mutate the quarantined bytes; an atomic `rename` plus post-move inode verification
  is the primitive that actually proves which file moved.
- **Rejected: byte-equality as evidence of an interrupted restore** (revision 3). An
  independently created valid session can be byte-identical while the archive record still
  exists; treating that as recovery would delete the archive, violating requirement 7.
  Revision 4 never infers history from content: the destination is created exclusively and
  the record is dropped before the source, so no ambiguous state exists.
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
- Retirement is object-scoped and the archive marker is id-scoped; a future code path that
  writes through a fresh manager for an archived file bypasses both. `assertWritable()`
  remains the service-level backstop and is exercised by tests.
- The archive marker is process-local. Another process writing the same session file
  concurrently is outside this design's control and is not made worse by it.
