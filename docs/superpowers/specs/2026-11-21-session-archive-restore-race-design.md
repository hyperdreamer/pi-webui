# Session archive/restore race for sessions archived before the first assistant response

Date: 2026-11-21
Status: Revision 10 — approved by design review; specification-stage refinements recorded

## Revision history

| Revision | Change |
| --- | --- |
| 1 | Initial approved design. |
| 2 | Replaced the active-registry identity check with an explicit retirement lifecycle, serialized archive against in-flight metadata mutations, replaced orphan deletion with quarantine, added no-overwrite restoration. |
| 3 | Added the in-flight archive marker, descriptor-bound quarantine, retry-safe restore. |
| 4 | Mutation admission also consults the permanent retirement mark; atomic-rename quarantine; restore never infers history from byte equality. |
| 5 | States the single-writer ownership assumption the protocol depends on, replaces every destructive pathname step with one publication primitive (exclusive temp → `link` → verify → remove own temp) so no step can overwrite or remove a file this process did not create, removes every rollback rename, drops reload from the retirement set, adds an explicit durability protocol, restores the supported legacy record shapes, and rewrites the data-flow and test sections so they agree with the protocol. |
| 6 | Corrects the internal inconsistencies round 5 found: publication is temp-plus-link everywhere (DR4-3, DR5-2), cross-device quarantine binds by bytes plus a re-checked source inode instead of inode equality (DR4-10, DR5-3), restore takes the archive marker (DR5-5), archive ends with a bounded post-archive sweep for the SDK's deferred drain (DR5-1), the index write gains a durability protocol (DR4-8, DR5-4), and the ownership invariant is restated to match the three legitimate cross-operation removals (DR5-6). |
| 7 | Moves the prevention guarantee to the SDK append boundary with `guardSessionManagerWrites`, so a deferred drain cannot append after teardown (DR6-2), and quarantines by copying the verified bytes before touching the source pathname on every filesystem, so a replacement is never moved (DR6-1, DR3-2). The sweep is demoted to historical recovery. |
| 8 | Names the real SDK append surface and guards the single `_appendEntry` choke point instead of a guessed method list (DR7-1), installs the decoration inside pi-webui's runtime factory so the SDK's internal fork/resume managers are covered too (DR7-2), and adds a contract test over the real SDK. |
| 10 | Refines OQ-3's observation model during specification: commit status is decided by comparing each affected record with the intended value (`intended` / `previous` / `mixed` / `unknown`), because presence alone reverses meaning between archive (which adds) and restore (which removes) and cannot see an in-place update. The intent — never claim a committed state without an observation — is unchanged. |
| 9 | Resolves the specification drafter's five open questions: the contract test discovers the append surface at runtime instead of hardcoding a version-specific list (OQ-1), the background no longer claims the SDK creates a directory (OQ-2), a post-rename index `fsync` failure reports the re-read record state instead of claiming the record is intact (OQ-3), the legacy shapes keep their behaviour and gain the three missing control tests (OQ-4), and the shared-manager in-memory replacement is stated as a scoped limitation rather than a universal guarantee (OQ-5). |

## Scope and deployment assumptions

The protocol relies on two properties. Both are stated here because a design that
silently depends on them is not testable against its own requirements.

1. **Single writer per session directory.** pi-webui (through the Pi SDK) is the only
   process that creates, appends to, renames, or deletes files in the configured Pi
   sessions directory and in the archive directory. Two independent Pi processes writing
   the same session file is a pre-existing, out-of-scope condition: it is already unsafe
   today and this design neither creates nor worsens it. Every safety requirement in this
   document is met against *this process's own* concurrency, which is what the reported
   bug involves.
2. **One runtime object per persisted session.** The append guard is bound to the manager
   instance pi-webui hands the SDK. The SDK's in-memory replacement branch reuses one manager
   across two runtime objects, so on that branch the guard follows the current owner and the
   permanent per-object retirement guarantee does not distinguish the earlier object (OQ-5).
   Persisted archive and restore always use a distinct manager per session, which is the
   reported failure mode; the in-memory branch is covered by a test that the guard follows the
   replacement owner rather than claiming a guarantee it cannot make.
