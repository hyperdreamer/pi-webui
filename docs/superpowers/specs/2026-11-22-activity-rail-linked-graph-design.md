# Activity Rail linked-artifact graph — design

**Status:** Approved design direction (UI option B selected by the operator). Awaiting Step 3B
execution authorisation.

## Goal

Give PI WEBUI plugins a reusable, session-scoped way to discover links written in the selected
AI session and to read the linked artifacts through PI WEBUI's existing access controls. Use it
to ship one bundled Activity Rail activity that finds and displays the newest progress-graph
document linked in that session, with the PM progress graph as the compatibility example but no
dependency on the PM skill.

## Non-goals

- No PM integration: the plugin does not import PM code, read PM private state, require a PM
  custom entry, or assume PM filenames, directories, or protocols.
- No server-side fetch of HTTP(S) resources. No new SSRF surface.
- No change to the PM skill repository, installed global packages, or generated `dist/` output.
- No transcript-link behaviour change for the chat view.
- No second WebSocket per session and no second session state owner.

## Evidence from the existing system

- `ActivityRailContext` exposes `machine`, an optional `workspaceScope`, and
  `host.requestRender()` (`src/plugin-api.ts:215-239`); `PluginRegistry` advertises only
  `activityRailItems` and `sessionExtensionEntries` today (`src/client/src/plugins/registry.ts:46`).
- Selection, paging, and live application belong to `SessionController`
  (`src/client/src/controllers/sessionController.ts:525-700`, `:2371-2530`); its dependency
  interface is injectable (`:106-128`), and `clearActiveSession()` (`:383-403`) deselects
  without selecting another session.
- Raw history is `historyMessages` (`src/server/sessions/piSessionService.ts:7494-7559`): stored
  messages, `role: "custom"` display entries, compaction summaries, and
  `role: "system", source: "branch_summary"` entries. Stored tool results use
  `role: "toolResult"`; the client maps that to display `tool` (`chatMessages.ts:154-159`).
- Visible bash projection is command, output, exit code, cancelled, truncated, and
  `fullOutputPath` (`chatMessages.ts:137-148`); live `shell.end` carries `fullOutputPath`
  (`src/shared/apiTypes.ts:1857`).
- Cross-cutting reads already publish an event watermark and a monotonic read revision
  (`extensionEntries`: `piSessionService.ts:2770-2783`); `SessionEventHub.currentSeq` returns the
  last stamped sequence and each serialized event receives it (`sessionEventHub.ts:77-111`).
- Session lookup accepts an id or `{id, cwd}` and can resolve id prefixes
  (`sessionService.ts:41`, `piSessionService.ts:558-566`, `:4475-4481`).
- Remote machines are proxied from `src/shared/federatedRoutes.ts`; local aliases are registered
  twice (`app.ts:407-427`); daemon proxy cancellation exists but is limited to the session list
  read (`sessiond/sessionProxyRoutes.ts:72`, `:95-100`).
- Local reads converge on `readWorkspaceFile`/`readWorkspaceFileRaw` and
  `resolveWorkspacePathAccessTarget` (`workspaces/fileContentService.ts:9-52`), with absolute
  targets resolved only through `pathAccess.allowedPaths` (`pathAccessPolicy.ts:69-107`). The
  preview reader truncates; the raw reader rejects oversized, binary, and invalid UTF-8 content
  at a fixed 512 KiB limit (`src/shared/workspaceFiles.ts:3-5`).
- `request()` resolves an application-relative path once through `resolveAppUrl` and turns a
  JSON error body into `statusText` unless a parser is supplied (`src/client/src/api/http.ts:30-78`).
- The real PM graph link is `[Progress graph](</abs/state/reports/progress-graph-<N>-<B>-<F>-<D>.txt>)`
  with `<D>` = full SHA-256 of the bytes and `<F>` = model fingerprint; adjacent assistant lines
  are `Fingerprint: sha256:<F>` and `Render: #<N> | boundary: … | mode: …`. Whitespace, dot
  leaders, bars, and rails carry meaning.

## Architecture

```
assistant / toolResult / bashExecution / custom / branch_summary text
        │
        ├── sessiond GET /sessions/:id/links   whole-branch scan + seq + readRevision
        ├── sessiond GET /sessions/:id/locator canonical (sessionId, cwd) identity
        └── live stream events (existing SessionController socket)
                        │  observer callback (no second socket)
                        ▼
        SessionLinksController (one host-owned instance)
          snapshot / subscribe / refresh / probe / read
                        │
                        ├── file ──▶ GET /session-artifacts/:sessionId?path=&maxBytes=
                        └── url  ──▶ browser fetch (http/https only, CORS-limited)
                        │
                        ▼
        bundled `session-graph` activity (custom element) → newest graph artifact
```

