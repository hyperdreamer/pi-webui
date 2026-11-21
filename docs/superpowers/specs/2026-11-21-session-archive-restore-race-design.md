# Session archive/restore race for sessions archived before the first assistant response

Date: 2026-11-21
Status: Approved design (pending frontier design review)

## Background

A session can be archived before it produces its first assistant response. Archiving
closes the live runtime and moves the session JSONL file from the active session
directory into the archive directory. Title generation and several metadata operations
are asynchronous. When one of them resolves after the archive has removed the live
runtime and its file, the Pi SDK appends an entry to the removed path. The SDK creates
that path again as a headerless, single-line JSONL file containing one `session_info`
record.

The recreated file then breaks two things:

1. `restoreSessionFile()` refuses to move the archived file back whenever anything
   exists at `originalPath`, so the affected session cannot be restored without
   deleting a file by hand.
2. The `pi-hermes-memory` extension's startup backfill scans the session directory and
   reports a generic per-file parse error for every file whose first record is not a
   `session` header. The recreated stub is exactly such a file.

### Verified failure mechanism

Observed in the current integration tree at `56d7e7a`:

- `PiSessionService.archive()` calls `closeActive()`, whose body deletes the session
  from the `active` registry **before** it aborts and disposes the runtime, and then
  calls `archiveStoreArchive()`, which copies the file to the archive directory,
  writes the archive record, and unlinks the active file.
- `maybeGenerateSessionName()` starts title generation as a detached promise
  (`void runWithUtilityModelFallback(...).then(...)`), so archiving does not cancel it.
- `applyGeneratedSessionName()` already returns early when
  `isCurrentActiveSession(session)` is false. That guard was added by `e3be3c3` and
  `581076a` and its regression test
  (`does not apply a late generated title to an archived session`) stays in place.
- The SDK's append path writes
  `{"type":"session_info","id":"…","parentId":"…","timestamp":"…","name":"…"}` and then
  `flush`es with `mkdir -p` semantics for the parent directory, which recreates a
  removed session file as a headerless one-line file.
- `SessionArchiveStore.restoreSessionFile()` rejects any existing `originalPath` with
  `Cannot restore archived session because a session already exists at <path>`.
- `readSessionListEntry()` returns `undefined` when the first parsed record is not a
  `session` header, and Pi's own `SessionManager.list()` is likewise best-effort.

### Why the title guard alone does not close the bug

`isCurrentActiveSession()` is a correct identity check, but it is only applied to the
generated-title path. The audit found other continuations that run after an `await` and
can still reach a JSONL append:

| Path | Post-`await` write | Current protection |
| --- | --- | --- |
| `maybeGenerateSessionName` → `applyGeneratedSessionName` | `session.setSessionName()` | active-identity check (present) |
| `SessionCommandService.tryNameRelatedSession` / `nameSession` | `session.setSessionName()` | none at the write |
| `persistSubsessionLink` | parent `appendCustomEntry` | parent looked up through the `active` registry |
| `persistSubsessionChildMarker` | child `appendCustomEntry` | child looked up through the `active` registry |
| `deliverSubsessionNotification` | parent `sendCustomMessage` | parent may be re-opened by `getOrOpenParentForSubsession` |
| `appendSessionModelPolicy` | `appendCustomEntry` | inside a session-entry mutation, no active check |
| `appendSessionCreationSource` | `appendCustomEntry` | creation-time only, no active check |
| `navigateToTreeEntry` / `reloadSessionRuntime` | SDK tree/reload writes | tree-exclusive lock; browser publication re-checks identity |
| `forkFromHere` / `/clone` / `/reload` | SDK fork/reload writes | tree-exclusive lock, then runtime rebind |

Two of these matter for the reported bug: a related-session rename and a model-policy
append are both reachable while a session is being archived, and neither consults the
lifecycle before writing. The others are already serialized by the tree-exclusive lock
or by construction, but they have no test that proves a late completion cannot append
to an archived file.

## Goals

1. A session archived before its first assistant response stays restorable even when any
   asynchronous title or metadata operation completes after the archive.
2. Sessions already damaged by the released bug can be restored without hand-editing
   the filesystem, and their orphan file stops producing the generic startup/backfill
   error.
3. No existing file is ever overwritten or removed on a guess.

## Non-goals

- Changing the archive record format, archive directory layout, or migration behaviour.
- Repairing headerless session transcripts that contain real messages. That is a
  separate, already documented operation.
- Cancelling the SDK's in-flight title request. The SDK exposes no cancellation, and the
  lifecycle boundary is the correct place to decide whether a write may land.
- Changing Pi's own best-effort session listing.

## Architecture

Three small pieces, each at an existing persistence or lifecycle boundary.

### 1. Lifecycle write boundary in `PiSessionService`

Add one private helper beside `isCurrentActiveSession()`:

```ts
private writeSessionMetadata(
  session: PiAgentSession,
  write: () => void,
  description: string
): boolean
```

