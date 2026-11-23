# Activity Rail linked-graph specification

## 1. Summary and scope

Add one additive `apiVersion: 1` plugin capability that discovers file and HTTP(S) targets written in the selected session, reads authorized local artifacts through the owning PI WEBUI machine, and exposes one host-owned `PluginSessionLinks` service to every Activity Rail context. Ship the bundled `session-graph` plugin as the first consumer. It displays the newest text document that satisfies the content classifier and treats the PM progress graph as a fixture and compatibility example.

The implementation covers the following boundaries.

- Pure text projection, link recognition, canonical target identity, and verification-evidence extraction in `src/shared/sessionLinks.ts`.
- Full-branch daemon indexing with a sequence watermark, read revision, bounded scan, deduplication, and an exact session locator.
- A gateway artifact route that performs locator-first identity resolution before applying the existing workspace and external-path policy.
- A single client controller fed by the existing selected-session socket path.
- Browser-only HTTP(S) reads with explicit scheme, redirect, content-type, deadline, byte, UTF-8, and cache rules.
- A bundled custom-element Activity Rail surface and its documentation.

The following are explicit non-goals from the approved design.

- The plugin has no PM integration. It does not import PM code, read PM private state, require a PM custom entry, or assume PM filenames, directories, or protocols.
- The server never fetches HTTP(S) resources for the plugin. Browser reads remain subject to browser networking and CORS.
- The change does not touch the PM skill repository, installed global packages, or generated `dist/` output.
- Existing chat transcript link behavior does not change. Discovery uses a bash projection made from fields present in both restored and live shapes, giving restored and live discovery text parity while transcript renderers retain their existing notes.
- The feature does not open a second WebSocket per session and does not create a second session state owner.

## 2. Public plugin API additions

Add the following declarations to `src/plugin-api.ts`. Add the same declarations to `src/client/src/plugins/types.ts`. The public file and the client mirror use the same field names, optionality, literal unions, comments, and method signatures below. Their existing imports and existing surrounding declarations remain appropriate to their respective files.

```ts
export interface PluginHostCapabilities {
  activityRailItems?: true;
  /** Host forwards the selected session's extension entries to `PluginRuntimeState`. */
  sessionExtensionEntries?: true;
  /** Present and true when the host provides `PluginRuntimeContext.sessionLinks`. */
  sessionLinks?: true;
}
```

Extend the existing `PluginRuntimeContext` interface with this optional member. Do not change any existing member.

```ts
export interface PluginRuntimeContext {
  // all existing members remain unchanged
  sessionLinks?: PluginSessionLinks;
}
```

The following declarations are new and are exported from both files.

```ts
export type SessionLinkOrdinal = {
  readonly message: number;
  readonly part: number;
  readonly match: number;
};

export interface PluginSessionLinkSnapshot {
  status: "idle" | "loading" | "ready" | "error" | "incomplete";
  machineId: string;
  sessionId: string;
  sessionCwd: string;
  messageCount: number;
  branchEpoch: number;
  revision: number;
  links: readonly PluginSessionLink[];
  truncated: boolean;
  incompleteReason?: "scan-budget" | "journal-overflow" | "probe-budget" | "read-budget";
  error?: string;
}

export interface PluginSessionLink {
  id: string;
  target: string;
  label?: string;
  kind: "file" | "url";
  occurrences: number;
  firstOrdinal: SessionLinkOrdinal;
  lastOrdinal: SessionLinkOrdinal;
  sessionId: string;
  branchEpoch: number;
  pending?: true;
  liveSeq?: number;
  source: { kind: "assistant" | "tool" | "bash" | "custom" | "system"; toolName?: string };
  verification?: {
    digest: string;
    fingerprint?: string;
    ordinal: SessionLinkOrdinal;
  };
}

export interface PluginSessionProbeResult {
  ok: boolean;
  link: PluginSessionLink;
  text: string;
  bytes: number;
  truncated: boolean;
  mediaType?: string;
  error?: {
    code: PluginSessionArtifactErrorCode;
    message: string;
    status?: number;
  };
}

export type PluginSessionArtifactErrorCode =
  | "denied"
  | "not-found"
  | "unsupported"
  | "too-large"
  | "malformed"
  | "network"
  | "cors"
  | "status"
  | "stale"
  | "session-mismatch"
  | "unavailable";

export type PluginSessionArtifactResult =
  | {
      ok: true;
      link: PluginSessionLink;
      text: string;
      size: number;
      sha256: string;
      modifiedAt?: string;
      mediaType?: string;
      fetchedAt: string;
    }
  | {
      ok: false;
      link: PluginSessionLink;
      error: {
        code: PluginSessionArtifactErrorCode;
        message: string;
        status?: number;
      };
    };

export interface PluginSessionLinks {
  snapshot(): PluginSessionLinkSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  probe(
    link: PluginSessionLink,
    options?: { maxBytes?: number; signal?: AbortSignal },
  ): Promise<PluginSessionProbeResult>;
  read(
    link: PluginSessionLink,
    options?: { bypassCache?: boolean; signal?: AbortSignal },
  ): Promise<PluginSessionArtifactResult>;
}
```

`ActivityRailContext` is unchanged in both declarations and must remain exactly this shape.

```ts
export interface ActivityRailContext extends PluginRuntimeContext {
  machine: PluginMachine;
  workspaceScope?: ActivityRailWorkspaceScope;
  host: ActivityRailHost;
}
```

The public API comments must preserve these semantic contracts. `snapshot()` returns the same frozen object identity until a new revision is published. `subscribe()` runs listeners after the new snapshot is stored. `refresh()` resolves only after the authoritative daemon response has been merged. `probe()` may return a truncated successful prefix. `read()` never returns a successful truncated artifact. A link with a session identity or branch epoch different from the current snapshot returns `stale` without reading the target.

The activation advertisement in `src/client/src/plugins/registry.ts` changes exactly as follows.

```ts
capabilities: {
  activityRailItems: true,
  sessionExtensionEntries: true,
  sessionLinks: true,
},
```

The host must put the one `SessionLinksController` instance on the runtime context as `sessionLinks`. `installPluginRuntimeScope()` and `installActivityRailScope()` must preserve the same object reference. The context must not create one service per plugin, contribution, render call, or machine.

`plugin-api.d.ts` remains the committed stub containing only its existing re-export.

```ts
export * from "./dist/plugin-api.js";
```

The generated declaration must contain the additions after the normal build. The stub itself is not edited. A declaration-parity test must compare the public source declarations and client mirror declarations for every new field and type, including optionality and literal unions.

## 3. Shared recognition and projection module

Create `src/shared/sessionLinks.ts`. The module is pure and has no filesystem, network, DOM, PM, or server imports. It may import `SessionUiEvent` from `src/shared/apiTypes.ts`.

Export these helper types and functions.

```ts
export type SessionLinkKind = "file" | "url";

export interface SessionLinkSource {
  kind: "assistant" | "tool" | "bash" | "custom" | "system";
}

export interface SessionLinkVisiblePart {
  text: string;
  source: SessionLinkSource;
  toolName?: string;
}

export interface RawLinkMatch {
  target: string;
  label?: string;
  kind: SessionLinkKind;
  start: number;
  end: number;
}

export interface CanonicalSessionLinkTarget {
  kind: SessionLinkKind;
  target: string;
  path: string;
  fragment?: string;
  identity: string;
}

export interface SessionLinkShellAccumulator {
  command: string;
  excludeFromContext: boolean;
  chunks: string[];
}

export interface SessionLinkLiveAccumulator {
  assistantMessage?: unknown;
  shell?: SessionLinkShellAccumulator;
}

export function projectVisibleParts(rawMessage: unknown): readonly { text: string; source: SessionLinkSource; toolName?: string }[];

export function projectVisibleText(rawMessage: unknown): string;

export function projectLiveVisibleParts(
  event: SessionUiEvent,
  accumulator: SessionLinkLiveAccumulator,
): readonly { text: string; source: SessionLinkSource; toolName?: string }[] | undefined;

export function projectLiveEvent(
  event: SessionUiEvent,
  accumulator: SessionLinkLiveAccumulator,
): { completedText: string; ordinalUnit: string } | undefined;

export function extractSessionLinks(textBlock: string): RawLinkMatch[];

export function canonicalSessionLinkTarget(raw: string): CanonicalSessionLinkTarget | undefined;
```

`projectVisibleParts()` is the source of truth for stored-message projection. It returns one part per visible text unit, preserving the source kind and optional `toolName`. `projectVisibleText()` is exactly `projectVisibleParts(rawMessage).map((part) => part.text).join("\n")`. The daemon scans the returned parts directly, so `part` ordinals identify the original visible-part boundary. `projectLiveVisibleParts()` returns the same part shape for a completed live unit, and `projectLiveEvent()` delegates to it and joins those parts into `completedText`. Live source and `toolName` metadata therefore use the same shared representation as restored history. The live scanner also applies the shared assistant verification-evidence rules to completed assistant parts.