Separate seams: recognition (pure), index (daemon + client controller), access (existing file
authorization with a session-scoped route), presentation (bundled plugin). None imports PM code.

## Capability contract (additive, `apiVersion: 1`)

```ts
interface PluginHostCapabilities {
  activityRailItems?: true;
  sessionExtensionEntries?: true;
  /** Present and true when the host provides `PluginRuntimeContext.sessionLinks`. */
  sessionLinks?: true;
}

interface PluginRuntimeContext {
  // …existing members unchanged
  sessionLinks?: PluginSessionLinks;
}

interface PluginSessionLinks {
  /** Immutable snapshot; the same object identity per published revision. */
  snapshot(): PluginSessionLinkSnapshot;
  /** Notified after `snapshot()` changes. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Rescan the selected session. Resolves after the snapshot reflects the scan. */
  refresh(): Promise<void>;
  /** Bounded classification read. Truncation is a success field, never an error. */
  probe(link: PluginSessionLink, options?: { maxBytes?: number; signal?: AbortSignal }): Promise<PluginSessionProbeResult>;
  /** Complete artifact read. Refuses truncation, binary content, and oversize files. */
  read(link: PluginSessionLink, options?: { bypassCache?: boolean; signal?: AbortSignal }): Promise<PluginSessionArtifactResult>;
}

type SessionLinkOrdinal = { readonly message: number; readonly part: number; readonly match: number };

interface PluginSessionLinkSnapshot {
  status: "idle" | "loading" | "ready" | "error" | "incomplete";
  machineId: string;                 // "" when status === "idle"
  sessionId: string;                 // "" when status === "idle"
  sessionCwd: string;                // canonical daemon cwd; the locator hint; "" when idle
  messageCount: number;              // branch message count from the daemon; 0 when unknown
  branchEpoch: number;               // 0 when idle; increments when the branch is replaced
  revision: number;                  // monotonic per published snapshot
  links: readonly PluginSessionLink[]; // oldest first, ordered by lastOrdinal tuple
  truncated: boolean;                // the daemon stopped before the oldest message
  incompleteReason?: "scan-budget" | "journal-overflow" | "probe-budget" | "read-budget";
  error?: string;                    // status === "error"
}

interface PluginSessionLink {
  id: string;                        // stable within the snapshot
  target: string;                    // decoded destination, no surrounding <>
  label?: string;                    // Markdown label when present
  kind: "file" | "url";              // recognized, not yet authorized
  occurrences: number;               // repeated citations collapse into one row
  firstOrdinal: SessionLinkOrdinal;
  lastOrdinal: SessionLinkOrdinal;    // lexicographic ordering key
  sessionId: string;                 // identity this link belongs to
  branchEpoch: number;               // identity this link belongs to
  pending?: true;                    // live-only row, not yet in an authoritative snapshot
  liveSeq?: number;                  // socket sequence that produced a pending row
  source: { kind: "assistant" | "tool" | "bash" | "custom" | "system"; toolName?: string };
  /** Discovery-owned evidence the reader can compare against fetched bytes. */
  verification?: {
    digest: string;
    fingerprint?: string;
    /** Ordinal of the occurrence that produced this evidence; the merge key. */
    ordinal: SessionLinkOrdinal;
  }; // lowercase 64-hex digests
}

interface PluginSessionProbeResult {
  ok: boolean;
  link: PluginSessionLink;
  text: string;                      // decoded prefix
  bytes: number;                     // exact bytes read
  truncated: boolean;                // more bytes exist beyond `maxBytes`
  mediaType?: string;
  error?: { code: PluginSessionArtifactErrorCode; message: string; status?: number };
}

type PluginSessionArtifactErrorCode =
  | "denied" | "not-found" | "unsupported" | "too-large" | "malformed"
  | "network" | "cors" | "status" | "stale" | "session-mismatch" | "unavailable";

type PluginSessionArtifactResult =
  | {
      ok: true;
      link: PluginSessionLink;
      text: string;
      size: number;                  // exact accepted response bytes, before decoding
      sha256: string;                // digest of exactly those bytes
      modifiedAt?: string;           // file reads only
      mediaType?: string;
      fetchedAt: string;
    }
  | { ok: false; link: PluginSessionLink; error: { code: PluginSessionArtifactErrorCode; message: string; status?: number } };
```

`PluginSessionLinks` is a **single host-owned object** created once per app. Activity contexts
receive the same reference; a custom element subscribes once and unsubscribes on disconnect.
`read`/`probe` reject a link whose `sessionId` or `branchEpoch` is not the current snapshot's
(returns `stale`), so a stale link cannot read under a newer selection.

## Discovery