3. **Same filesystem, or an explicit copy path.** The archive directory defaults to
   `$PI_WEBUI_DATA_DIR/archived-sessions`, which may be configured onto a different
   filesystem from the sessions directory. Both operations therefore have a same-device
   fast path and a copy path, and neither path can fall back to a destructive guess.

With those stated, no step deletes or replaces a path unless that file's bytes and identity
were verified in the same operation. Three operations legitimately act on a file created
by an earlier operation — archiving removes the session file it copied, restore removes
the archive source it published from, and quarantine moves the inspected candidate — and
each one is preceded by the same verification in the same call.

## Background

A session can be archived before it produces its first assistant response. Archiving
closes the live runtime and moves the session JSONL file from the active session
directory into the archive directory. Title generation and several metadata operations
are asynchronous. When one resolves after the archive has removed the live runtime and
its file, the Pi SDK appends an entry to the removed path, recreating it as a headerless,
single-line JSONL file containing one `session_info` record.

That file breaks two things:

1. restore refuses to move the archived file back whenever anything exists at
   `originalPath`, so the session cannot be restored without deleting a file by hand;
2. the `pi-hermes-memory` extension's startup backfill reports a generic per-file parse
   error for every file whose first record is not a `session` header.

### Verified failure mechanism

Observed in this tree at `56d7e7a`:

- `archive()` calls `closeActive()`, then `archiveStoreArchive()`, which copies the file,
  writes the record, and unlinks the active file.
- `maybeGenerateSessionName()` starts title generation as a detached promise; archiving
  does not cancel it. `applyGeneratedSessionName()` already returns early when
  `isCurrentActiveSession(session)` is false, and that guard, its comment, and the
  regression test stay.
- The SDK's `appendSessionInfo()` writes
  `{"type":"session_info","id":…,"parentId":<leafId>,"timestamp":…,"name":…}` and the
  append path recreates the removed **file** in the still-existing session directory; the
  directory itself is not recreated by an append.
- `restoreSessionFile()` rejects any existing `originalPath` with
  `Cannot restore archived session because a session already exists at <path>`.
- `session_info` carries **no session id**, so bytes alone never prove provenance.
- `appendSessionInfo()` uses `this.leafId`, which `branch()`/`resetLeaf()` can move
  without touching the last on-disk record.
- `closeActive()` awaits pending opens **before** deleting the `active` entry, and
  `getActive()` opens an archived file and registers that runtime in `active`. Registry
  membership is therefore neither an early-enough boundary nor a writability proof.
- `getActive()` also awaits archive lookup and session listing *before* registering a
  pending open, so an open that started before archive admission can still resume later.
- The SDK appends on paths this codebase does not call directly: `setModel()` appends
  `model_change` after an `await` (`agent-session.js` 2026–2033), and `sendCustomMessage()`
  can append through `_appendCustomMessage()` later (1898, 1917).
- `setModel()`, `cycleModel()` and the policy setters await model refresh / target
  validation *before* entering their mutation seam, so a continuation can hold a runtime
  across a completed archive.
- `create()` initializes the model policy and creation-source entries **before**
  `bindRuntime(active)`.
- `session.reload()` runs on the **same** session object; it is not a lifecycle end.
- Archive records legitimately exist without `archivePath`/`originalPath`, and with both
  equal, in which case the store removes the record without moving anything.
- The archive index is written with `writeFile` + `rename` and no `fsync`.
- `readSessionListEntry()` returns `undefined` when the first record is not a `session`
  header, and Pi's own `SessionManager.list()` is best-effort; the `(N file errors)` line
  comes from the external backfill, which parses the directory itself.

## Goals

1. A session archived before its first assistant response stays restorable even when any
   asynchronous title or metadata operation completes after the archive.
2. Sessions already damaged by the released bug can be restored without hand-editing the
   filesystem, and their orphan stub stops producing the generic startup/backfill error.
3. No existing file is overwritten, and no file's bytes are destroyed.

## Non-goals

- Changing the archive record format, archive layout, or migration behaviour.
- Repairing headerless transcripts that contain real messages.
- Cancelling the SDK's in-flight title request; the SDK exposes no cancellation.
- Making two independent Pi processes safe on one session directory (see Scope).
- Changing Pi's best-effort session listing.

## Architecture