It re-checks `this.active.get(session.sessionId)?.runtime.session === session`
immediately before invoking `write`, logs and returns `false` when the identity no
longer holds, and catches a synchronous SDK write failure so a late writer cannot
surface as an unhandled rejection. It deliberately does **not** introduce a lifecycle
token: `closeActive()` already removes the session from the `active` registry before
teardown, so the registry entry *is* the lifecycle state, and a boolean identity check
placed at the write site cannot be interleaved by a concurrent archive, because
`closeActive()` deletes synchronously before its first `await`.

Every path in the table above that ends in `setSessionName()` or `appendCustomEntry()`
routes its final write through this helper. `applyGeneratedSessionName()` keeps its
existing early return so the published-name and tree-deferral behaviour is unchanged,
and additionally routes the write itself through the helper.

Paths that only publish browser state keep their existing identity checks. Paths
already inside the tree-exclusive lock get the helper at the write so the guarantee no
longer depends on the caller.

Archive ordering is unchanged: `closeActive()` is still called before
`archiveStoreArchive()`, and the session order queue still serializes archive, restore,
cleanup, and reorder.

### 2. Conservative orphan predicate and recovery in `SessionArchiveStore`

Add `src/server/sessions/sessionArchiveOrphan.ts` exporting one predicate and one
reclaimer:

```ts
export type ArchiveOrphanVerdict =
  | { kind: "orphan"; sessionInfo: ArchiveOrphanSessionInfo }
  | { kind: "not-orphan"; reason: string };

export async function inspectArchiveOrphan(
  candidatePath: string,
  archivedSessionFile: string
): Promise<ArchiveOrphanVerdict>;
```

The predicate is strict and fully enumerated. A candidate is an orphan only when all of
the following hold.

1. `lstat(candidatePath)` succeeds, `isFile()` is true, and the entry is a regular file.
   A symlink (including a symlink to a regular file), directory, FIFO, socket, device,
   or unreadable entry is never an orphan; `lstat` is used so a symlink is observed as a
   symlink.
2. The file is read with `O_NOFOLLOW`-equivalent semantics via `lstat` plus an
   `open(..., "r")` that re-checks `fstat().isFile()` and inode identity, so a
   replaced path cannot be read after inspection.
3. The bytes are valid UTF-8 with no `\r` and exactly one line terminator, which may
   only be at end of file. The content before it parses as exactly one JSON object;
   trailing bytes, a second line, a blank line, or a BOM make the candidate
   non-orphan.
4. The object's `type` is exactly `"session_info"`.
5. Every key is one of `type`, `id`, `parentId`, `timestamp`, `name`. Unknown keys make
   the candidate non-orphan.
6. `id` is a non-empty string, `timestamp` is a string that parses as an ISO-8601
   instant, `name` is a string whose trimmed value is non-empty, and `parentId` is
   either `null` or a non-empty string.
7. The archived session file exists, its first parsed record is a `session` header, and
   the orphan's `parentId` equals the `id` of the **last** record in the archived file,
   or is `null` when that file has no records after the header.

Rule 7 is the identity binding. The SDK writes `parentId: this.leafId`, which is the
last entry of the runtime's session file, so a genuine post-archive `session_info`
append for this session always names this session's archived leaf. A stub written for a
different session, a truncated copy of another file, or a hand-made file fails the
binding and is preserved. The archived record's `sessionId` is additionally used by
callers to correlate the record with the archive file and is never inferred from the
orphan, because the SDK does not write a session id into `session_info`.

Two operations consume it.

```ts
// inside SessionArchiveStore
async restore(sessionId: string): Promise<void>
async reclaimOrphans(): Promise<ArchiveOrphanReclaimResult>
```

`restore()` keeps its current ordering but changes the pre-move check:

- When `originalPath` does not exist: unchanged behaviour.
- When `originalPath` exists and `inspectArchiveOrphan()` returns `orphan`: unlink the
  orphan with a descriptor-relative, no-follow re-check, then move the archived file.
- Otherwise: throw the existing `Cannot restore archived session because a session
  already exists at …` error, leaving both the active path and the archive record
  untouched.

The archive record is removed only after a successful move, as today.

`reclaimOrphans()` iterates archive records that have both `originalPath` and
`archivePath`, applies the same predicate, and unlinks only exact orphans. It returns a
result naming the reclaimed paths and the preserved candidates with their reason, so
the caller can log both. It never creates, overwrites, or repairs anything.

### 3. Startup reclaim before any runtime starts

`runSessionDaemonStartup()` gains one optional step, `reclaimArchiveOrphans`, executed
after the existing archive migration and before `createRuntime()`:

```ts
const reclamation = await (steps.reclaimArchiveOrphans ?? reclaimArchiveOrphans)();
reportReclamationResult(reclamation, steps.logger);
```