### Recognition and projection (pure, shared)

`src/shared/sessionLinks.ts` exports:

- `projectVisibleText(rawMessage): string` for history and `message.end` payloads;
- `projectLiveEvent(event, accumulator): { completedText: string; ordinalUnit: string } | undefined`;
- `extractSessionLinks(textBlock): RawLinkMatch[]`.

| Raw shape | Projected text |
| --- | --- |
| assistant `content` array | `text` parts only (never `thinking`, never signatures) |
| assistant `content` string | the string |
| `role: "toolResult"` | `content` text parts, or `content` itself when a string |
| `role: "bashExecution"` | `excluded from context` when true, `$ command`, `output`, `(no output)`, `Bash command failed[: output]`, `exit <code>`, `cancelled`, `output truncated`, `full output: <fullOutputPath>` — byte-for-byte the `shellMessages.ts` projection |
| `role: "custom"` (display) | `content` text parts, or the string |
| `role: "system"` compaction | the summary text |
| `role: "system", source: "branch_summary"` | the summary text |
| anything else | empty |

Tool `details` are excluded deliberately: the transcript does not render them as text.

Recognizers: Markdown inline links and images, angle-bracket destinations, autolinks, `file:`
URLs, POSIX absolute paths, `~/` paths, Windows drive paths, and relative paths carrying a file
extension or `:line` suffix. Percent decoding happens exactly once and only when every escape
round-trips as valid UTF-8. Trailing sentence punctuation and unbalanced `)` are trimmed from
bare URLs. Code-fence bodies are scanned; the fence's language tag line is not.

### Live projection

`projectLiveEvent` keeps one accumulator per assistant message, tool call id, and shell run:

| Event | Accumulation rule | Completed unit |
| --- | --- | --- |
| `message.append` | start/replace with the full projected message text, unless the message is a `toolResult` | immediate (complete message) |
| `message.end` | replace with the final projected message text, unless the message is a `toolResult` | immediate |
| `tool.start` | create a buffer keyed by `toolCallId` with `toolName` | no |
| `tool.update` | replace the buffer with the event's full `text` | no |
| `tool.end` | replace with the event's full `text` | immediate |
| `shell.start` | create a buffer with `excludeFromContext` and `$ command` | no |
| `shell.chunk` | append the chunk | no |
| `shell.end` | build the same projection the history uses (`output`, exit, cancelled, truncated, `fullOutputPath`) | immediate |

`assistant.delta`, `assistant.thinking.delta`, and `assistant.thinking.delta` content are not
projected; thinking is never session-visible.

**One live completion per tool result.** Pi publishes both a `tool.end` and a `toolResult` message
for the same call, and the transcript reconciles them by tool call id. Link discovery therefore
scans `tool.end` only; a `toolResult` carried by `message.append`/`message.end` is ignored live,
while restored history still scans the stored `toolResult` once. This keeps a single occurrence
per live tool output and removes the double count.

Only completed units are scanned. Partial deltas cannot publish a half-written Markdown
destination, and a chunked shell command publishes no link until it ends. `shell.start` and
`shell.chunk` are observed only to seed the shell accumulator, because `shell.end` does not carry
the command text.

**Observer boundary.** The observer is called at exactly one point: the top of the
`SessionController` event path, immediately after an event is received and **before** the
transcript watermark filter, before `StreamEventBuffer` enqueueing, and before
`applyJoinBufferedEvents` replay. Join-buffered events reach the same call because they are
drained through `applyEvent`. The observer is interested in exactly seven event types:
`message.append`, `message.end`, `tool.end`, `shell.start`, `shell.chunk`, `shell.end`, and
`session.subscribed`; every other event, including `assistant.delta`, `assistant.thinking.delta`,
`tool.start`, and `tool.update`, is ignored. This ordering is what makes discovery independent of
the transcript's own join watermark: a completion the transcript discards as already-seeded is
still observed once, and the link journal drops it again only after a daemon response proves it
represented.

A `resyncRequired` drain notifies `resync()`, and a `JoinEventCollector` overflow notifies
`joinOverflow()`. Both discard the journal, set `incompleteReason: "journal-overflow"`, publish
`incomplete`, and perform an authoritative rescan; no link from the discarded events is
published. Because only completed units are scanned, buffer coalescing cannot reorder or lose a
scanned unit.

**Pre-subscription gap.** `session.subscribed` notifies `subscribed()`, which performs a fresh
daemon link read and merges it by `seq`/`readRevision` without clearing the snapshot. A link
written after the initial scan and before the socket subscription is therefore recovered, exactly
as extension entries are re-read on subscription.