### 1. Lifecycle: retirement and archive admission (DR-5, DR-6, DR-7, DR-4, DR2-1, DR3-1, DR4-5)

```ts
type MetadataWriteResult =
  | { status: "written" }
  | { status: "suppressed"; reason: "retired" | "archiving" };

/** Session objects whose writable life ended; never cleared. */
private readonly retiredSessions = new WeakSet<PiAgentSession>();
/** Session ids whose archive/restore is in flight, with a reference count. */
private readonly archivingSessionIds = new Map<string, number>();

private beginArchive(sessionId: string): void   // increment
private endArchive(sessionId: string): void     // decrement, delete at zero
private retireSession(session: PiAgentSession): void
private sessionWritable(session: PiAgentSession): boolean {
  return !this.retiredSessions.has(session) &&
    !this.archivingSessionIds.has(session.sessionId);
}
```

**Retirement points.** The session object is retired at the top of `closeActive()`,
before its first `await`, and again after the pending-open `await` for every session then
registered under that id; and in `dispose()`, `stop()`, `restore()` and the delete paths.

`reloadSessionRuntime()` is deliberately **not** a retirement point: it calls
`session.reload()` on the same object and the runtime stays live, so a permanent mark
there would suppress that session's later legitimate writes (DR4-5). A reload that
replaces the runtime retires the replaced object through `setRebindSession`, which is
where the object actually changes.

**Archive admission.** `archive()`, `archiveMany()`, `archiveTree()`, `cleanup()`,
`forceCleanup()` **and `restore()`** call `beginArchive(id)` for every affected id before
closing any runtime and clear it in a `finally`. Restore is included because it removes the
archive source: an open that created a runtime from `archivePath` while restore was running
would otherwise keep a file this operation deletes (DR5-5). While an id is marked:

- `beginSessionEntryMutation()` and the model-policy mutation seam refuse to start, and so
  does any continuation that resumes holding a **retired** object — the second clause is
  what closes DR3-1, where a `setModel()`-style call suspends before it would acquire its
  counter and resumes after `endArchive()`;
- `getActive()` and `create()` refuse to open or create that id, which closes DR2-2: the
  interval between `closeActive()` detaching the object and the archive record committing
  is no longer openable;
- `assertWritable()` refuses the id as well as the archived record.

**Open started before admission (DR4-4).** `getActive()` records its pending open under
an id key *before* awaiting, and `closeActive()` already awaits those promises. An open
whose `getActive()` began earlier but has not yet registered is covered by a second rule:
after `closeActive()` performs its pending-open await, it re-reads the registry for that id
and retires every session it finds; and `create()` refuses to bind a runtime whose id is
marked archiving. A believe-it-or-not path that still escapes both is closed by
`assertWritable()` on the mutation boundary, which refuses the archived record once the
commit lands. A test drives exactly this schedule (open admitted before archive, resolved
after) and asserts no unretired runtime writes.

**Post-archive sweep (DR5-1, DR-4).** The SDK can queue a delivery inside its own
`agent_settled` bookkeeping and execute it after pi-webui has released its mutation
counter and disposed the runtime; that drain calls the retired session manager and can
append through a pathname. No service-side counter can see it. `archive()` therefore ends
with one bounded sweep: after the store returns and the runtime is torn down, it inspects
`archiveInput.path` once with the orphan predicate and quarantines an exact match; a
non-matching recreated file is reported and preserved. This turns an unbounded SDK drain
into a bounded, tested window, and the startup reclaim covers anything produced after the
sweep.

**Failure classes (DR4-9).** Two distinct outcomes, specified per entry point:

- **Pre-commit failure** (nothing archived): the marker is cleared and the session is
  writable again; the test asserts a successful mutation afterwards.
- **Post-commit failure** (record written, active file removal failed): the session is
  archived and the record correctly keeps it read-only. `forceCleanup()` operates on
  already-archived records, so its failure class is post-commit by definition and its test
  asserts the session remains read-only rather than writable.

### 2. Guarded metadata writes, including the SDK's own append boundary (DR-8, DR6-2)

```ts
private writeSessionMetadata(
  session: PiAgentSession,
  description: string,
  write: () => void
): MetadataWriteResult
```