This is the narrowest correct integration point. The reported
`(N file errors)` line is produced by the `pi-hermes-memory` backfill, which lives
outside this package and scans the session directory itself. Pi's `SessionManager.list()`
and pi-webui's `readSessionListEntry()` already skip headerless files silently, so **no
read-path filter inside pi-webui can suppress that message**; only removing the stub
before the extension scans can. Session runtime creation — and therefore the extension
backfill — happens after `createRuntime()`, so a reclaim placed there runs first.

A reclaim failure is logged as a warning with the affected path and does not stop
startup: it is opportunistic recovery of a historical defect, and refusing to start the
daemon because one stub could not be removed would be a worse failure. Unrelated
malformed session files are never touched, so their existing handling is unchanged.

## Data flow

Future race:

```
prompt → maybeGenerateSessionName (detached)
       → archive → closeActive (active.delete) → archiveStore.archive (copy, record, unlink)
       → title resolves → applyGeneratedSessionName → writeSessionMetadata
       → identity check fails → no write → no file recreated
```

Historical orphan:

```
archived record (originalPath, archivePath)
  + headerless one-line session_info at originalPath
  → restore → inspectArchiveOrphan
      → orphan  → unlink stub → move archive file back → drop archive record
      → anything else → existing conflict error, both sides preserved
```

Startup:

```
sessiond start → migrate legacy archive → reclaimArchiveOrphans (exact predicate)
              → createRuntime → extension backfill sees no stub
```

## Error handling

- A late metadata write after archive is a no-op and is logged once at info level with
  the session id and a description of the suppressed write. It is not an error: the
  archive already owns the outcome.
- A restore conflict keeps the existing error message byte-for-byte, so current callers
  and tests are unaffected.
- A preserved candidate in `reclaimOrphans()` is reported with its reason; nothing is
  deleted. A read error during inspection is a preserve-with-reason, never a delete.
- The restore path never treats "orphan removed" as success for the restore itself: the
  move must still succeed, and a move failure leaves the archive record in place.

## Test strategy

All new tests are deterministic: deferred promises for asynchronous continuations, real
temporary directories for filesystem behaviour, and no sleeps.

`sessionArchiveStore.test.ts`

- restores when the original path is absent (existing test, unchanged);
- removes an exact orphan at `originalPath`, restores the archived file, drops the
  record, and leaves no invalid file behind;
- refuses and preserves each safety control: a valid session header for a different
  session, a valid session header for the archived session, unrelated valid JSONL,
  malformed JSON, an empty file, a two-line file, an unknown-key `session_info`, a
  `session_info` whose `parentId` does not match the archived leaf, a symlink to a
  regular file, a directory, and a broken symlink;
- `reclaimOrphans()` removes only exact orphans and reports preserved candidates.

`piSessionService.*.test.ts`

- future race: valid session file, deferred title operation, archive while pending,
  complete the operation, then assert the original path is absent, no headerless file
  exists, the archive record remains, restore succeeds, the restored file starts with a
  `session` header, and the gateway lists it;
- the same shape for a deferred related-session rename, a deferred model-policy append,
  and a deferred subsession notification.
- the existing `does not apply a late generated title to an archived session` test stays.

`piSessionManagerGateway.test.ts`

- an exact orphan in the sessions directory is not listed;
- an unrelated invalid file is still skipped as today and is still present afterwards.

`sessionDaemonStartup.test.ts`

- a reclaim callback runs before `createRuntime`;
- a reclaim failure logs a warning and startup continues;
- the orphan is gone before the runtime factory is invoked.

`package.json` verification: `npm test -- --run <file>`, `npm run typecheck`,
`npm run lint`, `npm run knip`, `npm run test:serial` for the full suite.

## Decisions and rejected alternatives

- **Rejected: make the SDK title request cancellable.** The SDK exposes no abort for the
  utility stream, and cancellation would still leave the model-policy and
  subsession-notification writers racy.
- **Rejected: a lifecycle token per session.** `closeActive()` already removes the
  registry entry synchronously before teardown. A token would duplicate that state and
  add a second source of truth. The design keeps the identity check and adds one test
  that proves the ordering; if that test ever fails, a token becomes justified.
- **Rejected: filter the orphan in the session list.** Pi's list is best-effort and the
  reported error comes from an external backfill that scans the directory directly, so
  filtering in pi-webui cannot remove the symptom.
- **Rejected: treat any headerless file as recoverable.** That would delete real
  transcripts whose header was lost. Only a single-record `session_info` stub bound to
  the archived leaf qualifies.
- **Rejected: repair the archive format to record the last leaf id.** Not required: the
  archived file itself carries the leaf id in its final record, and changing the format
  would need a migration.

## Risks

- The reclaim runs at startup and deletes files. The mitigation is the enumerated
  predicate, the archived-leaf binding, `lstat`-based type checking, preserve-on-any-
  doubt behaviour, and a test per safety control.
- The predicate depends on the SDK's `session_info` shape. A future SDK that adds a
  field would make the predicate stricter (unknown key → preserve), which fails safe:
  restore still reports a conflict rather than deleting the wrong file. The design
  documents this so the predicate is revisited deliberately.