**Live ordinals and authoritative replacement.** A live completed unit gets `pending: true`,
`liveSeq`, and an internal `pendingIndex`. While loading it carries the unrankable sentinel
`{ message: 2147483647, part: pendingIndex, match: n }`, so it can never outrank an unknown
branch position.

The daemon response at `seq = S` is authoritative for every message it covered. Live rows are
partitioned by that watermark, and the partition decides replace versus add:

| Live row | Merge result |
| --- | --- |
| `liveSeq <= S` | **Replaced**, never summed. The snapshot already contains that unit, so the row is dropped and the snapshot's occurrence count stands alone. This is the cross-funnel identity rule: one persisted tool result is one occurrence, whether it was first seen live through `tool.end` or restored through the branch. |
| `liveSeq > S` | Re-based to `{ message: response.messageCount + pendingIndex, part: 0, match: n }`, then **added** to any snapshot row for the same canonical target. |

After the partition, every surviving row is merged by canonical target:

- the merged `firstOrdinal` is the minimum and the merged `lastOrdinal` the maximum of the two;
- `occurrences` is the sum of the surviving live rows and the snapshot row;
- `label` and `source` come from whichever side has the greater `lastOrdinal`;
- `verification` comes from whichever side has the greater `verification.ordinal`;
- a merged live row stops being pending and never contributes its occurrences again.

A newer repeat of an existing target whose `liveSeq > S` therefore keeps its newer `lastOrdinal`
even when the snapshot already knew the target, because the re-base happens before the comparison,
while a live tool completion already represented in the snapshot is replaced rather than counted
twice.

The resolver ranks links only while `status` is `"ready"` or `"incomplete"`. During `"loading"`
pending rows may exist in the snapshot but are not ranked, so a live link can never win against an
unknown branch position; once the snapshot is ready its `messageCount` supplies the base and the
pending row becomes rankable.

### Daemon link index

`GET /sessions/:sessionId/links?cwd=<hint>` →
`{ contractVersion: 1, sessionId, cwd, seq, readRevision, messageCount, links, truncated, oldestScannedIndex }`.

- Requires a non-empty `cwd` hint, resolves the session through the existing lookup, and rejects
  a request whose resolved **full** `sessionId` is not byte-equal to the requested id
  (`session-mismatch`; id prefixes are never accepted as evidence).
- Reads `historyMessages` for the branch; `seq = events.currentSeq(sessionId)` is captured in the
  same synchronous tick as the branch read, and `readRevision` increments before publishing,
  following `extensionEntries`. No `await` sits between the watermark read and the branch
  capture.
- Scans **newest message to oldest**, projecting each message once. `ordinal` is the tuple
  `{ message, part, match }`; `part < 1000` and `match < 1000` are enforced by retaining only the
  first 1,000 matches per part and 1,000 parts per message, so no arithmetic collision exists.
- Bounds: 400 retained link rows; 256 KiB projected text per message; 64 MiB total projected
  bytes; 60 s wall budget. When a bound trips, `truncated: true` and `oldestScannedIndex` name the
  oldest message scanned.
- Dedupe key: canonical target. Because the scan is newest-to-oldest, a repeat compares ordinals
  before merging: `lastOrdinal = max(first-seen, candidate)`, `firstOrdinal = min(...)`,
  `occurrences += 1`, and `label`/`source` are replaced only when the candidate
  ordinal is greater than the retained `lastOrdinal`. `verification` is merged by its own
  recorded ordinal: the side with the greater `verification.ordinal` wins, and an occurrence
  without evidence never clears evidence that exists. A reverse-scan duplicate therefore never
  demotes the newest occurrence, and a later tool citation cannot erase the PM evidence captured
  from the assistant message.
- Canonical target algorithm, shared by discovery, dedupe, cache, and reads:
  - `http(s)` → `new URL(raw).href` (scheme lowercased, default port dropped); the fragment is
    excluded from the identity key and kept for display;
  - `file:` → accept only an empty or `localhost` host, else `unsupported`; the identity is the
    decoded absolute path;
  - absolute path → separators normalized to `/`, duplicate `/` collapsed, trailing `/` dropped,
    `.` segments removed, `..` retained for the server to resolve; a drive letter is uppercased
    for the comparison key only;
  - relative path → normalized the same way and kept relative; it is resolved against the
    session cwd only at read time, never rewritten into an absolute identity;
  - the identity key is `kind + "\u0000" + path-without-fragment`; the display `target` keeps the
    fragment.
- Dropped counting is in messages, not occurrences.
- The scan checks the request's abort signal between messages and stops with no body change.

### Client index

`SessionLinksController` is created once by `PiWebUiApp` and wired into `SessionController`
through one injected observer — no second socket:

```ts
interface SelectedSessionObserver {
  selected(target: { machineId: string; sessionId: string; cwd: string; selectionSeq: number }): void;
  deselected(): void;
  branchReplaced(target: { machineId: string; sessionId: string }): void;
  liveEvent(target: { machineId: string; sessionId: string }, event: SessionUiEvent,
            context: { socketIncarnation: number; seq: number | undefined }): void;
  subscribed(target: { machineId: string; sessionId: string }): void;
  joinOverflow(target: { machineId: string; sessionId: string }): void;
  reconnected(target: { machineId: string; sessionId: string; socketIncarnation: number }): void;
  discarded(target: { machineId: string; sessionId: string }): void;
}
```

`SessionController` invokes it at selection start, after `clearActiveSession()`, after branch
replacement (tree navigation, edit-from-here, reload, restore), for every received event before
watermark filtering, on `session.subscribed`, on join-collector overflow, on reconnect, and on
discard.

Merge rules, in order:

1. `selected` → `branchEpoch += 1`, `status: "loading"`, abort prior work, start the daemon read.
2. A daemon response publishes only when `(machineId, sessionId, branchEpoch)` still match and
   its `readRevision` is newer than the last published one for that identity.
3. Live events are journaled with `seq`. After a response publishes, journaled events with
   `seq > response.seq` replay in seq order; the rest are dropped.
4. An event without `seq` applies immediately and does not advance the watermark.
5. `reconnected` discards the journal and stream epoch, then re-reads.
6. `branchReplaced` clears `links` immediately, increments `branchEpoch`, and re-reads; old-epoch
   responses cannot publish.
7. `deselected` publishes `{ status: "idle", machineId: "", sessionId: "", branchEpoch: 0,
   links: [], truncated: false }` and aborts all work.
8. Events for an unselected identity are discarded, never queued.
9. Snapshots are frozen and published once per change; subscribers are notified after storing.

Journal bounds: 2,000 events or 4 MiB. On overflow the controller drops the journal, sets
`incompleteReason: "journal-overflow"`, publishes `incomplete`, and performs an authoritative
rescan; it never claims completeness from a truncated journal.

Page merges (`loadEarlierMessages`) publish no link snapshot: the daemon index covers older pages.

## Artifact access

### Session identity first

A new cheap daemon route `GET /sessions/:sessionId/locator?cwd=<hint>` returns
`{ contractVersion: 1, sessionId, cwd }` for the canonical session and working directory.

- The `cwd` hint is required and is only a lookup hint; it never authorizes anything.
- The returned `sessionId` must be byte-equal to the requested id, otherwise
  `session-mismatch`; the returned `cwd` is the only root used for path work.
- A missing session → `not-found`; a locator transport failure → `unavailable`.

The app route `GET /session-artifacts/:sessionId?cwd=<hint>&path=<target>&maxBytes=<n>` plus
the `/api/machines/local/…` alias:

1. Validate the session id shape, the single `path` string (no NUL), `cwd` as a non-empty lookup
   hint, and `maxBytes` (integer 1..2 MiB, default 2 MiB).
2. Ask the machine's daemon for the locator with that hint; the machine is implied by the route
   prefix, so local and remote use the same code path on the machine that owns the session. The
   client passes the snapshot's `sessionCwd`, so no new identity source is invented.
3. Resolve `pathAccessForCwd(locator.cwd, projects, workspaces, config)`.
4. Read exact bytes with a route-specific reader (below).
5. Return `{ path, content, size, modifiedAt, sha256, mediaType, truncated }`.
   `size` and `sha256` are over the exact accepted bytes; `content` is the decoded display value.
   A BOM is part of the bytes and part of the digest.

Registered for `/api` and `/api/machines/local`, and listed in `FEDERATED_HTTP_ROUTES` together
with both daemon read routes `/sessions/:sessionId/links` and `/sessions/:sessionId/locator`, so
`api/machines/<remote>/sessions/…` proxies them to the machine that owns the session. Both daemon
routes require their own federated-route contract tests and a remote proxy test.

**Cancellation.** `sessiond/sessionProxyRoutes.ts`'s cancellable-read predicate is extended from
"exact `GET /sessions` with a nonempty `cwd`" to a typed list: the session list read,
`GET /sessions/:id/links`, and `GET /sessions/:id/locator`, for every registered prefix. The
daemon link scan checks the signal between messages. The app artifact route uses
`createReplyDisconnectScope` and passes the signal to the locator and the reader. Existing
negative controls that pin non-cancellable daemon routes stay in place; new controls pin the
three that are cancellable.

### Exact reader and text policy

Two modes over one resolver, with deliberately different size behaviour:

`readExactSessionArtifact(cwd, path, pathAccess)` — used by `read`:

- resolve with the existing policy (`resolveWorkspacePathAccessTarget`); reject directories;
- `stat` first; a file larger than **2 MiB** is `too-large` and is not read;
- reject NUL bytes and invalid UTF-8 as `unsupported` (binary content);
- acceptance is byte-based, not extension-based: an extensionless UTF-8 file is accepted, and a
  `.txt` file containing NUL bytes is rejected;
- `mediaType` is derived from content and name for display only (`text/plain`, `text/markdown`,
  `application/json`); it never gates acceptance;
- never returns `truncated`; SHA-256 is over the exact bytes, before decoding.

`readSessionArtifactPrefix(cwd, path, pathAccess, maxBytes)` — used by `probe`:

- same resolution, directory rejection, NUL/UTF-8 rejection and byte-based acceptance;
- reads at most `maxBytes` bytes and returns `truncated: true` when the file is larger, so a
  probe can classify a prefix of a large file and still report `truncated`;
- `bytes` and any digest are over the prefix actually read.

A NUL in the **request path** is `malformed`; a NUL in the **file bytes** is `unsupported`.

### Error mapping

| Underlying failure | Public code | HTTP |
| --- | --- | --- |
| `PathAccessTargetNotFoundError`, ENOENT/ENOTDIR | `not-found` | 404 |
| no allowed roots for an absolute path; outside `allowedPaths`; traversal; the policy's "Absolute paths are not allowed", "Path is outside allowed paths", "Path escapes workspace", and "Path traversal is not allowed" messages | `denied` | 403 |
| root canonicalization or config read failure | `unavailable` | 500 |
| NUL in the request path, empty/duplicate `path`, bad `maxBytes`, malformed id | `malformed` | 400 |
| not a regular file | `unsupported` | 415 |
| over `maxBytes` on a full read | `too-large` | 413 |
| binary or invalid UTF-8 | `unsupported` | 415 |
| locator not-found / prefix id | `not-found` / `session-mismatch` | 404 / 409 |
| daemon or remote gateway transport failure | `unavailable` | 502 |

The capability uses its own `parseSessionArtifactResponse`, which preserves
`{ error: { code, message } }`; it does not rely on `request()`'s generic status-text path.
Transport failures and unparsable bodies map to `unavailable`.

### Path helper and nested deployments

`src/client/src/api/urls.ts` gains
`sessionArtifactPath(machineId, sessionId, path, options?)` returning an **unresolved
application-relative** reference, every dynamic segment encoded, query values built with
`URLSearchParams`, and no `resolveAppUrl` call. `request()` resolves it exactly once.

### Browser reads (HTTP/HTTPS only)

- Only `http:`/`https:`; `data:`, `mailto:`, `ftp:`, and other schemes → `unsupported`.
- `fetch(url, { credentials: "omit", redirect: "follow", signal, cache })`; after redirects the
  final `Response.url` must still be `http(s)`, otherwise `unsupported`.
- `cache: "default"` for ordinary reads; `cache: "no-store"` when `read({ bypassCache: true })`
  or `Refresh` requests it.
- 10 s total deadline, 5 s header deadline; `probe` reads at most `maxBytes + 1` bytes and
  cancels the body; `read` caps at 2 MiB and cancels on overflow.
- Accept only `text/*`, `application/json`, `application/x-ndjson`; other content types →
  `unsupported`.
- Fatal UTF-8 decode; `size` and the digest are over the received bytes.

## Presentation (option B, selected)

Bundled plugin `pi-webui-plugins/session-graph` (plugin id `session-graph`) contributes activity
`session.graph` (“Progress graph”), visible when a session is selected and the capability is
present. The body is `<session-linked-graph>`, a custom element that subscribes in
`connectedCallback`, unsubscribes in `disconnectedCallback`, snapshots on connect, and calls
`host.requestRender()` only when the live snapshot changes.

```
┌ Progress graph ───────────────────────────────── [×] ┐
│ ┌───────────────┬───────────────────────────────────┐ │
│ │ SESSION       │ PM WORKFLOW   graph #12  …        │ │
│ │ SOURCE        │ ───────────────────────────────── │ │
│ │ LINK LABEL    │  ✓ Design ················ done   │ │
│ │ TARGET        │  ● Lanes                          │ │
│ │ SIZE / DIGEST │   ├─ ○ lane contracts  0/1 …      │ │
│ │ [Refresh]     │   └─ ○ merge gate      0/9 …      │ │
│ │ [Copy path]   │                                   │ │
│ └───────────────┴───────────────────────────────────┘ │
└───────────────────────────────────────────────────────┘
```

- Metadata rail 190–212px on wide dialogs; stacks above the graph below 720px.
- Graph `<pre>`: `white-space: pre`, no wrapping, horizontal scroll with a visible `↔ scroll`
  affordance and an edge fade.