- Returns `suppressed` only when `sessionWritable(session)` is false, logging once with
  session id, reason, and description. That is not an error: the archive owns the outcome.
- **Rethrows** any thrown SDK write failure unchanged, so `initializeCompleteSessionModelPolicy`
  rollback, `applySessionModelPolicy` restore, and `SessionCommandService.nameSession`
  failure reporting keep working.

Every pi-webui-owned `setSessionName()` / `appendCustomEntry()` write routes its final call
through this helper. Initialization is unaffected because a fresh session is neither
retired nor archiving.

**The SDK append boundary is guarded too (DR6-2, DR7-1, DR7-2).** Service-side counters
cannot see the SDK's deferred drain: `sendCustomMessage()` can queue work, return, and later
append after the counter is released and the runtime is torn down. The guard therefore sits
on the object every SDK append goes through.

*What is guarded.* The installed `SessionManager` exposes these public entry-creating
methods: `appendMessage`, `appendThinkingLevelChange`, `appendModelChange`, `appendUsage`,
`appendCompaction`, `appendCustomEntry`, `appendSessionInfo`, `appendCustomMessageEntry`,
`appendContextEdit`, `appendLabelChange`, and `branchWithSummary`. Every one of them
delegates to the single private choke point `_appendEntry(entry)`, which calls `_persist()`
to write the file. Intercepting that one method therefore covers the whole public surface,
`branchWithSummary` included, without enumerating it.

*How it is guarded.* The manager instance is **decorated in place** — its `_appendEntry` is
replaced with a guarded function that consults the same two lifecycle facts as
`sessionWritable()` and either forwards to the original or logs and returns without writing.
The object is not proxied or replaced, so `instanceof SessionManager` and every SDK
identity assumption still hold.

*Where it is installed.* Inside pi-webui's own runtime factory, the function produced by
`createRuntimeWithOneShotSessionOptions`, immediately before it calls the injected
`createRuntime({...options})`. That factory is invoked for the initial runtime, for an
existing file opened by `getActive()`, for a reload reopen, for a subsession open, and for
every SDK-driven runtime replacement: the SDK's fork and resume paths construct a manager
internally and then call `this.createRuntime({cwd, agentDir, sessionManager, ...})`, which
is exactly this factory. Installing here therefore covers the fork manager that the
service's `create()` never sees (DR7-2), and it runs before the SDK session is built, so the
guard is in place before the first append.

*Initialization.* A fresh session is neither retired nor archiving, so the policy and
creation-source appends that `initializeCompleteSessionModelPolicy()` performs before
`bindRuntime()` forward normally.

*A contract test protects the choke point (OQ-1).* The test **discovers** the append surface
from the manager instance at runtime — every own method whose name begins with `append`, plus
`branchWithSummary` — and asserts that on a retired manager each discovered method leaves the
session file byte-identical while the same call on a live manager appends. Because it
discovers rather than hardcodes, it is not tied to one SDK patch release: the environment
currently has `@earendil-works/pi-coding-agent` 1.5.0 installed while `package-lock.json` pins
1.5.2, and the guarantee must hold on both. The test records the observed SDK version as
evidence, so the acceptance report states which version produced the result instead of
assuming it. The predicate check itself is a `d.ts`-level contract: if a future SDK adds an
append path that bypasses `_appendEntry`, the post-archive sweep and startup reclaim still
prevent user-visible damage, and the contract test is the signal to extend the guard.

The service-side `writeSessionMetadata()` helper and the mutation counters remain: they
refuse work earlier, keep the error contracts intact, and avoid pointless SDK calls. They
are an admission optimization, not the guarantee.

The post-archive sweep remains as recovery coverage for a stub produced before this build
was running (for example the historical orphan, or a file created by an older version), but
it is no longer the prevention mechanism.

### 3. Conservative orphan recovery (DR-1, DR-2, DR2-3, DR3-2, DR4-1, DR4-2, DR4-10)

`sessionArchiveOrphan.ts` inspects a candidate at the archived record's `originalPath`.

**Shape predicate** (all required):

1. `lstat()` reports a regular file. Symlinks — including to a regular file — directories,
   FIFOs, sockets and devices are rejected by the `lstat` verdict and never followed.