| Raw shape | Visible projection and source |
| --- | --- |
| `role: "assistant"`, `content` array | Include only entries whose `type` is `"text"`, in stored order. Use each entry's `text`. Ignore `thinking`, signatures, tool calls, images, and all other fields. Source is `assistant`. |
| `role: "assistant"`, `content` string | The string. Source is `assistant`. |
| `role: "toolResult"`, `content` array | Include only `type: "text"` entries in order. Ignore `details`, previews, signatures, and non-text parts. Source is `tool`, with `toolName` when it is a non-empty string. |
| `role: "toolResult"`, `content` string | The string. Source is `tool`, with `toolName` when present. |
| `role: "bashExecution"` | Use the canonical discovery projection of the shared fields `excludeFromContext`, `command`, `output`, `exitCode`, `cancelled`, `truncated`, and `fullOutputPath`. Source is `bash`. |
| `role: "custom"` | Use text parts or the string content. Source is `custom`. The history builder supplies only display custom entries. |
| `role: "system"`, `source: "compaction"` | The summary content. Source is `system`. |
| `role: "system"`, `source: "branch_summary"` | The summary content. Source is `system`. |
| Any other role or malformed value | The empty string. |

Tool `details` never become projected text. A `toolResult` with an array content value whose text part is empty contributes no part.

The canonical discovery projection is the intersection of the fields available in restored `bashExecution` records and live `shell.end` events. Its exact components are these.

1. Start with `excluded from context\n\n` when `excludeFromContext === true`, then append `$ ${command}`.
2. Append a blank line and `output` when the output is present and non-empty.
3. Append `exit ${exitCode}` when `exitCode !== null && exitCode !== undefined`.
4. Append `cancelled` when `cancelled === true`.
5. Append `output truncated` when `truncated === true`.
6. Append `full output: ${fullOutputPath}` when `fullOutputPath` is a non-empty string.

Each component is separated from the preceding component by `\n\n`. The discovery projection omits the render-only notes `(no output)` and `Bash command failed[: output]`. `isError` exists on the live shell event but cannot be reproduced from restored history, so it is excluded from discovery. `chatMessages.normalizeBashExecution()` and `shellMessages.finalizeShellMessage()` remain unchanged and continue to render their existing notes. A shell command remains discoverable when output is empty because the command is part of the completed text.

`projectLiveEvent()` uses one accumulator for the current assistant message and one shell buffer. It has no tool buffer: `tool.end` carries its own `toolName` and full `text`. Its exact event table is as follows.

| Event | Accumulator action | Return value |
| --- | --- | --- |
| `message.append` | Replace the assistant message with the event's full message. Ignore the event when the message role is `toolResult`. | `projectLiveVisibleParts()` returns visible parts with source `assistant`; `projectLiveEvent()` returns their joined text and `ordinalUnit: "message"` when non-empty. |
| `message.end` | Replace the assistant message with the final full message. Ignore a `toolResult`. | `projectLiveVisibleParts()` returns visible parts with source `assistant`; `projectLiveEvent()` returns their joined text and `ordinalUnit: "message"` when non-empty. |
| `tool.start` | Not an observer event; no buffer is created. | `undefined`. |
| `tool.update` | Not an observer event; partial tool text is never scanned. | `undefined`. |
| `tool.end` | Use the event's own `toolName` and full `text` directly; nothing is stored or deleted. | `projectLiveVisibleParts()` returns one part with source `tool` and the event's `toolName`; `projectLiveEvent()` returns its text and `ordinalUnit: "tool:${toolCallId}"`. |
| `shell.start` | Replace the shell buffer with the command and exclusion flag. | `undefined`. |
| `shell.chunk` | Append the chunk to the shell buffer. | `undefined`. |
| `shell.end` | Finalize the current shell buffer with the discovery fields `output`, `exitCode`, `cancelled`, `truncated`, and `fullOutputPath`, then clear it. | `projectLiveVisibleParts()` returns the canonical discovery projection as parts with source `bash`; `projectLiveEvent()` returns the joined text and `ordinalUnit: "shell"`. The live-only `isError` field does not change discovery text. |
| Any other event | Do nothing. | `undefined`. |

The live path scans `tool.end` only for tool output. A `toolResult` in `message.append` or `message.end` is ignored live. Restored history scans the stored `toolResult` once. This is required because the daemon emits both representations and the transcript reconciles them by `toolCallId`. Completed live assistant parts use the same line-based digest and adjacent-fingerprint extraction as restored assistant messages, so live verification evidence carries the same occurrence ordinal and source rules.

Recognition accepts these forms.

- Markdown inline links `[label](destination)` and images `![label](destination)`.
- Angle-bracket Markdown destinations, including spaces inside `<...>`.
- Autolinks `<http://...>`, `<https://...>`, and local `<file://...>` targets.
- `http:` and `https:` URLs in bare text.
- `file:` URLs with an empty host or the host `localhost`.
- POSIX absolute paths, `~/` paths, Windows drive paths such as `C:/work/a.txt` and `C:\\work\\a.txt`, and relative paths.
- A relative path is eligible only when it has a filename extension or a terminal numeric line suffix. A terminal `:123` suffix, and a terminal `:123:45` suffix, is metadata and is removed from the file target before canonicalization. The drive-letter colon is never treated as line metadata.

The scanner is one pass over each text part. After removing a terminal `:line` or `:line:column` suffix from a local-path candidate, a relative path is eligible when it matches `^(?:\.\.?/)?(?:[^/\s]+/)*[^/\s]+\.[A-Za-z0-9][A-Za-z0-9._-]*$` or when the original candidate matches the same path form followed by `:\d+(?::\d+)?$`. POSIX absolute paths match `^/(?!/)[^\s<>]+$`, drive paths match `^[A-Za-z]:[\\/][^\s<>]+$`, and `~` paths match `^~(?:[\\/]|$)[^\s<>]*$`. HTTP(S) candidates begin with `http://` or `https://` and continue to the next whitespace or angle bracket. `file:` candidates begin with `file://` and are validated by `canonicalSessionLinkTarget()`. The scanner validates bare candidate syntax before percent decoding. An angle-delimited Markdown destination is already bounded and permits whitespace, so whitespace inside that destination remains part of its path. The scanner decodes percent escapes exactly once and emits the decoded destination. A decoded literal `#` in a file pathname is represented as `\#` inside `target`; a decoded literal `?` in a `file:` pathname is represented as `\?`. These escapes preserve pathname identity alongside an unescaped display fragment or file-URL query. `RawLinkMatch`, `SessionLinkRecord`, and `PluginSessionLink` carry that identity entirely in `target`. `canonicalSessionLinkTarget(raw)` consumes the escapes while computing the filesystem path and never percent-decodes again. A candidate is decoded only when every percent run round-trips to the same valid UTF-8 bytes. A malformed escape, invalid UTF-8 sequence, or non-round-tripping escape leaves the complete original candidate unchanged. `file:///tmp/a%2520b.txt` therefore yields the decoded destination `file:///tmp/a%20b.txt` and the canonical read path `/tmp/a%20b.txt`. `file:///tmp/a%23b.txt` yields target `file:///tmp/a\#b.txt` and path `/tmp/a#b.txt`, while `file:///tmp/a%2523b.txt` yields target `file:///tmp/a%23b.txt` and path `/tmp/a%23b.txt`.

Markdown angle destinations are scanned as one candidate and may contain spaces. Bare candidates end at whitespace or a Markdown delimiter. Bare URLs have trailing sentence punctuation `.,;:!?` removed. Closing `)` characters are removed only while they are unbalanced relative to opening parentheses in the candidate. Balanced closing parentheses remain. The same punctuation rule applies to bare file paths at the text boundary. Percent-encoded punctuation is decoded as part of the one decoding pass and is not trimmed afterward.

Code-fence bodies are scanned. A fence opening line's language tag is not scanned. The opening and closing fence markers themselves are not scanned. Inline code spans are scanned as text. A candidate inside a code span or fenced body is therefore discovered when it satisfies the same grammar.

`extractSessionLinks()` returns matches in source order. It retains at most 1,000 matches from one text block. The daemon treats each visible text part as one part and retains at most 1,000 visible parts from one message. A retained match's zero-based `match` is its position within that part. The daemon's `part` is the zero-based visible-part position. No ordinal component reaches 1,000, so tuple arithmetic cannot collide.

`canonicalSessionLinkTarget()` returns `undefined` for an unsupported scheme, a malformed URL, a non-local `file:` host, or an empty target. Its algorithm is fixed.

- For `http:` and `https:`, construct `new URL(raw)`, require the final protocol to be `http:` or `https:`, and serialize with `.href`. URL serialization lowercases the scheme and removes default ports. The fragment is excluded from `path` and `identity` and remains in `target`.
- For `file:`, accept only an empty hostname or `localhost`, reject credentials and a non-default port, split unescaped `?` and `#` delimiters, consume pathname `\#` and `\?` escapes, convert separators to `/`, and treat the already-decoded result as an absolute file path. The fragment is kept for display and excluded from the identity.
- For an absolute path, `~` path, or relative path input, split an unescaped `#fragment` from the display target and consume pathname `\#` escapes before path normalization. Convert `\\` to `/`, collapse duplicate separators, remove `.` segments, retain `..` segments for the server authorization boundary, and remove a trailing slash except for a root. The resulting `path` has no fragment. A drive letter is uppercased only in the comparison path used by `identity`.
- For `~` and relative paths, apply the same separator and dot-segment normalization while keeping the path relative to the session cwd. Do not rewrite it to an absolute path during recognition or deduplication.
- The identity key is `kind + "\u0000" + path-without-fragment`. At runtime this string contains exactly one NUL code unit between the kind and the normalized path. Links whose only difference is a fragment have one identity. The display `target` keeps the fragment.