- States: idle, loading skeleton, empty, ready, error, incomplete.
- Actions: `Refresh` (index + artifact, `bypassCache: true`), `Copy path`, `Open` for `http(s)`.
- A newer graph failure replaces the graph; an unreadable non-graph candidate adds a
  “newer artifact unreadable” banner and the graph is labelled “latest readable graph”.

### Resolver state machine

`resolveLatestGraph(snapshot, probe, read)`:

1. Candidates sorted by `lastOrdinal` descending. **No filename or label gate**: files and URLs
   are both eligible. A target is skipped only after an explicit `unsupported` probe result.
2. Strictly sequential: candidate *n* settles before candidate *n+1* starts. Publication
   requires the operation revision to match.
3. Probe with `maxBytes: 8192`. Decodable text ⇒ graph candidate. A probe failure records
   `{ target, code }` and continues.
4. The first graph candidate whose full `read` succeeds and satisfies the classifier wins.
5. Failure arbitration, deterministic and content-based:
   - A candidate that the probe accepted as decodable text is a graph candidate. If its full
     `read` fails, that failure is **terminal**: the drawer shows it and never falls back. This
     holds regardless of filename, label, or prior cache state.
   - A probe that fails (unsupported, denied, network, cors, status, too-large) records the
     failure and continues; a newer probe failure adds the “newer artifact unreadable” banner and
     the displayed graph is labelled “latest readable graph”, never “latest graph”.
   - An operation that finds no graph and recorded probe failures publishes `error` with the
     newest failure; with no failures it publishes the empty state.
6. Budgets: 24 probes and 8 full reads per operation. Exhaustion before a graph is found
   publishes `incomplete` with `incompleteReason: "probe-budget"` / `"read-budget"`; the UI never
   claims the latest.
7. Cache: `(target, sha256, size, modifiedAt)` → classification and text; `Refresh` and
   `bypassCache` skip it entirely.

### Graph classifier

At least two independent content signals:

1. a header line matching `/\bgraph\s*#\d+/i` or `/\bprogress\b/i`;
2. rail/branch structure (`│`, `├─`, `└─`, `+-`, `|`);
3. a progress meter (`[░…]`, `[##…]`, `%`);
4. a summary line matching `/\bPROGRESS\b/` or a `done|pending|running|blocked` count.

Content-only: a non-PM workflow graph matches signals 2–4; a PM-named file that is not
graph-shaped does not.

### Verification evidence

Discovery records, per assistant-message link occurrence:

- `digest` — a 64-hex token in the target filename;
- `fingerprint` — a `Fingerprint: sha256:<hex>` line that is the link's own line or the next
  non-empty line **in the same assistant message**;
- `ordinal` — that occurrence's ordinal, carried so the daemon, live, and snapshot aggregates
  merge losslessly;
- all three only for assistant messages, never for tool, bash, custom, or system text.

The link's single `verification` field is the evidence of the **highest-ordinal occurrence that
carries evidence**, identified by `verification.ordinal`. An occurrence without evidence never
clears it, a newer occurrence with different evidence replaces it, and the byte comparison runs
against that strongest, newest record.

`verified` is reported only when `sha256(read bytes) === verification.digest` and, when a
fingerprint was recorded, the filename's second 64-hex token equals it. Otherwise the drawer
reports “linked artifact” with the computed digest. It never claims the graph is correct or
current.

## Concurrency and staleness

- Every operation carries `(machineId, sessionId, branchEpoch, operationRevision)` and an
  `AbortController`.
- `selected`, `deselected`, `branchReplaced`, machine change, and reconnect abort in-flight work.
- A completion publishes only when all identity fields still match; otherwise it is discarded
  with no snapshot change and no cache write.
- `read`/`probe` validate the link's `sessionId` and `branchEpoch` against the current snapshot.

## Error taxonomy (user-facing)

| Code | Shown as |
| --- | --- |
| `denied` | "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access." |
| `not-found` | "The linked file no longer exists at `<path>`." |
| `session-mismatch` | "This link belongs to a session that is no longer selected." |
| `unsupported` | "This target cannot be displayed as a text graph." |
| `too-large` | "The linked file is larger than the 2 MiB readable limit." |
| `malformed` | "The link is not a valid file or URL target." |
| `network` / `cors` | "The browser could not fetch this URL (network/CORS)." |
| `status` | "The URL answered `<status>`." |
| `unavailable` | "The session or file service is unavailable." |
| `stale` | suppressed; the current selection renders instead |

## Documentation