2. The file is opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`; `fstat()` must report a regular
   file whose device/inode equal the `lstat()` result.
3. The bytes read from that descriptor are UTF-8 with no `\r`, no BOM, exactly one line
   terminator at end of file, and exactly one JSON object before it.
4. `type` is exactly `"session_info"`; keys are a subset of
   `type`, `id`, `parentId`, `timestamp`, `name` (an added SDK field fails safe → preserve).
5. `id` is a non-empty string, `timestamp` parses as ISO-8601, `name` trims to non-empty,
   and `parentId` is `null` or a non-empty string.
6. The archived file exists, its first record is a `session` header whose `id` equals the
   archive record's `sessionId`, and the stub's `parentId` is `null` or equals the `id` of
   **any** record in the archived file (any record, not only the last, so stubs after
   `branch()`/`resetLeaf()` are still recoverable).
7. The candidate's absolute path equals the record's `originalPath`, and the record has a
   non-empty `archivePath`.

**No deletion, no move of an unverified pathname (DR6-1).** Because `session_info` cannot
prove provenance, a matching candidate is **quarantined**. The source pathname is never
moved before its identity is confirmed, and the same protocol is used on every filesystem:

1. Create the quarantine directory for this attempt with a single non-recursive `mkdir`
   using a name derived from the archive record id, the candidate's SHA-256, and a
   monotonically increasing attempt suffix; `EEXIST` advances the suffix. The directory is
   therefore unique to this attempt even for identical bytes (DR4-2).
2. Write the **bytes already read from the verified descriptor** into an exclusive temp
   inside that directory (`wx`), `fsync` it, `link` it to the final quarantine name (no
   replace), then remove the temp. The source pathname is untouched so far, so a
   replacement that appeared after inspection is still sitting at `candidatePath` and has
   not been moved anywhere.
3. Verify the quarantined destination's length and SHA-256 equal the inspected values.
4. Re-check `candidatePath` with `lstat()`: it must still report the inspected
   device/inode. Only then remove it. A replacement is therefore left exactly where it is,
   and the only path this operation ever unlinks is its own temp or a pathname whose
   inspected identity was re-confirmed immediately before the unlink.
5. On any mismatch, stop: the copied bytes stay in quarantine (preserved), the replacement
   stays at `candidatePath`, and restore fails with a distinct integrity diagnostic. There
   is no rollback rename, because renaming back is precisely the step that could overwrite
   an unrelated file (DR4-1).
6. `fsync` the quarantine directory.

Using one copy-based protocol on every filesystem means the same-device and cross-device
cases share one code path and one test, and no step depends on two filesystems agreeing
about an inode number (DR4-10, DR5-3).

`SessionArchiveStore` gains:

```ts
async restore(sessionId: string): Promise<void>
async reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>
```

### 4. Restore protocol (DR-3, DR2-4, DR3-3, DR3-4, DR4-3, DR4-6, DR4-7, DR4-8, DR4-11)

Restore publishes the destination with **one primitive**: exclusive temp → `link` →
verify → remove own temp. It never renames onto `originalPath` and never unlinks a path it
did not create.

1. **Legacy shapes preserved (DR4-11, OQ-4).** When the record has no `archivePath`, or no
   `originalPath`, or both are equal, restore removes the record exactly as today and
   performs no file operation. Their current behaviour is preserved, and because this
   checkout has no dedicated restore tests for those shapes, the three control tests named
   below are added rather than "kept".
2. **Conflict.** If `originalPath` exists it is never treated as an earlier attempt.
   Byte equality proves nothing about history, so a byte-identical copy is still "a session
   already exists". The only way past this step is the orphan predicate, which quarantines
   the candidate and returns to this step; the quarantine leaves the path absent.
   Everything else throws the existing
   `Cannot restore archived session because a session already exists at <path>`.
3. **Publish (DR4-3, DR5-2).** Read the archive file's bytes from an opened descriptor,
then follow the repository's existing exclusive-publication precedent
(`piSessionManagerGateway.commitInitialEntries`): write those bytes to a sibling file named
`<originalPath>.pi-webui-<uuid>.tmp` opened with `wx`, `fsync` it, `link` the temp to
`originalPath` (a hard link fails with `EEXIST` rather than replacing), then remove the
temp. `O_EXCL` on the temp and `link`'s no-replace semantics are the no-overwrite
primitives, and the only path this process ever unlinks is its own temp name. Verify the
written length and SHA-256 against the archive bytes *before* linking.
4. **Durability (DR4-8, DR5-4, OQ-3).** `fsync` the destination and the containing directory
before the record is touched. `write()` resolves only when both the index `rename` and the
following directory `fsync` succeeded; when the directory `fsync` fails after the `rename`, the
store re-reads the index, compares each affected record with the value the write intended, and
reports `intended` | `previous` | `mixed` | `unknown` with the error. Comparing content rather
than presence is what makes the same rule correct for an added record, an in-place update that
keeps its id, a removal, and a mixed batch. Callers classify commit status from that comparison,
never from where the exception was thrown, and no rollback write is attempted. The archive store's own index `write()` gains the same
protocol — write the temp, `fsync` it, `rename` it over the index, then `fsync` the
containing directory — so a committed record is durable before any active file is removed.
A crash can therefore only leave the record and the archive copy both present, which the
next archive attempt treats as an existing record and reuses, or neither present, which
leaves the active file untouched.
5. **Remove the archive record.**
6. **Remove the archive source.** If this fails, the record is already gone and the
   destination is durable, so the restore has succeeded; the leftover archive file is
   reported as an unreferenced file and is never re-linked or deleted by a later call.

**Failure handling, exhaustively.**

| Failure point | Resulting state | Reported outcome |
| --- | --- | --- |
| Quarantine inspection fails | nothing changed | existing conflict error, plus the reason |
| Quarantine move fails | candidate in place, quarantine dir retained | existing conflict error, plus the reason |
| Quarantine verification mismatch | candidate preserved in quarantine | distinct integrity diagnostic, restore stops |
| Exclusive create or link fails (`EEXIST`) | both files intact | existing conflict error |
| Write or verify on the temp fails | this process removes **its own** temp-named file only, then reports | restore error, archive intact |
| Temp fsync or link fails | same as above | restore error, archive intact |
| Record write fails before the index `rename` | durable valid destination, record intact | restore error naming both; retry reports the ordinary conflict, and the operator may delete either the destination or the record deliberately — the design never chooses for them |
| Record write fails **after** the index `rename` (directory `fsync`) | record state is uncertain, so it is re-read and reported | restore error carrying the observed record state; the store never claims an intact record, never rolls back, and never infers success |
| Source unlink fails | durable destination, record gone | success with an unreferenced-file warning |

The publication temp is created with `O_EXCL` under a name this process chose, so a failed
attempt removes only that name. `originalPath` is only ever created by `link`, which cannot
replace an existing file, so no path exists on which a partial destination is removed by a
pathname that could name someone else's file (DR4-3, DR5-2).

### 5. Startup reclaim (DR-9)

`runSessionDaemonStartup()` gains one optional step, `reclaimArchiveOrphans`, executed
after the archive migration and before `createRuntime()`.

This is the narrowest correct integration point: the `(N file errors)` line comes from the
external backfill that parses the sessions directory itself, and Pi's `SessionManager.list()`
plus pi-webui's `readSessionListEntry()` already skip headerless files silently, so no
read-path filter inside pi-webui can suppress it. Only removing the stub from the sessions
directory before the extension scans can.

Documented limit: this orders reclaim before every runtime this daemon creates. An
independently started Pi process that runs the extension first is not ordered by it; the
restore path still recovers the session. A reclaim failure warns with the path and does not
stop startup. Unrelated malformed files are never touched.

## Data flow

Future race:

```
prompt → maybeGenerateSessionName (detached)
       → archive: precondition sees no in-flight appending mutation
       → beginArchive(id): no new writer or open can start for this id
       → closeActive: retire object (before any await) → teardown → active.delete
       → archiveStore: copy → record → fsync index+dir → unlink active file
       → post-archive sweep: one orphan check at the old path, quarantine a match
       → endArchive(id): assertWritable now refuses the archived record
       → any later SDK drain → SDK append guard suppresses the write at the manager