## 4. Daemon link index

Add these shared wire types to `src/shared/apiTypes.ts`. `SessionLinkRecord` is the daemon form of a public link and has no live-only fields or client-owned `branchEpoch`; the controller stamps the current branch epoch when it maps each authoritative record into a public link.

```ts
export interface SessionLinkRecord {
  id: string;
  target: string;
  label?: string;
  kind: "file" | "url";
  occurrences: number;
  firstOrdinal: { message: number; part: number; match: number };
  lastOrdinal: { message: number; part: number; match: number };
  sessionId: string;
  source: { kind: "assistant" | "tool" | "bash" | "custom" | "system"; toolName?: string };
  verification?: {
    digest: string;
    fingerprint?: string;
    ordinal: { message: number; part: number; match: number };
  };
}

export interface SessionLinksResponse {
  contractVersion: 1;
  sessionId: string;
  cwd: string;
  seq: number;
  readRevision: number;
  messageCount: number;
  links: SessionLinkRecord[];
  truncated: boolean;
  oldestScannedIndex: number;
}

export interface SessionLocatorResponse {
  contractVersion: 1;
  sessionId: string;
  cwd: string;
}
```

The daemon route is `GET /sessions/:sessionId/links?cwd=<hint>`. The request requires exactly one non-empty `cwd` query value. The route normalizes it with the existing `normalizeRequestCwd()`. The hint selects the session store and never authorizes an artifact read. The route rejects a resolved full session id that is not byte-equal to the requested `sessionId`. A prefix request is therefore rejected with `session-mismatch`, even though the existing session lookup accepts prefixes for legacy routes.

The response has exactly the nine fields in `SessionLinksResponse`. `contractVersion` is `1`. `sessionId` is the resolved full id. `cwd` is the canonical daemon cwd. `seq` is the last `SessionEventHub` sequence stamped for that session. `readRevision` increases for every link read for the lifetime of the service. `messageCount` is the length of the complete `historyMessages(session)` result. `links` is oldest-first by `lastOrdinal`. `truncated` reports any scan omission. `oldestScannedIndex` is the smallest zero-based message index inspected, or `-1` when the branch has no messages.

Add `sessionLinks(ref: SessionRouteLookup, signal?: AbortSignal): Promise<SessionLinksResponse>` to `SessionRouteService`. Add `sessionLocator(ref: SessionRouteLookup): Promise<SessionLocatorResponse>` in the same interface. `PiSessionService` implements both methods. Existing `SessionRouteService` test doubles must add both methods.

`PiSessionService.sessionLinks()` performs these steps.

1. Call the existing `getOrOpen(ref)` and compare `session.sessionId` with `ref.id` byte-for-byte. Throw a typed session-mismatch error on a difference.
2. In one synchronous tick, read `const seq = this.events.currentSeq(session.sessionId)`, increment the link read revision, and call `historyMessages(session)`. There is no `await` between the watermark read and the branch capture.
3. Set `messageCount` to the full history length and scan the array from `messageCount - 1` down to `0`. The message ordinal is the original zero-based array index, where zero is the oldest history message.
4. For each raw message, call `projectVisibleParts(rawMessage)` and scan each returned part with `extractSessionLinks(part.text)`. Assign `{ message: messageIndex, part: partIndex, match: matchIndex }` before deduplication. Copy `part.source` and its optional `toolName` to the occurrence so source and tool identity are preserved without reimplementing projection in the daemon.
5. For assistant occurrences only, inspect the target basename for 64-hex tokens. The digest is the last 64-hex token. Inspect the link's own line and then the next non-empty line in the same assistant message for the exact case-insensitive form `Fingerprint: sha256:<64 hex>`. Store the lowercase fingerprint when present. Tool, bash, custom, and system occurrences never create verification evidence.
6. Canonicalize every target and deduplicate by `identity`. A new row has `occurrences: 1`, equal first and last ordinals, its occurrence source, and its occurrence evidence if any. On a duplicate, add one occurrence, take the minimum first ordinal and maximum last ordinal, and replace label and source only when the candidate ordinal is greater than the retained last ordinal. Merge verification separately by verification ordinal. A candidate without evidence never clears evidence. A candidate with evidence replaces the retained evidence only when its recorded ordinal is greater.
7. Because the scan is newest-first, the first occurrence supplies the newest label and source. An older duplicate can still lower `firstOrdinal` and increase `occurrences`, but it cannot demote the newest source or label.
8. Retain at most 400 distinct rows. On the first 401st distinct identity, set `truncated: true`, record the current message as `oldestScannedIndex`, and stop scanning older messages. Older duplicates are not scanned after the stop.
9. Measure projected text bytes with UTF-8 bytes. A message contributes at most 256 KiB. If its projected text exceeds the limit, scan only the longest complete UTF-8 prefix within the limit, set `truncated: true`, and continue to older messages unless another bound stops the scan. The total projected byte budget is 64 MiB. If the next message would exceed the remaining budget, scan only the remaining complete UTF-8 prefix, set `truncated: true`, and stop.
10. Use a 60-second wall deadline captured before scanning. Check the deadline and `signal.aborted` before each message and between visible parts. A deadline trip sets `truncated: true` and stops. An abort throws the operation's abort reason and produces no response body.
11. Enforce the 1,000-part and 1,000-match caps described in section 3. A cap that omits projected text or matches sets `truncated: true`. The ordinal values of retained matches remain below 1,000.
12. Sort retained rows by `lastOrdinal` ascending, then `id` ascending. Return the response with the captured `seq` and incremented `readRevision`.

`sessionLocator()` uses the same lookup and exact-id comparison but does not scan history. It returns the resolved full session id and `session.sessionManager.getCwd()` as `cwd`. It does not treat the request's cwd hint as the returned root.

Register both routes in `registerSessionRoutes(app, sessions, eventHub, prefix = "")`. The links handler creates a reply-disconnect scope, passes its signal to `sessions.sessionLinks`, maps malformed input to 400, missing sessions to 404, session mismatch to 409, and daemon failures to 500, then disposes the scope. The locator handler validates the same cwd hint and maps not-found to 404 and session mismatch to 409. The JSON error body is `{ error: { code, message } }` for these two new routes.

Add these exact entries to `FEDERATED_HTTP_ROUTES` in `src/shared/federatedRoutes.ts`.

```ts
{ method: "GET", path: "/sessions/:sessionId/links" },
{ method: "GET", path: "/sessions/:sessionId/locator" },
```

The session daemon registers the routes through its existing `registerSessionRoutes()` call. The gateway's `registerSessionProxyRoutes()` forwards both paths. Its cancellable-read predicate becomes a typed route set that accepts the session list, `/sessions/:sessionId/links`, and `/sessions/:sessionId/locator` under every registered session-proxy prefix. It passes the reply-owned abort signal to the daemon request. It does not cancel mutations or unrelated daemon GETs.

## 5. Daemon locator

The route is `GET /sessions/:sessionId/locator?cwd=<hint>`, with exactly one non-empty cwd query value and the same `normalizeRequestCwd()` boundary as the link route. The response is exactly this JSON shape.

```json
{
  "contractVersion": 1,
  "sessionId": "full-session-id",
  "cwd": "/canonical/session/root"
}
```

The route resolves the session through the existing lookup, then requires exact equality between the resolved full id and the path parameter. A missing session returns `{ "error": { "code": "not-found", "message": "The session was not found." } }` with HTTP 404. A prefix or other id mismatch returns `{ "error": { "code": "session-mismatch", "message": "The requested session identity did not match." } }` with HTTP 409. A malformed cwd returns HTTP 400 with code `malformed`. An unexpected daemon failure returns HTTP 500 with code `unavailable` and the safe message `The session or file service is unavailable.`

Register the route in the daemon route table, the gateway session proxy, the federated route list, and the cancellable-read predicate. The app artifact route must call this route before it calls `pathAccessForCwd()` or any filesystem reader.

## 6. App artifact route

Create the app-side artifact route module and register `GET /session-artifacts/:sessionId?cwd=&path=&mode=&maxBytes=` from `src/server/app.ts` for both prefixes `/api` and `/api/machines/local`. `mode` is `read` (default) or `probe`. The route is `${prefix}/session-artifacts/:sessionId`, so the two local URLs are `/api/session-artifacts/:sessionId` and `/api/machines/local/session-artifacts/:sessionId`. Add `/session-artifacts/:sessionId` to `FEDERATED_HTTP_ROUTES` so a remote selected machine is served by its own gateway.

The request query has exactly `cwd`, `path`, and optional `mode` and `maxBytes`. Each field occurs at most once. `mode` is optional and defaults to `read`. `cwd` is a non-empty absolute lookup hint normalized with `normalizeRequestCwd()`. `path` is a non-empty string with no NUL byte. `mode=read` forbids `maxBytes`. `mode=probe` requires `maxBytes` as an integer from 1 through 2 MiB, matching the approved public range. An empty value, duplicate value, unknown query field, non-integer, out-of-range number, `maxBytes` with `mode=read`, missing `maxBytes` with `mode=probe`, malformed session id, or NUL in the request path returns `malformed` with HTTP 400. The route uses the existing session id and cwd bounds of 512 and 32 KiB respectively.

