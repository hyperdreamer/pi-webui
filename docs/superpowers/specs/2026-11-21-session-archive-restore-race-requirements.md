# Requirements: session archive/restore race

Source: operator brief for this run. These requirements are binding on the design and
the implementation; the design document must satisfy all of them.

## Required outcome

A session archived before its first assistant response must remain restorable even when
an asynchronous title or metadata operation completes after archive. The implementation
must satisfy both future-race prevention and recovery of orphan files created by the
already-released bug.

## Implementation requirements

1. Audit every asynchronous continuation that can write session metadata or append to the
   session file after an `await`. Include generated titles, related-session naming,
   `setSessionName()`, `appendCustomEntry()`, session-manager writes, tree navigation
   completion, reload, fork, clone, and any other relevant path discovered during the
   audit.
2. Ensure every such writer verifies that the session is still the current active
   session immediately before writing. Use the existing lifecycle model where it is
   sufficient. Introduce a lifecycle token or equivalent only if the current identity
   check cannot close a demonstrated race.
3. Ensure archive lifecycle state is changed early enough that late continuations cannot
   write after the session has been closed or detached. Preserve existing archive
   ordering and session serialization behavior unless a verified race requires a change.
4. Add narrow orphan recovery to the restore path for the exact historical failure
   shape. A candidate orphan is a regular file at the archived record's `originalPath`
   containing only the headerless `session_info` metadata produced by the SDK race.
5. Orphan recovery must be conservative:
   - do not overwrite an existing file;
   - do not remove a valid session file;
   - do not remove a file belonging to a different session;
   - do not remove arbitrary malformed, empty, symlink, directory, or unknown files;
   - if the file does not satisfy the strict orphan predicate, preserve it and return the
     existing restore conflict;
   - use the strongest identity available from the archived record and the file contents;
   - document the predicate in the specification and tests.
6. Address the startup/backfill symptom for historical orphans. The exact known orphan
   must not continue to surface as a generic one-file session error, while unrelated
   malformed session files remain handled normally. Choose the narrowest correct
   integration point and explain the decision in the design.
7. Preserve normal behavior when the original path is occupied by a valid session:
   restore must still fail safely and leave both the active file and archive record
   intact.
8. Do not change archive data formats or migration behavior unless the design proves it
   is required for this bug.
9. Add an appropriate Changeset for the user-visible bug fix. Do not edit the generated
   `CHANGELOG.md` manually.

## Required regression coverage

### Future race

Create a valid session file, start a deferred title or metadata operation, archive the
session while the operation is pending, then complete the operation. Verify that:

- the original active path remains absent;
- no headerless orphan file is recreated;
- the archived record remains present;
- restoring the session succeeds;
- the restored file is a valid session file;
- the restored session is listable by the normal session-list/backfill path.

### Historical orphan recovery

Seed an archived session and the exact headerless one-line `session_info` orphan at its
original path. Verify that restore:

- recognizes only the narrow orphan shape;
- removes the orphan safely;
- restores the archived session;
- removes the archive record after successful restoration;
- leaves no invalid active file behind.

### Safety controls

Verify that restore refuses and preserves the existing path when the original path
contains:

- a valid session header for a different session;
- a valid session header for the archived session;
- unrelated valid JSONL content;
- malformed or unknown content;
- a symlink, directory, or other non-regular path where relevant to the existing
  filesystem abstraction.

### Backfill behavior

Verify that the exact historical orphan no longer produces the reported generic
startup/backfill error. Verify that unrelated invalid session files retain their existing
handling.

### Existing lifecycle behavior

Keep the existing late-generated-title regression test and add coverage for every
additional asynchronous writer found during the audit.

## Verification

Run focused tests for the changed session service, archive store, gateway, and command
paths; the relevant session daemon startup tests; the complete project test suite; type
checking; and linting or build validation required by the repository. Record exact
commands and results.

Completion requires the future race, historical orphan recovery, safety controls, and
backfill behavior to be covered by passing tests and the frontier audit to report zero
defects.

If the changed code is loaded by the long-lived session daemon, report that the daemon
requires a manual restart after delivery:

    systemctl --user restart pi-webui-sessiond.service