- `docs/plugins.md`: new `### Reading links from the selected session` and
  `### Reading linked artifacts` sections — capability detection, stable service identity,
  subscribe/unsubscribe lifecycle, snapshot statuses and `incompleteReason`, link identity and
  ordinal shape, `probe` vs `read`, verification evidence, local/remote access,
  `pathAccess.allowedPaths`, HTTP/CORS/cache limits, 2 MiB limit, nested deployments, refresh.
  Add `session-graph` to the built-in plugin list.
- `docs/navigation-panel.md`: one short “Progress graph” paragraph covering states, the
  external-path remedy, and refresh.
- `plugin-api.d.ts` stays the committed stub; the built declaration is generated, never edited.

## Testing strategy

1. `sessionLinks.extract.test.ts` — Markdown/angle brackets/encoded/spaces, `file://localhost`,
   non-local file hosts, unsupported schemes, images, code spans, invalid percent escapes,
   multi-byte escapes, balanced/unbalanced parentheses, drive paths, `~`, relative paths,
   trailing punctuation, part/match caps.
2. `sessionLinks.projection.test.ts` — raw `toolResult` (string and array content),
   `bashExecution` with `fullOutputPath`, `custom` display entries, compaction, branch summary,
   assistant string content, thinking exclusion, `details` exclusion; restored and live
   projections agree; chunked tool/shell units publish only on completion; a `tool.end` plus its
   `toolResult` message yields **one** occurrence; a shell command whose only link is in the
   command text (empty output) is found at `shell.end`.
3. `sessionLinks.test.ts` (daemon service) — full-branch extraction, links before the first page,
   reverse scan and every bound, reverse-scan duplicate accumulation (`.txt` newest wins over an
   older citation), canonical-target identity, dedupe/occurrence/tuple ordering, seq/readRevision,
   truncation, abort mid-scan.
4. `sessionLinksRoutes.test.ts` — contract shape, cwd hint required, prefix id rejected, unknown
   session, the cancellable-read predicate for the list, `/links`, and `/locator`, and the
   existing negative controls that must stay non-cancellable.
5. `sessionArtifactRoutes.test.ts` — locator-first identity with the cwd hint, prefix/mismatched
   id rejected with no file read, allowed external path, denied outside policy, traversal,
   request-path NUL vs file-byte NUL, binary, invalid UTF-8, extensionless UTF-8 accepted,
   oversize (full read) vs truncated prefix (probe), exact-byte SHA-256 and `size`, local alias,
   typed error mapping, nested error parsing.
6. `sessionLinksController.test.ts` — selection switch, machine switch, deselection → idle,
   reconnect epoch, branch replacement (tree navigate/edit-from-here/reload), a completion at or
   below the transcript join watermark still observed once, `session.subscribed` rescan closing
   the pre-subscription gap, join-collector overflow → journal discard + `incomplete` + rescan,
   delayed scan vs live event (a `liveSeq > S` repeat is added and re-based so the newer
   occurrence ranks first), **a live `tool.end` already represented in the snapshot is replaced,
   not summed (one occurrence)**, a `liveSeq > S` completion published during the scan is added
   once, `resyncRequired` → journal discard + rescan, journal overflow → incomplete + rescan,
   late-result suppression, refresh.
7. `linkedGraph.test.ts` — >12 newer non-graph links, extensionless/non-PM graph, URL-linked
   graph, repeated citations, terminal newer-failure, newer probe-failure banner,
   older-succeeds-before-newer-fails, probe/read budgets, refresh with unchanged size/mtime and
   `no-store`, PM full-render and citation fixtures, per-occurrence verification merge (assistant
   evidence at a high ordinal followed by an evidence-free tool citation, and the reverse), an
   aggregate-merge case where the retained evidence ordinal differs while every other aggregate
   field is identical, and a verification matrix (filename digest only, adjacent fingerprint
   agree/disagree, non-adjacent fingerprint, wrong bytes, malformed tokens).
8. `pi-webui-plugin.test.ts` — rail visibility, subscription lifecycle, states, rail layout,
   copy/refresh/open actions, no PM dependency.
9. Contract tests — federated registration for `/session-artifacts`, `/sessions/:id/links`, and
   `/sessions/:id/locator`; remote proxy forwarding; plugin-api declaration parity; docs mention
   of every capability field and the `session-graph` plugin id.

## Risks and decisions

- **B costs graph width.** Accepted; mitigated by the scroll affordance and responsive stack.
- **Whole-branch scanning cost.** Reverse scan with byte/time bounds, tuple ordinals, and dedupe.
- **HTTP(S) cannot be proxied without trust decisions.** Browser limits and cache policy are
  reported, never papered over.
- **Session daemon changes** (`/links`, `/locator`, cancellation predicate) require a manual
  `pi-webui-sessiond.service` restart; everything else stays on the autoreloading web/UI path.