The route is locator-first.

1. Create a `ReplyDisconnectScope` with `createReplyDisconnectScope(reply)`.
2. Ask the owning daemon for `/sessions/${encodeURIComponent(sessionId)}/locator?cwd=${URLSearchParams}` using the scope signal.
3. Require a successful typed locator response and exact equality between the request id and locator `sessionId`. The locator's `cwd` becomes the only root used below.
4. Call `pathAccessForCwd(locator.cwd, projects, workspaces, config)`. Never compute access from the untrusted cwd hint.
5. Select `readExactSessionArtifact(locator.cwd, path, pathAccess, disconnect.signal)` when `mode=read`. Select `readSessionArtifactPrefix(locator.cwd, path, pathAccess, maxBytes, disconnect.signal)` when `mode=probe`.
6. Return JSON and dispose the disconnect scope. An `AbortedError` from the locator or reader is handled as request cancellation and produces no response. Other failures use the mapping below.

The exact response type is this.

```ts
export interface SessionArtifactResponse {
  path: string;
  content: string;
  size: number;
  modifiedAt: string;
  sha256: string;
  mediaType?: string;
  truncated: boolean;
}

export interface SessionArtifactErrorResponse {
  error: {
    code: "denied" | "not-found" | "unsupported" | "too-large" | "malformed" | "session-mismatch" | "unavailable";
    message: string;
    status?: number;
  };
}
```

Implement these reader signatures in the new artifact reader module.

```ts
export class AbortedError extends Error {
  constructor() {
    super("The artifact read was aborted");
    this.name = "AbortedError";
  }
}

export async function readExactSessionArtifact(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
  signal?: AbortSignal,
): Promise<SessionArtifactResponse>;

export async function readSessionArtifactPrefix(
  cwd: string,
  path: string,
  pathAccess: PiWebUiPathAccessConfig | undefined,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<SessionArtifactResponse>;
```

In both functions the second parameter is `path: string` and the third is `pathAccess: PiWebUiPathAccessConfig | undefined`. The implementation resolves with `resolveWorkspacePathAccessTarget()`, rejects directories and other non-regular files, stats before reading, and hashes the exact bytes returned. A full read rejects a file above 2 MiB before reading it. A prefix read reads at most `maxBytes` bytes and sets `truncated: true` when the stat size is greater than `maxBytes`. `size` and `sha256` cover the bytes actually returned. The full reader always returns `truncated: false`.

Both readers call `throwIfArtifactReadAborted(signal)` before path resolution, after `stat`, before opening the file, after `open`, before and after each asynchronous read, before UTF-8 decoding, and before hashing. `throwIfArtifactReadAborted()` throws the typed `AbortedError` whenever `signal.aborted` is true. The route catches `AbortedError` before ordinary error mapping and sends no response. The reader closes an opened handle in its normal `finally` path even when the signal aborts during a read.

Text acceptance is byte-based. Reject any NUL byte and any invalid UTF-8 sequence with `unsupported`. Accept extensionless UTF-8 files. A `.txt` file containing NUL bytes is still unsupported. Decode with a fatal UTF-8 decoder. A leading UTF-8 BOM is accepted. The BOM bytes remain in the hashed byte sequence and in `size`. `mediaType` is display metadata derived from the name and content, with `text/markdown` for Markdown names, `application/json` for JSON names, and `text/plain` for other accepted text. It never gates acceptance.

Map failures exactly as follows. The server message column contains terse, path-safe response text. The controller/plugin renders the capability-facing message table in section 7 from the returned code, link target, and status.

| Underlying failure | Code | HTTP | Safe message |
| --- | --- | ---: | --- |
| `PathAccessTargetNotFoundError`, `ENOENT`, or `ENOTDIR` for the target | `not-found` | 404 | `The linked file was not found.` |
| No allowed roots for an absolute path | `denied` | 403 | `PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.` |
| `Absolute paths are not allowed` | `denied` | 403 | Same denial message. |
| `Path is outside allowed paths` | `denied` | 403 | Same denial message. |
| `Path escapes workspace` | `denied` | 403 | Same denial message. |
| `Path traversal is not allowed` | `denied` | 403 | Same denial message. |
| `PathAccessRootError` or config/root canonicalization failure | `unavailable` | 500 | `The session or file service is unavailable.` |
| NUL in request path, empty or duplicate path, malformed id, or malformed query | `malformed` | 400 | `The request is malformed.` |
| Target is not a regular file | `unsupported` | 415 | `This target cannot be displayed as a text graph.` |
| Full-read stat size above 2 MiB | `too-large` | 413 | `The linked file is larger than the 2 MiB readable limit.` |
| NUL in file bytes or invalid UTF-8 | `unsupported` | 415 | `This target cannot be displayed as a text graph.` |
| Locator not-found | `not-found` | 404 | `The session was not found.` |
| Locator prefix or exact-id mismatch | `session-mismatch` | 409 | `This link belongs to a session that is no longer selected.` |
| Daemon, remote gateway, or locator transport failure | `unavailable` | 502 | `The session or file service is unavailable.` |

`PathAccessRootError` must be mapped before inspecting errno. The route must not expose filesystem paths or raw daemon error strings in these bodies. Register the route for both local aliases and include its federated entry. Remote machine proxy registration is generated from `FEDERATED_HTTP_ROUTES`, so the remote path is `/api/machines/<machine-id>/session-artifacts/:sessionId`.

## 7. Client API and URL boundary

Add these unresolved application-relative helpers to `src/client/src/api/urls.ts`.

```ts
export function sessionLinksPath(machineId: string, sessionId: string, cwd: string): string;
export function sessionLocatorPath(machineId: string, sessionId: string, cwd: string): string;
export function sessionArtifactPath(
  machineId: string,
  sessionId: string,
  path: string,
  options?: { cwd: string; mode?: "read" | "probe"; maxBytes?: number },
): string;
```

Each helper returns `api/machines/${encodeURIComponent(machineId)}/...`. Encode `machineId` and `sessionId` as path segments. Put `cwd`, `path`, `mode`, and `maxBytes` in `URLSearchParams`. Do not call `resolveAppUrl()` in any helper. The caller passes the returned reference to `request()` or `requestJson()`, which resolves the application-relative path exactly once. No helper may emit a leading slash. When `sessionArtifactPath()` receives no `options`, it sets the `cwd` query value to `""` and omits `mode` and `maxBytes`; the route treats an empty cwd hint as `malformed` for local reads, so every local caller must provide the session cwd. `mode` defaults to `read`; a `probe` call always sends `mode=probe` and its `maxBytes`.

The file adapter keeps `PluginSessionLink.target` as display and copy data. For every local read it calls `canonicalSessionLinkTarget(link.target)`. An undefined result becomes a capability `malformed` result without a route call. For a defined result it passes `result.kind === "file" ? result.path : link.target` as the `path` argument to `sessionArtifactPath()`. `result.path` has no fragment, so `file://localhost/tmp/a.txt` reads `/tmp/a.txt` and `/tmp/a.txt#section` reads `/tmp/a.txt` while the original `target` remains available for display. The plugin adapter always supplies the snapshot's `sessionCwd` as `options.cwd`. `SessionLinkRecord` and `PluginSessionLink` carry `target` for display and do not substitute it for the canonical read path.

Add typed `sessionsApi.links(session, machineId, signal)` and `sessionsApi.locator(session, machineId, signal)` adapters using the companion helpers. Add the artifact adapter with the same machine and signal ownership. It must use `requestJson()` so the response status and body are both available to the capability parser while the path still crosses the browser URL boundary once.

The capability-facing renderer maps error codes to the approved user messages below. The server keeps response messages terse and path-safe. The controller/plugin applies this table after parsing the nested error body, while preserving the server's code and status for diagnostics.

| Code | Capability-facing message |
| --- | --- |
| `denied` | `PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.` |
| `not-found` | `The linked file no longer exists at <path>.` Replace `<path>` with the link's display target. |
| `session-mismatch` | `This link belongs to a session that is no longer selected.` |
| `unsupported` | `This target cannot be displayed as a text graph.` |
| `too-large` | `The linked file is larger than the 2 MiB readable limit.` |
| `malformed` | `The link is not a valid file or URL target.` |
| `network` | `The browser could not fetch this URL (network or CORS).` |
| `status` | `The URL answered <status>.` Replace `<status>` with the HTTP status. |
| `unavailable` | `The session or file service is unavailable.` |
| `stale` | Suppress the error and render the current selection. |
Add this capability-specific parser to `src/client/src/api/parsers.ts` and export it through the client API module. The controller/plugin renders the approved capability-facing message for the parsed code using the table above.

```ts
  value: unknown,
  link: PluginSessionLink,
  status: number,
): PluginSessionArtifactResult;
```

For a 2xx body, validate `path`, `content`, `size`, `sha256`, `modifiedAt`, and `truncated`. Validate `mediaType` as a string when present and preserve its absence when omitted. Return `{ ok: true, link, text: content, size, sha256, modifiedAt, mediaType, fetchedAt }`, omitting absent `mediaType`, where `fetchedAt` is the current ISO timestamp supplied by the adapter. For a non-2xx body, accept only the nested shape `{ error: { code, message, status? } }` and preserve the nested code and message. Fill `status` from the response status when the body omits it. A plain `{ error: string }`, an unknown code, a malformed success body, an unparsable body, or a transport exception maps to `ok: false` with code `unavailable` and message `The session or file service is unavailable.` The parser never routes a generic `HttpRequestError.statusText` through the capability surface.