```

Historical stub, restored:

```
archived record (originalPath, archivePath) + headerless one-line session_info
  → restore: beginArchive(id)
      → record has no paths, or both equal → remove record, no file operation
      → originalPath absent                  → publish
      → predicate match                      → quarantine stub (copy verified bytes into a
                                               fresh per-attempt dir, re-check source inode,
                                               then unlink the source)
                                             → originalPath absent → publish
      → anything else                        → existing conflict error, nothing changed
  → publish: exclusive temp → fsync → sha256/length verify → link to originalPath
             → unlink own temp → fsync file+dir
  → remove archive record
  → remove archive source; if that fails, report an unreferenced file (restore succeeded)
  → endArchive(id)
```

Startup:

```
sessiond start → migrate legacy archive → reclaimArchiveOrphans (same predicate)
              → createRuntime → backfill sees no headerless stub
```

## Error handling

- Suppressed late write: `{status:"suppressed"}`, logged once, never surfaced as an error.
- Genuine persistence failure: rethrown unchanged, preserving rollback and reporting.
- Restore conflict: the existing message byte-for-byte.
- Quarantine identity mismatch: distinct integrity diagnostic; the moved file stays
  quarantined (preserved) and the restore stops.
- Record write failure: durable destination, record intact, error naming both.
- Source unlink failure: success with an unreferenced-file warning.
- Reclaim failure: warn and continue startup.

## Test strategy

Deterministic: deferred promises for continuations, real temporary directories, no sleeps.

`sessionArchiveOrphan.test.ts` (new)

- accepts the exact SDK shape and each accepted `parentId` case: final record, an earlier
  branch record, and `null`;
- rejects: two lines, empty file, non-JSON, unknown key, non-ISO timestamp, empty name,
  non-`session_info` type, archived header id mismatch, headerless archived file,
  `parentId` absent from the archived file, symlink, directory, FIFO;
- quarantine uses a fresh per-attempt directory: two consecutive quarantines of identical
  bytes both succeed and both are preserved (DR4-2);
- a deliberate concurrent replacement is reported as an integrity mismatch, nothing is
  deleted, and no rename-back occurs (DR4-1);
- quarantine copies the verified bytes and only then re-checks and removes the source, so a
  replacement created after inspection stays exactly where it is (DR6-1, DR3-2);
- the same protocol is exercised against a quarantine directory on a second filesystem when
  one is available, proving the copy path recovers the stub rather than refusing it
  (DR5-3, DR4-10).

`sessionArchiveStore.test.ts`

- restores when the original path is absent;
- quarantines the exact stub, restores the file, drops the record, and leaves no headerless
  file in the sessions directory;
- refuses and preserves: valid header for a different session, valid header for the archived
  session, unrelated valid JSONL, byte-identical copy of the archived file, malformed JSON,
  empty file, two-line file, unknown-key stub, non-matching `parentId`, symlink, directory,
  broken symlink;
- a destination created after quarantine makes the link fail with `EEXIST`, both files are
  preserved, and the record survives;
- publication creates a temp, links it, verifies, and removes only its own temp; a failed
  write or verification leaves no temp and no partial destination (DR5-2);
- the archive-index write is durable: a simulated failure leaves either the old record with
  the active file intact, or the new record with the archive copy present (DR5-4);
- a record-write failure leaves a durable destination plus the record and reports both;
- a source-unlink failure reports success with an unreferenced file and never deletes or
  re-links later;
- legacy record shapes: absent `archivePath`, absent `originalPath`, and equal paths all
  remove the record without touching the filesystem (DR4-11);
- `reclaimOrphans()` quarantines only matching candidates and reports the rest.

`piSessionService.*.test.ts`

- future race end-to-end: valid session file, deferred title, archive while pending, complete
  the title, then assert the original path is absent, no headerless file exists, the record
  remains, restore succeeds, the restored file starts with a `session` header, and the
  gateway lists it;
- same shape for a deferred related-session rename, a deferred model-policy append, a
  deferred SDK `setModel` append, and a deferred `sendCustomMessage` delivery;
- archive is refused while an entry or model-policy mutation is active;
- a mutation that began before admission and resumes after `endArchive()` is refused by
  object retirement (DR3-1);
- an open admitted before archive and resolved after it cannot write (DR4-4);
- restore takes the archive marker: a status or open request during restore cannot create a
  runtime from `archivePath` (DR5-5);
- the SDK append guard suppresses every public append method after retirement and after
  archive admission, including `branchWithSummary`, a deferred `sendCustomMessage` drain that
  runs after teardown, and a manager created by the SDK's internal fork path (DR6-2, DR7-1,
  DR7-2);
- the contract test asserts the guard is effective for the enumerated public append methods
  against the real SDK, and that non-appending methods still forward;
- the post-archive sweep still quarantines a stub produced by an older build, and preserves a
  non-matching file while reporting it (DR5-1);
- reload does not retire a still-live session: post-reload metadata writes succeed (DR4-5);
- pre-commit archive failure leaves the session writable; post-commit failure leaves it
  read-only, for the single, bulk, tree, cleanup and force-cleanup entry points (DR4-9,
  DR3-5);
- initialization still appends policy and creation-source entries before `bindRuntime()`;
- a genuine persistence failure still throws through `writeSessionMetadata` and still
  triggers the existing rollback;
- the existing late-generated-title regression test stays unchanged.

`piSessionManagerGateway.test.ts`

- the exact stub is absent from the listing and remains absent after a second listing;
- an unrelated invalid file is skipped as today and still exists afterwards.

`sessionDaemonStartup.test.ts`

- reclaim runs before `createRuntime`;
- a reclaim failure warns and startup continues;
- a backfill-shaped scan of the sessions directory reports zero parse failures for the
  orphan case and still reports the unrelated invalid file.

`package.json` verification: `npm test -- --run <file>`, `npm run typecheck`, `npm run lint`,
`npm run knip`, `npm run test:serial`.

## Changeset deliverable

Add one `.changeset/<kebab-name>.md` fragment with a `patch` bump for
`@hyperdreamer/pi-webui`, written for users: a session archived before its first assistant
response can be restored again, and the leftover headerless metadata file is moved aside
instead of blocking recovery or reporting an invalid session. `CHANGELOG.md` is not edited.

## Decisions and rejected alternatives

- **Rejected: registry membership as the write gate.** `closeActive()` awaits pending opens
  first and archived sessions re-open into `active`.
- **Rejected: retirement alone.** Object retirement cannot cover the interval in which no
  object is registered; the id marker covers it. Both are used, for different intervals.
- **Rejected: deleting the stub.** Provenance is unprovable; quarantine preserves bytes.
- **Rejected: rename-back after a quarantine mismatch** (revision 4). Renaming back can
  overwrite a file this process never inspected. The design stops and reports instead.
- **Rejected: hardlink-based quarantine.** A hardlink shares the inode, so an SDK append
  would mutate the quarantined bytes.
- **Rejected: inferring history from byte equality** (revision 3). An independent valid copy
  can be byte-identical while the record exists; treating that as recovery would delete the
  archive and violate requirement 7.
- **Rejected: a nullable `leafId` in the archive record.** The "any record" rule already
  handles branching without a format change.
- **Rejected: `rename` onto `originalPath`.** It replaces whatever is there; the exclusive
  temp plus `link` is the only publication this design accepts.
- **Rejected: refusing cross-device quarantine** (revision 5). The data directory is
  configurable, so refusal would leave a documented deployment permanently unable to
  recover its orphan; the copy path binds by bytes and re-checks the source inode instead.
- **Rejected: relying on service counters to stop the SDK's deferred drain.** The drain runs
  after the counter is released, so the guarantee moved to the session-manager append
  boundary, which every SDK append must pass through.
- **Rejected: rename-based quarantine** (revision 6). Moving the pathname before confirming
  the identity can relocate a replacement; copying the verified bytes first and re-checking
  the source inode before unlinking never moves an unverified pathname.

## Risks

- Provenance of a stub is a shape-and-binding argument, never a proof; quarantine preserves
  bytes so a wrong guess costs a directory entry, never data.
- Quarantined bytes accumulate under `<dataDir>/archived-sessions/orphans/`; they are
  reported and never auto-deleted.
- The single-writer assumption is a precondition, not a guarantee this design enforces; the
  tests cover this process's concurrency, which is the reported failure mode.
- The predicate tracks the SDK's `session_info` shape; an added field makes it stricter
  (preserve), which fails safe.