## 8. Client `SessionLinksController`

Create one `SessionLinksController` in `src/client/src/controllers/sessionLinksController.ts`. It implements `PluginSessionLinks` and is constructed once by `PiWebUiApp`. Its dependencies are explicit.

```ts
export interface SessionLinksControllerDependencies {
  links(machineId: string, sessionId: string, cwd: string, signal: AbortSignal): Promise<SessionLinksResponse>;
  artifactProbe(link: PluginSessionLink, maxBytes: number, signal?: AbortSignal): Promise<PluginSessionProbeResult>;
  artifactRead(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>;
  urlProbe(link: PluginSessionLink, maxBytes: number, signal?: AbortSignal): Promise<PluginSessionProbeResult>;
  urlRead(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>;
}

export class SessionLinksController implements PluginSessionLinks {
  constructor(dependencies: SessionLinksControllerDependencies);
  snapshot(): PluginSessionLinkSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  probe(link: PluginSessionLink, options?: { maxBytes?: number; signal?: AbortSignal }): Promise<PluginSessionProbeResult>;
  read(link: PluginSessionLink, options?: { bypassCache?: boolean; signal?: AbortSignal }): Promise<PluginSessionArtifactResult>;
}
```

The file and URL adapters use the same `PluginSessionProbeResult` and `PluginSessionArtifactResult` shapes. File probes call the artifact route with `mode=probe` and `maxBytes` defaulting to 8,192. File reads call it with `mode=read` and require `truncated === false`. URL probes and reads use section 10's browser policy.

Add this observer interface to the session controller module exactly.

```ts
export interface SelectedSessionObserver {
  selected(target: { machineId: string; sessionId: string; cwd: string; selectionSeq: number }): void;
  deselected(): void;
  branchReplaced(target: { machineId: string; sessionId: string }): void;
  liveEvent(
    target: { machineId: string; sessionId: string },
    event: SessionUiEvent,
    context: { socketIncarnation: number; seq: number | undefined },
  ): void;
  subscribed(target: { machineId: string; sessionId: string }): void;
  joinOverflow(target: { machineId: string; sessionId: string }): void;
  reconnected(target: { machineId: string; sessionId: string; socketIncarnation: number }): void;
  sessionLinksIncarnation(target: { machineId: string; sessionId: string; socketIncarnation: number }): void;
  discarded(target: { machineId: string; sessionId: string }): void;
}
```

The `SessionSocket` contract and implementation remain unchanged. `connect()` accepts `onReconnect?: () => void` and a separate `onIncarnation?: (socketIncarnation: number) => void`; `onReconnect` receives no argument. `SessionController` records the latest value delivered to its `onIncarnation` callback and uses that recorded value when the no-argument reconnect callback fires. Add `src/client/src/sessionSocket.ts` to the implementation and test scope for signature verification, without changing `SessionSocket`.

Add `selectedSessionObserver?: SelectedSessionObserver` to `SessionControllerDependencies`. The `PiWebUiApp` constructs `SessionLinksController` before constructing `SessionController`, passes it as the observer, and adds the controller reference to `createPluginRuntimeContextForOrigin()` as `sessionLinks`. The same reference flows into `createActivityRailContext()`. One controller reference reaches both runtime and Activity Rail scopes across rerenders and plugin contributions.

The session-controller wiring is exact.

- At the beginning of a daemon-backed `selectSession()` operation, after incrementing `selectionSeq` and before opening the socket or issuing reads, call `selected({ machineId, sessionId, cwd, selectionSeq })`. `selected` increments `branchEpoch`, aborts every feature operation for the prior identity or generation, publishes `status: "loading"` with the previous links cleared, and starts the authoritative daemon read. A pending client-start row has no daemon identity and leaves the links service idle.
- `clearActiveSession()` calls `deselected()` after aborting selection work and clearing the active state. `deselected` aborts the link index, probe, artifact read, graph resolver, and cache work before publishing the idle snapshot. The idle snapshot is published with empty machine and session ids, empty cwd, branch epoch zero, empty links, message count zero, and `truncated: false`.
- A same-identity branch replacement from tree navigation, Edit from here, reload, or restore calls `branchReplaced()` before the authoritative reselection read. `branchReplaced` increments `branchEpoch`, clears `links` immediately in a published loading snapshot, aborts link-index, probe, artifact-read, graph-resolver, and cache work, and starts the new authoritative read. The branch replacement path does not call `selected()` for that same identity a second time.
- At the top of `applyEvent()`, before notification handling, transcript watermark filtering, `StreamEventBuffer.enqueue()`, and any transcript mutation, call `liveEvent()` only for `message.append`, `message.end`, `tool.end`, `shell.start`, `shell.chunk`, and `shell.end`. All other event types, including `session.subscribed`, are ignored by `liveEvent()`.
- `session.subscribed` is not passed to `liveEvent()`. When `applyEvent()` recognizes it, the event reaches `subscribed({ machineId, sessionId })` after the normal `applyEvent()` entry point, and only `subscribed()` triggers the fresh daemon read. The rescan does not clear the current snapshot.
- `applyJoinBufferedEvents()` calls `joinOverflow()` instead of replaying events when `JoinEventCollector.overflowed` is true. The overflow path does not call `liveEvent()` for discarded events.
- The `SessionSocket` no-argument reconnect callback uses the latest value recorded by the separate `onIncarnation` callback. `SessionController` forwards **every** incarnation to the links observer, including the first successful open and every retry, through `sessionLinksIncarnation({ machineId, sessionId, socketIncarnation })` before the join read is admitted. `reconnected(...)` is then a separate lifecycle signal that also resets the read baseline. The first-successful-open callback delivers that same baseline-reset signal with the already recorded incarnation, covering a daemon restart while the initial handshake was pending. An archived selection that never opens a socket uses incarnation key `0` and never resets its baseline.
- When `StreamEventBuffer.drain()` reports `resyncRequired`, and when an explicit session discard removes the selected session, call `discarded()` with the current identity before the authoritative reread. `deleteCachedNewSession()` uses the same callback before clearing the selected row. `dispose()` aborts and discards the current operation.
- Events that arrive after a selection has been superseded are discarded without entering the observer or its journal.

The observer receives exactly one observer callback per event. The six live event types reach `liveEvent()`, `session.subscribed` reaches only `subscribed()`, and join-buffered events reach the same callback path when `applyJoinBufferedEvents()` drains them through `applyEvent()`. A join overflow bypasses `applyEvent()` and reaches only `joinOverflow()`.

The live projection state has one assistant-message accumulator and one shell accumulator. `tool.start` and `tool.update` are never observer events, and no per-call tool buffer is required: `tool.end` carries its own `toolName` and full `text`, which the projector uses directly. A tool link is scanned only when `tool.end` arrives. Shell command text is captured from `shell.start`, chunks append from `shell.chunk`, and the command and output are scanned only when `shell.end` finalizes. A `tool.end` plus its later stored `toolResult` is one live occurrence.

The controller journals completed live units with their socket sequence and a monotonic pending index. The ordinal sentinel while no authoritative message count is known is `{ message: 2147483647, part: pendingIndex, match: n }`. The pending index increments once per completed unit, not once per match. A completed unit's match number starts at zero. Its `messageCount` is the authoritative branch count returned by the daemon.

- The controller stores `lastPublishedReadRevision` per current identity `(machineId, sessionId, branchEpoch, incarnationKey)`, where `incarnationKey` is the latest forwarded socket incarnation or `0` for an archived selection with no socket. The baseline resets to `-1` whenever `incarnationKey` changes for the identity, including the first successful open after failed attempts, so a daemon restart before the first open still publishes. A response with an older or equal `readRevision` within the same `incarnationKey` is discarded without changing the snapshot or journal. The initial read, `sessionLinksIncarnation(...)`, `subscribed()`, and `reconnected()` all use this gate, including two responses with the same `seq`.

Before mapping an admitted response, the controller stamps `branchEpoch: currentBranchEpoch` onto every `SessionLinkRecord`. The daemon wire record has no branch epoch. Every live row is stamped with the same current branch epoch when it is created and every surviving live row retains that stamp through rebasing. This controller mapping is the only source of the public link's branch identity.

After an admitted daemon response with `seq = S`, partition every live row before merging. A response with `truncated: true` publishes the retained authoritative links with `status: "incomplete"`, `incompleteReason: "scan-budget"`, and `truncated: true`. The retained links, their ordinals, and their occurrences remain available to the resolver.

| Live row | Required result |
| --- | --- |
| `liveSeq <= S` | Drop the live row and keep the authoritative snapshot occurrence count. Never sum it. This covers a live `tool.end` whose stored `toolResult` is in the response. |
| `liveSeq > S` | Rebase every match to `{ message: response.messageCount + pendingIndex, part: 0, match: n }`, then add it to the canonical target aggregate. Rebase before comparing ordinals. |
| `liveSeq === undefined` | Apply immediately, never advance the watermark, and conservatively treat the completion as post-response when a response later arrives. |

After partitioning, merge by canonical target. Use the minimum first ordinal and maximum last ordinal. Sum occurrences only for surviving rows. Choose label and source from the side with the greater last ordinal. Choose verification from the side with the greater `verification.ordinal`. A live row that is replaced never contributes occurrences again. A live repeat with `liveSeq > S` keeps its rebased newer ordinal even when the target already exists.

After the admitted response is published, retain only journal entries whose `seq > response.seq`, sort them by ascending `seq`, and replay them in that order. Drop every journal entry whose `seq <= response.seq`. The controller applies this retain, sort, replay, and drop rule to the initial read and to each `subscribed()` rescan, so a response cannot reorder post-response completions or replay an already represented event.

The resolver ranks links only in `ready` and `incomplete` states. While `loading`, pending rows may be present but are not candidates. Once the response publishes, surviving post-watermark rows become rankable with the rebased message base.

The controller owns a journal capped at 2,000 completed events and 4 MiB of UTF-8 serialized event bytes. On either overflow it drops the complete journal, publishes `incomplete` with `incompleteReason: "journal-overflow"`, and performs an authoritative rescan. A discarded or `resyncRequired` stream follows the same rule. It never claims completeness from a dropped journal.

Selecting a session or replacing its branch increments `branchEpoch` and starts a new operation generation. Reconnecting increments the stream generation and clears the journal but does not increment `branchEpoch`, because the branch identity has not changed. Revision ownership is layered so a parent operation is never invalidated by its own children: `indexRevision` advances only for link-index reads, `resolverRevision` advances only for a graph-resolution run, and each probe or full read a resolver starts carries its parent's `resolverRevision` without advancing anything. A child result may publish into its parent only while its captured `resolverRevision` is current; the parent publishes only while its `indexRevision`, selection identity, and stream generation are current. A response from an older generation, branch epoch, index revision, or resolver revision cannot publish.

`selected` and `branchReplaced` abort link-index, probe, artifact-read, graph-resolver, and cache operations before starting their new read. `deselected` aborts those same operations before publishing idle. Every selection, branch, reconnect, rescan, probe, and read carries an internal generation, machine id, session id, branch epoch, and operation revision. Every async completion checks all of them and the current `AbortSignal` before publishing or writing a cache entry. A stale completion changes neither the snapshot nor the cache. `refresh()` aborts only the prior link-index operation for the same current identity. `probe()` and `read()` return `stale` for a link from another session or branch epoch.

Page merges through `loadEarlierMessages()` publish no link snapshot and do not call the link observer. The daemon index covers older pages.

Publish snapshots as frozen objects. Store the object before notifying listeners. Increment `revision` exactly once per changed snapshot. An idle snapshot has `status: "idle"`, empty machine/session/cwd, `messageCount: 0`, `branchEpoch: 0`, `revision` at its current monotonic value, no error, no incomplete reason, empty links, and `truncated: false`.

## 9. Graph resolver and bundled plugin

Place the bundled plugin under `pi-webui-plugins/session-graph/` with this package metadata.

```json
{
  "name": "@pi-webui/session-graph-plugin",
  "private": true,
  "piWebUi": {
    "plugins": [
      { "id": "session-graph", "module": "pi-webui-plugin.js" }
    ]
  }
}
```

The package contains `package.json`, `pi-webui-plugin.ts`, `graphResolver.ts`, `linkedGraphElement.ts`, and their focused tests. `pi-webui-plugin.ts` default-exports `{ apiVersion: 1, name: "Session Graph", activate }`. The activation function defines `<session-linked-graph>` once and contributes one Activity Rail item with local id `session.graph`, title `Progress graph`, an SVG icon, and no workspace panel.

The contribution is visible exactly when `context.state.selectedSession !== undefined` and `context.sessionLinks !== undefined`. It does not inspect PM names, labels, paths, custom types, or filenames. It does not require `workspaceScope`. If `capabilities?.sessionLinks !== true`, it contributes no Activity Rail item. The host capability check is performed at activation time, and the visibility check remains at render time.

Export this resolver signature from `graphResolver.ts`.

```ts
export interface GraphResolution {
  status: "empty" | "ready" | "error" | "incomplete";
  link?: PluginSessionLink;
  text?: string;
  artifact?: PluginSessionArtifactResult & { ok: true };
  verified?: boolean;
  title?: "latest graph" | "latest readable graph";
  newerUnreadable?: { target: string; code: PluginSessionArtifactErrorCode };
  error?: { code: PluginSessionArtifactErrorCode; message: string; status?: number };
  incompleteReason?: "probe-budget" | "read-budget";
}

export async function resolveLatestGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
): Promise<GraphResolution>;
```

A graph-bearing resolution has `title: "latest graph"` when no newer unreadable candidate changes the label, or `title: "latest readable graph"` when a newer candidate was unreadable. An `empty` resolution has no `title`. An `error` resolution with no readable graph has no `title`. An `incomplete` resolution without a graph has no `title`; an incomplete resolution with a graph follows the graph-bearing title rule.


1. Probe candidates one at a time with `{ maxBytes: 8192 }`. Candidate `n + 1` starts only after candidate `n` settles.
2. A successful decodable text probe is a graph candidate and proceeds to a full read. A probe failure records `{ target, code }` and continues. Probe failures include `unsupported`, `denied`, `network`, `status`, and `too-large`.
3. A full read is attempted sequentially for graph candidates. A successful full read is classified by content. The first successful read that satisfies the classifier wins.
4. A candidate accepted as text by probe has terminal full-read failures. The resolver publishes that failure and never falls back, regardless of filename, label, cache, or older candidates.
5. If a newer probe fails and an older candidate becomes a readable graph, publish the graph as `latest readable graph` and attach the `newerUnreadable` banner. Never label it `latest graph`.
6. If no graph is found and at least one probe failed, publish `error` with the newest failure. If no candidate failed, publish `empty`.
7. Stop after 24 probes or 8 full reads. If a budget is exhausted before a graph is found, publish `incomplete` with `incompleteReason: "probe-budget"` or `"read-budget"`. The UI must not claim the result is latest.

The resolver cache key is `(target, sha256, size, modifiedAt)`. The value contains the classifier result and text. Undefined `modifiedAt` is an empty key component for URL reads. A Refresh operation and every `read()` call with `bypassCache: true` skip the cache entirely. A result from an operation revision that is no longer current is discarded before publication and before cache insertion.

The classifier requires at least two independent signals. Use these exact regular expressions.

```ts
const GRAPH_HEADER = /\bgraph\s*#\d+\b|\bprogress\b/iu;
const GRAPH_BRANCH = /│|├─|└─|\+-|\|/u;
const GRAPH_METER = /\[[^\]\r\n]*[░#][^\]\r\n]*\]|\b(?:100|[1-9]?\d)%\b/u;
const GRAPH_SUMMARY = /\bPROGRESS\b|\b(?:done|pending|running|blocked)\s*[:=]?\s*\d+(?:\s*\/\s*\d+)?\b/iu;
```

Count `header`, `branch`, `meter`, and `summary` as separate booleans over the complete original artifact text. Apply the expressions directly, preserving URLs, paths, and filename-like tokens in the content. A text is graph-shaped when at least two booleans are true. A non-PM graph can therefore match branch, meter, and summary. A PM-named non-graph document does not match from its target name alone. Content that mentions `progress-12.txt` matches both the header and summary expressions and is accepted. Graphless filename-gating fixtures keep the PM name in the target and use ordinary prose without matching content signals.

Discovery evidence is attached per assistant occurrence. The target basename's last 64-hex token is `verification.digest`. The line containing the link and the next non-empty line in the same assistant message are checked against `^\s*Fingerprint:\s*sha256:([0-9a-f]{64})\s*$` case-insensitively. The captured fingerprint is lowercased. The occurrence ordinal is stored as `verification.ordinal`. Only assistant messages may create evidence.

When aggregates merge, compare `verification.ordinal`, not `lastOrdinal`. An evidence-free later aggregate never clears existing evidence. A later assistant occurrence with different evidence replaces it only when its evidence ordinal is greater. Verification is shown only when the digest of the exact read bytes equals `verification.digest` and, when a fingerprint exists, the second 64-hex token in the filename equals `verification.fingerprint`. Count filename tokens from the left, independently of separators and total token count. The two-token PM compatibility fixture `<F>-<D>.txt` records `F` and remains a discovered linked artifact when `F` differs from `D`, because its second token is `D`. Verification fixtures with distinct fingerprint and digest values use three tokens, with the fingerprint second and the digest last. If either condition fails, display `linked artifact` with the computed digest. The plugin never claims that the graph is correct or current.

`<session-linked-graph>` subscribes once in `connectedCallback()`, stores the unsubscribe function, snapshots on connect, and unsubscribes in `disconnectedCallback()`. It requests `host.requestRender()` only when the observed service snapshot revision changes. A context or service identity change unsubscribes the old service before subscribing to the new one. The element keeps resolver state local to its operation revision and ignores stale resolver completions.

The Activity Rail body uses the host-owned dialog body with a metadata rail of 190–212 px on wide dialogs. Below 720 px it stacks metadata above the graph. The graph is a `<pre>` with `white-space: pre`, no wrapping, horizontal scrolling, a visible `↔ scroll` affordance, and an edge fade. The metadata shows Session, Source, Link label when present, Target, Size, SHA-256, and verification state. It never displays PM-specific fields.

Render these states.

- Idle shows that a session must be selected.
- Loading shows a skeleton for metadata and graph.
- Empty shows that no linked graph artifact was found.
- Ready shows the graph text, metadata, digest, and actions.
- Error shows the capability error and a retry action.
- Incomplete shows the discovered readable graph when one exists, an incomplete-search banner, and the budget reason. With no graph it shows the incomplete state and retry.
- A newer probe failure adds `newer artifact unreadable` and labels the displayed graph `latest readable graph`.

The actions are exact.

- `Refresh` calls `sessionLinks.refresh()`, then resolves the graph with `bypassCache: true` for both file and URL reads.
- `Copy path` calls `navigator.clipboard.writeText(link.target)` and reports a host-local failure if the clipboard promise rejects.
- `Open` is present only for `http(s)` targets and calls `window.open(link.target, "_blank", "noopener,noreferrer")`. File targets have no browser-open action.

## 10. HTTP(S) read policy

URL links accept only `http:` and `https:`. `data:`, `mailto:`, `ftp:`, `file:`, and every other scheme return `unsupported` without a fetch. Use `fetch(url, { credentials: "omit", redirect: "follow", signal, cache })`. After redirects, require `Response.url` to remain `http:` or `https:`. A redirect to another scheme returns `unsupported`.

Use `cache: "default"` for ordinary reads and `cache: "no-store"` for `read({ bypassCache: true })` and Refresh. Enforce a 10-second total deadline and a 5-second response-header deadline. A timeout maps to `network`. A caller abort propagates as an abort and does not publish a result.

Accept only a response media type beginning with `text/`, or exactly `application/json` or `application/x-ndjson`, after removing parameters and lowercasing. Other media types return `unsupported`. URL probes require the same `maxBytes` range as local probes, an integer from 1 through 2 MiB; out-of-range values return `malformed`. A URL probe reads at most `maxBytes + 1` bytes, cancels the body after deciding truncation, and returns the first `maxBytes` bytes. URL reads cap at 2 MiB and cancel the body when the cap is exceeded. Decode with a fatal UTF-8 decoder. Hash and size the received bytes before decoding. A non-2xx response returns `status` with its HTTP status. A rejected `fetch()` is reported as `network` with a CORS hint in the message: browsers do not expose a distinguishable CORS signal, so `cors` is declared in the union for forward compatibility but is never emitted. The public error messages are those in section 6 and section 2.

## 11. Documentation changes

Add these exact sections to `docs/plugins.md` after the session extension-entry documentation and before private and experimental APIs.

### Reading links from the selected session

`PluginRuntimeContext.sessionLinks` is an optional, stable service for the currently selected session. Check `capabilities?.sessionLinks === true` during activation and check `context.sessionLinks` before use. The host creates one service for the application and passes the same object to every Activity Rail context. Call `subscribe()` when a custom element connects and call the returned unsubscribe function when it disconnects. The service publishes immutable snapshots with the statuses `idle`, `loading`, `ready`, `error`, and `incomplete`.

A snapshot carries `machineId`, `sessionId`, canonical `sessionCwd`, `messageCount`, `branchEpoch`, a monotonic `revision`, oldest-first `links`, `truncated`, and an optional `incompleteReason` of `scan-budget`, `journal-overflow`, `probe-budget`, or `read-budget`. A link is identified by its canonical target identity. Its `firstOrdinal` and `lastOrdinal` are `{ message, part, match }` tuples. Repeated citations are one link with an `occurrences` count. A `pending` link came from the live stream and is not ranked while the snapshot is loading.

Call `refresh()` to rescan the selected session. The host scans the complete current branch with bounded text, row, time, and live-journal budgets. `incomplete` is a usable partial result with an explicit reason. A plugin must not describe an incomplete result as the latest complete state.

Assistant citations may carry `verification` evidence. The evidence includes a digest token from the target filename, an optional adjacent `Fingerprint: sha256:<hex>` line, and the occurrence ordinal that supplied it. Evidence is selected by evidence ordinal during merges. Evidence-free citations do not erase it.

### Reading linked artifacts

Use `probe(link, { maxBytes })` for classification. `maxBytes` is an integer from 1 through 2 MiB and defaults to 8,192; an out-of-range value returns `malformed`. It returns a decoded prefix, exact bytes read, and `truncated`. Use `read(link)` for a complete artifact. A successful read is never truncated and includes exact-byte `size`, SHA-256, `fetchedAt`, and `modifiedAt` for local files.

Local file links are resolved through the selected session's owning machine and its existing workspace or external-path policy. Absolute paths require a configured root in `pathAccess.allowedPaths` under **Settings → General → External path access**. Relative paths resolve against the session cwd. Local reads are available through local and remote machine federation and have a 2 MiB complete-read limit. Extensionless UTF-8 files are accepted. Binary and invalid UTF-8 content is rejected.

HTTP(S) links are fetched by the browser with omitted credentials, redirect scheme checks, CORS enforcement, 10-second total and 5-second header deadlines, bounded UTF-8 reads, and accepted `text/*`, JSON, and NDJSON media types. Ordinary reads use the browser cache. Refresh and `bypassCache` use `no-store`. The service never proxies an HTTP(S) read through the server.

Use application-relative paths returned by PI WEBUI helpers so plugins also work under nested deployments. The host resolves each path once. A file artifact response preserves nested `{ error: { code, message } }` details and maps an unavailable or unparsable response to `unavailable`.

Add this built-in plugin entry after **Learned Skills**.

### Session Graph

**Plugin id:** `session-graph`
**Activity id:** `session.graph`
**What it does:** adds a **Progress graph** Activity Rail activity that discovers linked text artifacts in the selected session, chooses the newest readable graph-shaped document, and displays its text with size, digest, source, and verification evidence. It uses the generic session-link and artifact capabilities and has no PM dependency. It is hidden when no session is selected or the host does not advertise `sessionLinks`.

Add this exact paragraph to `docs/navigation-panel.md` after the selected-session notification section.

**Progress graph** appears in the Activity Rail when a session is selected and the host provides the session-link capability. It shows the newest readable graph-shaped text artifact, or an explicit empty, loading, error, or incomplete state. A denied local path explains that its root must be added under **Settings → General → External path access**. **Refresh** rescans the session and rereads the selected artifact.

## 12. Test plan

### `src/shared/sessionLinks.extract.test.ts`

Use pure string fixtures and assert exact `RawLinkMatch` targets, labels, kinds, and source spans. Cover Markdown links and images, angle-bracket destinations with spaces, bare HTTP(S), autolinks, `file:///tmp/a.txt`, `file://localhost/tmp/a.txt`, and a non-local `file://other-host/tmp/a.txt` that yields no supported match. Cover `mailto:`, `ftp:`, and `data:` as unsupported. Cover an encoded path with spaces, one-pass `%2520`, malformed `%ZZ`, invalid UTF-8 `%FF`, POSIX absolute, `~/`, Windows drive, relative extension, relative `:123` and `:123:45`, and a relative path without extension or line suffix. Assert balanced parentheses survive and unbalanced trailing `)` is trimmed. Assert trailing sentence punctuation is trimmed from bare URLs. Assert code-fence language tags are skipped while fence bodies and inline code spans are scanned. Assert 1,000 matches are retained and the 1,001st is omitted.

### `src/shared/sessionLinks.projection.test.ts`

Use raw `toolResult` fixtures with string content and array content containing text and non-text parts. Use a `bashExecution` fixture with `{ role: "bashExecution", command: "npm test", excludeFromContext: true, output: "ok", exitCode: 0, cancelled: false, truncated: true, fullOutputPath: "/tmp/full-output.log" }` and assert the exact shared-field discovery projection, including exclusion, command, output, exit, truncation, and full-output text. Assert that `projectVisibleText()` is exactly the newline join of `projectVisibleParts()`. Assert that discovery omits `(no output)` and `Bash command failed[: output]`, including when a live `shell.end` has `isError: true`. Use matching restored and live fixtures to prove parity. Add custom display, compaction, branch-summary, assistant string, assistant text-array, thinking, signature, and `details` fixtures. Assert `projectVisibleParts()` preserves text-part boundaries, source, and `toolName`, and that the live projector returns the same metadata. Assert live assistant verification evidence is produced with its occurrence ordinal. Assert chunked tool and shell units publish only on completion. Assert `tool.end` plus its `toolResult` message produces one occurrence. Assert a shell command whose only link occurs in command text and whose output is empty is found at `shell.end`.

### `src/server/sessions/sessionLinks.test.ts`

Build a complete in-memory Pi branch with links before the first page and links in the newest messages. Assert full-branch extraction, reverse scan order, 400-row bound, 256 KiB per-message bound, 64 MiB total bound, 60-second deadline control, 1,000-part bound, 1,000-match bound, and abort during the middle of a scan. For each row bound, per-message byte bound, total-byte bound, deadline, part cap, and match cap, assert `truncated: true` and the correct `oldestScannedIndex`. Assert `messageCount`, `seq`, and increasing `readRevision`. Use duplicate citations where the newest `.txt` citation has the label and source that must win over an older citation. Assert canonical identity for fragments, path separator variants, relative paths, HTTP default ports, and `file://localhost`. Assert occurrences, tuple first/last ordering, source selection, and verification evidence merging.

### `src/server/sessions/sessionLinksRoutes.test.ts`

Exercise the daemon route contract with a route service fake and with `PiSessionService`. Assert the exact nine response fields, required cwd hint, normalized cwd, full-id equality, prefix-id rejection, unknown session, malformed query, and typed 404, 409, and 500 errors. Verify the cancellable-read predicate for the list route, `/sessions/:id/links`, and `/sessions/:id/locator` under `/api` and `/api/machines/local`. Keep existing negative controls for non-cancellable daemon routes and assert they remain non-cancellable.

### `src/server/sessionArtifactRoutes.test.ts`

Use a locator-first fake daemon and temporary workspace files. Assert that the route asks for the locator before any file resolver call, uses the locator cwd rather than the cwd hint, and rejects a prefix or mismatched id with no file read. Include an allowed external path fixture configured through `pathAccess.allowedPaths`, a denied external path fixture, a traversal path, request-path NUL, file-byte NUL, binary bytes, invalid UTF-8, an extensionless UTF-8 graph, a directory, an absent file, a file over 2 MiB, and a prefix probe below 2 MiB. Exercise actual complete reads through the file adapter for `file://localhost/tmp/a.txt` and `/tmp/a.txt#section`, asserting both pass the canonical filesystem path to the route while the displayed target retains its fragment. Assert exact-byte SHA-256 and `size`, including a UTF-8 BOM. Assert full-read oversize versus truncated-prefix behavior, `mode` validation (`mode=read` with `maxBytes` is `malformed`, `mode=probe` without `maxBytes` is `malformed`, `mode=probe&maxBytes=1048576` truncates a 2 MiB file while `mode=read` on the same file is `too-large`), local `/api/machines/local` alias, nested error parsing, the rendered not-found message `The linked file no longer exists at <path>.`, the rendered malformed message `The link is not a valid file or URL target.`, and every error mapping table row. Add an abort-during-read fixture that aborts after `open` or during `read`, asserts `AbortedError`, closes the handle, and produces no HTTP response.

### `src/client/src/controllers/sessionLinksController.test.ts`

Use a fake daemon response and an observer-driven fake `SessionController` event path. Assert selection switch and machine switch publish loading with previous links cleared, branch replacement clears links immediately and starts a new read, and deselection aborts in-flight index, probe, artifact-read, graph-resolver, and cache work before idle publication. Assert reconnect stream epoch using the real `SessionSocket` callback signatures: `onIncarnation(number)` records the value and no-argument `onReconnect()` forwards that recorded value. Deliver a completion at or below the transcript join watermark and assert it is observed once. Deliver `session.subscribed` during the pre-subscription gap and assert exactly one `subscribed` callback, no `liveEvent` callback, an ascending post-response journal replay, and a second daemon read without clearing the snapshot. Supply two responses for the same identity with the same `seq` and deliver the older `readRevision` after the newer one, asserting no publication. Assert that a first successful socket open, and every failed-open retry that later succeeds, forwards the incarnation before the join read is admitted. Assert that an incarnation change resets the read-revision baseline so a restarted daemon whose counter restarts at 1 still publishes its first response, that an archived selection uses incarnation key `0` and never resets, and that a later same-incarnation response with an equal revision is still refused. Assert authoritative links are stamped with the current controller `branchEpoch` and stale links are rejected after branch replacement. Overflow the join collector and assert journal discard, `incomplete`, and rescan. Deliver `resyncRequired` and journal overflow and assert the same discard and rescan. Use a delayed scan and a live repeat with `liveSeq > S` and assert rebasing makes the live occurrence rank first and add exactly one occurrence. Use a live `tool.end` already represented in the authoritative snapshot and assert replacement with one occurrence, never summation. Deliver a `liveSeq > S` completion during the scan and assert it is added once. Assert daemon `truncated: true` maps to `status: "incomplete"`, `incompleteReason: "scan-budget"`, retained links, and `truncated: true` for each row, per-message, total-byte, deadline, part, and match bound. Assert `loadEarlierMessages()` changes transcript state without publishing a link snapshot. Assert late-result suppression, abort behavior, `generation`, `branchEpoch`, layered `indexRevision`/`resolverRevision` (a resolver's probe and read do not invalidate its own publication; a newer resolver run does), journal 2,000-event and 4 MiB bounds, `messageCount`, sentinel ordinals, and immutable snapshot identity.

### `src/client/src/sessionSocket.test.ts`

Exercise the real `SessionSocket.connect()` signature and assert that `onIncarnation(socketIncarnation)` receives each newly opened socket value while `onReconnect()` remains no-argument. Assert that the controller's recorded incarnation is the value forwarded on reconnect.

### `pi-webui-plugins/session-graph/linkedGraph.test.ts`

Use more than 12 newer non-graph links to prove there is no filename or label gate and that the resolver reaches an older candidate. Include a content-shaped extensionless graph, a URL-linked graph, a non-PM graph using rails and progress counts, repeated citations, a PM full-render graph-link fixture with whitespace, dot leaders, bars, rails, `graph #12`, `<F>` and `<D>` tokens, and a PM citation fixture containing the link plus an adjacent `Fingerprint: sha256:<F>` line. Assert a terminal newer full-read failure, a newer probe-failure banner, an older-successes-after-newer-probe-fails result, probe budget 24, read budget 8, and Refresh with unchanged size and mtime using `no-store`. Assert `title` is absent for empty, graphless error, and graphless incomplete resolutions, and is exactly `latest graph` or `latest readable graph` when a graph is present. Assert per-occurrence verification merge in both orders, including assistant evidence at a high ordinal followed by an evidence-free tool citation, the reverse order, and an aggregate merge where the retained evidence ordinal differs while every other aggregate field is identical. Run the verification matrix for filename digest only, adjacent fingerprint agree, adjacent fingerprint disagree, non-adjacent fingerprint, wrong bytes, and malformed tokens. Assert a rejected URL fetch reports `network` and never `cors`. Assert `file:///tmp/a%2520b.txt` decodes once and reads `/tmp/a%20b.txt`.

### `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`

Assert plugin id `session-graph`, Activity Rail id `session.graph`, title, capability-gated activation, selected-session visibility, and no PM import or PM-specific branch. Define the custom element once and assert subscription in `connectedCallback()` and unsubscribe in `disconnectedCallback()`. Assert idle, loading skeleton, empty, ready, error, incomplete, and newer-unreadable states. Assert metadata rail and stacked layout classes, unwrapped preformatted graph, scroll affordance, and edge fade. Assert Copy path, Refresh, and HTTP(S)-only Open actions. Assert the capability-facing not-found and malformed messages after nested-error parsing. Assert that a snapshot revision change calls `host.requestRender()` once and an unchanged revision does not. Across rerenders and multiple plugin contributions, assert that runtime and Activity Rail contexts receive one stable `SessionLinksController` reference.

### Federation, declarations, and documentation contract tests

Extend `src/server/app.remoteProxy.test.ts`, `src/server/sessiond/sessionProxyRoutes.test.ts`, `src/client/src/api/federatedRouteContract.test.ts`, and the plugin declaration-parity test. Assert federated registration for `/session-artifacts`, `/sessions/:id/links`, and `/sessions/:id/locator`, remote proxy forwarding, local aliases, cancellation signal propagation, and non-cancellable negative controls. Assert the exact public and mirror capability fields, `plugin-api.d.ts` re-export-only stub, and documentation mentions of every capability field and the `session-graph` plugin id. Use the encoded path with spaces and `file://localhost` fixtures in both local and remote client path scenarios.

## 13. Compatibility and rollout

The API is additive. Existing plugins continue to activate when `sessionLinks` is absent. `PluginHostCapabilities.sessionLinks` and `PluginRuntimeContext.sessionLinks` are optional. The public `apiVersion` remains `1`.

`plugin-api.d.ts` remains the unchanged re-export stub. Generated `dist` files are not edited. The new daemon routes, the link scan, the locator, and the daemon proxy cancellation predicate are loaded by `src/server/sessiond.ts`. After those changes, manually restart `pi-webui-sessiond.service`. UI, gateway, client, shared recognition, artifact-route, and bundled-plugin changes use the normal autoreloading `pi-webui-ui-dev.service` path.

A remote machine that predates the daemon routes may return 404 for links or locator. The client maps that capability failure to `unavailable`, keeps the current session state safe, and shows the plugin's unavailable state. Updating the remote PI WEBUI host and restarting its session daemon enables the capability. No fallback direct filesystem read is permitted.

## 14. Resolved design ambiguity

The one resolved ambiguity concerns bash discovery projection. The canonical discovery text uses only `excludeFromContext`, `command`, `output`, `exitCode`, `cancelled`, `truncated`, and `fullOutputPath`, because those fields exist in both restored `bashExecution` records and live `shell.end` events. The render-only notes `(no output)` and `Bash command failed[: output]` are excluded because `isError` is live-only and restored history cannot reproduce those notes. The design intent is parity of discovery text across restored and live shapes. The note list in the earlier projection description was illustrative of transcript rendering, and the existing transcript renderers remain unchanged. All other decisions remain settled by the approved design and this specification, including the cross-funnel `liveSeq <= response.seq` replacement rule, the pre-filter observer boundary, verification-ordinal merging, scan budgets, and graph failure arbitration.
