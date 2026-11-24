# Activity Rail linked-artifact graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the deterministic
> subagent-driven-development controller to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an additive session-link capability that discovers links in the selected PI WEBUI session, reads authorized local artifacts and browser-fetchable HTTP(S) artifacts, and supplies a bundled `session-graph` Activity Rail activity that displays the newest readable graph-shaped document.

**Architecture:** Pure shared projection, recognition, canonicalization, and evidence extraction feed a bounded reverse-scanning session daemon index. A locator-first artifact route applies the owning session's canonical cwd and existing `pathAccess.allowedPaths` policy before exact-byte reads. One host-owned `SessionLinksController` consumes the existing selected-session socket observer path, merges authoritative and live results with watermarks and generations, and exposes immutable snapshots to every Activity Rail context. The bundled plugin only consumes the public capability and uses content signals to resolve and display the newest graph.

**Tech Stack:** TypeScript with strict compiler settings, Fastify, Vitest, Lit custom elements, the existing `SessionSocket` and `SessionController`, `URLSearchParams`, Node `fs/promises`, fatal UTF-8 decoding, and SHA-256 hashing through Node's standard library.

## Global Constraints

- The API is additive. Existing plugins continue to activate when `sessionLinks` is absent. `PluginHostCapabilities.sessionLinks` and `PluginRuntimeContext.sessionLinks` are optional. The public `apiVersion` remains `1`.
- `plugin-api.d.ts` remains the committed stub containing only its existing re-export.

```ts
export * from "./dist/plugin-api.js";
```

- The generated declaration must contain the additions after the normal build. The stub itself is not edited.
- Generated `dist/` is never edited.
- Build PI WEBUI-owned browser paths as application-relative references without a leading slash, for example `api/...` and `pi-webui-plugins/...`.
- Encode every dynamic path segment with `encodeURIComponent`; encode query values, using `URLSearchParams` for multi-field queries. Resolve each reference exactly once at the browser boundary through `request()`/`resolveAppUrl()`.
- The session daemon routes are `/sessions/:sessionId/links` and `/sessions/:sessionId/locator`. Both are added to `FEDERATED_HTTP_ROUTES`.
- The artifact route is `/session-artifacts/:sessionId` with `/api` and `/api/machines/local` aliases.
- Add `/session-artifacts/:sessionId` to `FEDERATED_HTTP_ROUTES`.
- The `cwd` hint is required and is only a lookup hint; it never authorizes an artifact read.
- The returned `sessionId` must be byte-equal to the requested id, otherwise `session-mismatch`; the returned `cwd` is the only root used for path work.
- Reads honor `pathAccess.allowedPaths`; denials are `denied`/403 with the approved user-facing message `PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.`.
- Acceptance is byte-based, not extension-based: an extensionless UTF-8 file is accepted, and a `.txt` file containing NUL bytes is rejected.
- A file larger than **2 MiB** is `too-large` on a full read and is not read. Probe `maxBytes` is an integer from 1 through 2 MiB.
- `size` and `sha256` are over the exact accepted bytes.
- A feature does not open a second WebSocket per session and does not create a second session state owner.
- Existing chat transcript link behavior does not change. Discovery uses a bash projection made from fields present in both restored and live shapes, while transcript renderers retain their existing notes.
- The server never fetches HTTP(S) resources for the plugin.
- The plugin has no PM integration. It does not import PM code, read PM private state, require a PM custom entry, or assume PM filenames, directories, or protocols.
- No PM integration is added to the plugin, and the plugin works without the PM skill.
- Never edit `skills/`, global npm packages, or `dist/`.
- The controller owns a journal capped at 2,000 completed events and 4 MiB of UTF-8 serialized event bytes.
- Bounds: 400 retained link rows; 256 KiB projected text per message; 64 MiB total projected bytes; 60 s wall budget.
- Stop after 24 probes or 8 full reads. If a budget is exhausted before a graph is found, publish `incomplete` with `incompleteReason: "probe-budget"` or `"read-budget"`.
- Tests are Vitest. The focused command is `npm test -- --run <file>`.
- Use `npm run verify:fast` for routine broad checks and `npm run verify` for the final broad check.
- The new daemon routes, the link scan, the locator, and the daemon proxy cancellation predicate are loaded by `src/server/sessiond.ts`. After those changes, manually restart `pi-webui-sessiond.service`. UI, gateway, client, shared recognition, artifact-route, and bundled-plugin changes use the normal autoreloading web/UI path.

## Task 1: Plugin capability and shared session-link recognition

**Lane:** contracts

**Depends on:** none

**Implementer tier:** Advanced

**Files:**

- Modify: `src/plugin-api.ts:38-48` for the additive activation capability and `src/plugin-api.ts:108-127` for the optional runtime service.
- Modify: `src/client/src/plugins/types.ts:13-17` for the mirror capability and `src/client/src/plugins/types.ts:115-145` for the mirror runtime service.
- Modify: `src/client/src/plugins/registry.ts:41-49` to advertise `sessionLinks: true` at plugin activation.
- Create: `src/shared/sessionLinks.ts`.
- Test: `src/shared/sessionLinks.extract.test.ts`.
- Test: `src/shared/sessionLinks.projection.test.ts`.
- Test: `src/plugin-api.parity.test.ts`.

**Interfaces:**

- Consumes: `SessionUiEvent` from `src/shared/apiTypes.ts`.
- Produces the following public declarations in both `src/plugin-api.ts` and `src/client/src/plugins/types.ts`, with the same field names, optionality, literal unions, and comments.

```ts
export interface PluginHostCapabilities {
  activityRailItems?: true;
  /** Host forwards the selected session's extension entries to `PluginRuntimeState`. */
  sessionExtensionEntries?: true;
  /** Present and true when the host provides `PluginRuntimeContext.sessionLinks`. */
  sessionLinks?: true;
}

export interface PluginRuntimeContext {
  // all existing members remain unchanged
  sessionLinks?: PluginSessionLinks;
}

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

- Produces these pure shared recognition exports from `src/shared/sessionLinks.ts`.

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

### Fixtures

Use these exact fixture shapes in the tests and keep them exported from the test file only.

```ts
const rawToolResultString = {
  role: "toolResult",
  toolCallId: "read-1",
  toolName: "read",
  content: "See [graph](/tmp/graph.txt)",
  details: { diff: "-old\n+new" },
};

const rawToolResultArray = {
  role: "toolResult",
  toolCallId: "read-2",
  toolName: "read",
  content: [
    { type: "text", text: "[graph](/tmp/graph.txt)" },
    { type: "thinking", thinking: "[ignored](/tmp/thinking.txt)" },
    { type: "image", data: "[ignored](/tmp/image.txt)" },
  ],
  details: { source: "details must not be projected" },
};

const bashExecution = {
  role: "bashExecution",
  command: "npm test",
  excludeFromContext: true,
  output: "ok",
  exitCode: 0,
  cancelled: false,
  truncated: true,
  fullOutputPath: "/tmp/full-output.log",
};

const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderMessage = {
  role: "assistant",
  content: `[Progress graph](</abs/state/reports/progress-12-main-${F}-${D}.txt>)\nFingerprint: sha256:${F}\nRender: #12 | boundary: ready | mode: full`,
};
const pmCitationMessage = {
  role: "assistant",
  content: `[graph](/abs/state/reports/progress-12-main-${F}-${D}.txt)\nFingerprint: sha256:${F}`,
};
```

The recognition fixtures must include `file://localhost/tmp/a.txt`, `file://other-host/tmp/a.txt`, `file:///tmp/a%2520b.txt`, a path containing spaces, `mailto:`, `ftp:`, `data:`, `C:/work/a.txt`, `C:\\work\\a.txt`, `~/notes.txt`, `relative.txt`, `relative:123`, and a relative path with no extension or line suffix. The fence fixture is exactly `~~~typescript\nhttp://language-tag.example\n~~~\n~~~\n[inside](/tmp/inside.txt)\n~~~` and the inline-code fixture is `` `[/tmp/inline.txt]` ``.

### TDD steps

- [ ] **Step 1: Write the failing tests**

Create `src/shared/sessionLinks.extract.test.ts` with these exact assertions.

```ts
import { describe, expect, it } from "vitest";
import { canonicalSessionLinkTarget, extractSessionLinks } from "./sessionLinks";

it("returns exact spans, labels, and kinds for Markdown links, images, and angle destinations", () => {
  const text = "![A label](<file://localhost/tmp/a b.txt#section>) and [HTTP](https://EXAMPLE.test:443/a)";
  expect(extractSessionLinks(text)).toEqual([
    { target: "file://localhost/tmp/a b.txt#section", label: "A label", kind: "file", start: 0, end: 50 },
    { target: "https://EXAMPLE.test:443/a", label: "HTTP", kind: "url", start: 55, end: 89 },
  ]);
});

it("does one percent-decoding pass and keeps malformed escapes unchanged", () => {
  expect(extractSessionLinks("file:///tmp/a%2520b.txt")).toEqual([
    { target: "file:///tmp/a%20b.txt", kind: "file", start: 0, end: 23 },
  ]);
  expect(extractSessionLinks("/tmp/a%ZZ.txt /tmp/a%FF.txt")).toEqual([
    { target: "/tmp/a%ZZ.txt", kind: "file", start: 0, end: 13 },
    { target: "/tmp/a%FF.txt", kind: "file", start: 14, end: 27 },
  ]);
});

it("accepts local file hosts and drops non-local or unsupported schemes", () => {
  expect(extractSessionLinks("file://localhost/tmp/a.txt")).toEqual([
    { target: "file://localhost/tmp/a.txt", kind: "file", start: 0, end: 26 },
  ]);
  expect(extractSessionLinks("file://other-host/tmp/a.txt mailto:user@example.test ftp://example.test/a data:text/plain,a")).toEqual([]);
});

it("recognizes absolute, home, drive, extension, and line-suffixed relative paths", () => {
  expect(extractSessionLinks("/tmp/a.txt ~/a.txt C:/work/a.txt C:\\work\\a.txt relative.txt relative:123 relative:123:45 plain").map(({ target, kind }) => ({ target, kind }))).toEqual([
    { target: "/tmp/a.txt", kind: "file" },
    { target: "~/a.txt", kind: "file" },
    { target: "C:/work/a.txt", kind: "file" },
    { target: "C:\\work\\a.txt", kind: "file" },
    { target: "relative.txt", kind: "file" },
    { target: "relative", kind: "file" },
    { target: "relative", kind: "file" },
  ]);
});

it("trims only unbalanced punctuation and trailing sentence punctuation", () => {
  expect(extractSessionLinks("https://example.test/a_(b). https://example.test/a_(b))")).toEqual([
    { target: "https://example.test/a_(b)", kind: "url", start: 0, end: 26 },
    { target: "https://example.test/a_(b)", kind: "url", start: 27, end: 54 },
  ]);
});

it("scans fence bodies and inline code while skipping the opening language tag", () => {
  expect(extractSessionLinks("~~~typescript\nhttp://language-tag.example\n~~~\n~~~\n[/tmp/inside.txt]\n~~~ `[/tmp/inline.txt]`")).toEqual([
    { target: "/tmp/inside.txt", label: undefined, kind: "file", start: 53, end: 70 },
    { target: "/tmp/inline.txt", label: undefined, kind: "file", start: 76, end: 94 },
  ]);
});

it("retains exactly 1,000 matches", () => {
  const text = Array.from({ length: 1001 }, (_, index) => `/tmp/${String(index)}.txt`).join(" ");
  expect(extractSessionLinks(text)).toHaveLength(1000);
});

it("canonicalizes file localhost, fragments, and the one-pass encoded path", () => {
  expect(canonicalSessionLinkTarget("file://localhost/tmp/a%20b.txt#section")).toEqual({
    kind: "file",
    target: "file://localhost/tmp/a%20b.txt#section",
    path: "/tmp/a%20b.txt",
    fragment: "section",
    identity: "file\u0000/tmp/a%20b.txt",
  });
});
```

Create `src/shared/sessionLinks.projection.test.ts` with these exact assertions.

```ts
import { describe, expect, it } from "vitest";
import { projectLiveEvent, projectLiveVisibleParts, projectVisibleParts, projectVisibleText } from "./sessionLinks";

it("projects toolResult string and array content while excluding details and non-text parts", () => {
  expect(projectVisibleParts(rawToolResultString)).toEqual([
    { text: "See [graph](/tmp/graph.txt)", source: { kind: "tool" }, toolName: "read" },
  ]);
  expect(projectVisibleParts(rawToolResultArray)).toEqual([
    { text: "[graph](/tmp/graph.txt)", source: { kind: "tool" }, toolName: "read" },
  ]);
});

it("uses the exact shared-field bash discovery projection", () => {
  expect(projectVisibleText(bashExecution)).toBe([
    "excluded from context", "", "$ npm test", "", "ok", "", "exit 0", "", "output truncated", "", "full output: /tmp/full-output.log",
  ].join("\n"));
  expect(projectVisibleText({ ...bashExecution, output: "", isError: true })).not.toContain("(no output)");
  expect(projectVisibleText({ ...bashExecution, output: "", isError: true })).not.toContain("Bash command failed");
});

it("makes projectVisibleText the newline join of projectVisibleParts", () => {
  const parts = projectVisibleParts({ role: "assistant", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] });
  expect(projectVisibleText({ role: "assistant", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] })).toBe(parts.map((part) => part.text).join("\n"));
});

it("projects live tool and shell units only on completion and preserves metadata", () => {
  const accumulator = {};
  expect(projectLiveEvent({ type: "tool.start", toolName: "read", toolCallId: "t1", summary: "read" }, accumulator)).toBeUndefined();
  expect(projectLiveEvent({ type: "tool.update", toolName: "read", toolCallId: "t1", text: "partial" }, accumulator)).toBeUndefined();
  expect(projectLiveVisibleParts({ type: "tool.end", toolName: "read", toolCallId: "t1", text: "[tool](/tmp/tool.txt)", isError: true }, accumulator)).toEqual([
    { text: "[tool](/tmp/tool.txt)", source: { kind: "tool" }, toolName: "read" },
  ]);
  expect(projectLiveEvent({ type: "shell.start", command: "printf ''", excludeFromContext: false }, accumulator)).toBeUndefined();
  expect(projectLiveEvent({ type: "shell.chunk", chunk: "" }, accumulator)).toBeUndefined();
  expect(projectLiveEvent({ type: "shell.end", output: "", exitCode: 0, cancelled: false, truncated: false, isError: true }, accumulator)).toEqual({ completedText: "$ printf ''", ordinalUnit: "shell" });
});

it("projects matching restored and live bash fields identically", () => {
  const restored = projectVisibleText(bashExecution);
  const accumulator = {};
  projectLiveEvent({ type: "shell.start", command: "npm test", excludeFromContext: true }, accumulator);
  const live = projectLiveEvent({ type: "shell.end", output: "ok", exitCode: 0, cancelled: false, truncated: true, fullOutputPath: "/tmp/full-output.log" }, accumulator);
  expect(live?.completedText).toBe(restored);
});

it("projects assistant strings, custom display entries, compaction, branch summaries, and excludes thinking/signatures", () => {
  expect(projectVisibleText({ role: "assistant", content: "[assistant](/tmp/a.txt)" })).toBe("[assistant](/tmp/a.txt)");
  expect(projectVisibleText({ role: "custom", content: [{ type: "text", text: "[custom](/tmp/c.txt)" }], details: "ignored" })).toBe("[custom](/tmp/c.txt)");
  expect(projectVisibleText({ role: "system", source: "compaction", content: "[compaction](/tmp/c.txt)" })).toBe("[compaction](/tmp/c.txt)");
  expect(projectVisibleText({ role: "system", source: "branch_summary", content: "[branch](/tmp/b.txt)" })).toBe("[branch](/tmp/b.txt)");
  expect(projectVisibleText({ role: "assistant", content: [{ type: "thinking", thinking: "[hidden](/tmp/h.txt)" }, { type: "text", text: "[shown](/tmp/s.txt)" }], signature: "ignored" })).toBe("[shown](/tmp/s.txt)");
});
```

Create `src/plugin-api.parity.test.ts` and assert the public and client mirror source texts contain the exact declarations `PluginHostCapabilities.sessionLinks?: true`, `PluginRuntimeContext.sessionLinks?: PluginSessionLinks`, `SessionLinkOrdinal`, `PluginSessionLinkSnapshot`, `PluginSessionLink`, `PluginSessionProbeResult`, `PluginSessionArtifactErrorCode`, `PluginSessionArtifactResult`, and `PluginSessionLinks`, while `plugin-api.d.ts` is exactly `export * from "./dist/plugin-api.js";`.

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run src/shared/sessionLinks.extract.test.ts`. Expected result is a module-resolution failure because `src/shared/sessionLinks.ts` does not exist. Run `npm test -- --run src/shared/sessionLinks.projection.test.ts`. Expected result is the same missing-module failure. Run `npm test -- --run src/plugin-api.parity.test.ts`. Expected result is a missing declaration failure because `sessionLinks` and the shared types are not present.

- [ ] **Step 3: Write the minimal implementation**

Add the exact public declarations above to both API surfaces without changing existing members. Keep `ActivityRailContext` exactly:

```ts
export interface ActivityRailContext extends PluginRuntimeContext {
  machine: PluginMachine;
  workspaceScope?: ActivityRailWorkspaceScope;
  host: ActivityRailHost;
}
```

Change the activation object in `PluginRegistry.register()` to exactly:

```ts
capabilities: {
  activityRailItems: true,
  sessionExtensionEntries: true,
  sessionLinks: true,
},
```

Implement `src/shared/sessionLinks.ts` as a pure module with no filesystem, network, DOM, PM, or server imports. Use these exact projection rules.

```ts
export function projectVisibleText(rawMessage: unknown): string {
  return projectVisibleParts(rawMessage).map((part) => part.text).join("\n");
}

const DISCOVERY_BASH_FIELDS = [
  "excludeFromContext",
  "command",
  "output",
  "exitCode",
  "cancelled",
  "truncated",
  "fullOutputPath",
] as const;
```

`projectVisibleParts()` must return one part per assistant text part, tool text part, custom text part, or recognized system summary. Tool `details`, thinking, signatures, images, and all other non-text content are excluded. A bash part must build the components `excluded from context`, `$ ${command}`, non-empty output, `exit ${exitCode}`, `cancelled`, `output truncated`, and `full output: ${fullOutputPath}` using `\n\n` separators. It must not add `(no output)` or `Bash command failed`.

`projectLiveEvent()` must use one assistant accumulator and one shell accumulator. It must return `{ completedText, ordinalUnit: "message" }` for non-empty `message.append` and `message.end` assistant messages, return `{ completedText, ordinalUnit: \`tool:${toolCallId}\` }` for `tool.end`, return `{ completedText, ordinalUnit: "shell" }` for `shell.end`, and return `undefined` for partial deltas, `tool.start`, `tool.update`, `shell.start`, `shell.chunk`, and unrelated events. A live `toolResult` message is ignored. A shell command remains in the completed text when output is empty.

Implement recognition as one pass over each text part. Support Markdown links and images, angle destinations with spaces, autolinks, HTTP(S), local `file:` URLs, POSIX paths, `~/` paths, Windows drive paths, extension-bearing relative paths, and relative paths with `:line` or `:line:column`. Skip fence opening language tags and fence markers, scan fence bodies and inline code spans, trim bare sentence punctuation, and remove only unbalanced closing parentheses. Decode percent escapes exactly once only when every escape round-trips as valid UTF-8. `file:///tmp/a%2520b.txt` must emit target `file:///tmp/a%20b.txt`.

Implement `canonicalSessionLinkTarget()` with the exact identity algorithm. HTTP(S) uses `new URL(raw).href`, strips fragments from `path` and `identity`, and retains fragments in `target`. `file:` accepts an empty hostname or `localhost`, rejects credentials and non-default ports, uses the already-decoded pathname without decoding again, and normalizes it as an absolute path. Local paths normalize separators, duplicate separators, `.` segments, and trailing slashes while retaining `..` segments for the server policy. Relative paths remain relative. A drive letter is uppercased only for the comparison path. Return the identity key `kind + "\u0000" + path-without-fragment`.

- [ ] **Step 4: Run the focused tests, then typecheck**

Run `npm test -- --run src/shared/sessionLinks.extract.test.ts`, `npm test -- --run src/shared/sessionLinks.projection.test.ts`, and `npm test -- --run src/plugin-api.parity.test.ts`. Expected result is PASS with every assertion above. Then run `npm run typecheck`. Expected result is PASS with no TypeScript diagnostics.

- [ ] **Step 5: Commit the task**

```bash
git add src/plugin-api.ts src/client/src/plugins/types.ts src/client/src/plugins/registry.ts src/shared/sessionLinks.ts src/shared/sessionLinks.extract.test.ts src/shared/sessionLinks.projection.test.ts src/plugin-api.parity.test.ts
git commit -m "feat(plugins): add session link capability and recognition"
```

### Acceptance

- `expect(extractSessionLinks("file://localhost/tmp/a.txt")).toEqual([{ target: "file://localhost/tmp/a.txt", kind: "file", start: 0, end: 26 }])` passes and `extractSessionLinks("file://other-host/tmp/a.txt")` returns `[]`.
- `canonicalSessionLinkTarget("file://localhost/tmp/a%20b.txt#section")` returns `path: "/tmp/a%20b.txt"` and an identity whose bytes are `file`, one U+0000 code unit, and `/tmp/a%20b.txt`.
- `extractSessionLinks("file:///tmp/a%2520b.txt")[0]?.target` is exactly `file:///tmp/a%20b.txt`.
- `projectVisibleText(bashExecution)` contains `excluded from context`, `$ npm test`, `ok`, `exit 0`, `output truncated`, and `full output: /tmp/full-output.log`, and contains neither `(no output)` nor `Bash command failed`.
- `projectLiveEvent(toolEnd, {})` returns `ordinalUnit: "tool:t1"`, and `projectLiveEvent(shellEnd, accumulator)` returns `ordinalUnit: "shell"`.
- The public and client mirror declarations match for every new capability field and type, and `plugin-api.d.ts` remains the exact one-line re-export stub.
- No source in this task imports PM code, filesystem code, network code, or DOM code.

## Task 2: Daemon link index and session locator

**Lane:** server

**Depends on:** 1

**Implementer tier:** Advanced

**Files:**

- Modify: `src/shared/apiTypes.ts:1846-1875` with the daemon wire records and locator response.
- Modify: `src/server/sessions/sessionService.ts:50-101` with the two route-service methods.
- Modify: `src/server/sessions/piSessionService.ts:39-90,1225-1245,1394-1408,2770-2805` with imports, the read-revision counter, and implementations.
- Modify: `src/server/sessions/sessionRoutes.ts:27-38,70-80,243-259,930-1000` with typed route handlers, validation, and status mapping.
- Modify: `src/server/sessiond/sessionProxyRoutes.ts:62-105` with the typed cancellable-read route set.
- Modify: `src/shared/federatedRoutes.ts:88-110` with `/sessions/:sessionId/links` and `/sessions/:sessionId/locator`.
- Modify: `src/server/sessions/sessionRoutes.test.ts:1282-1535` to implement both methods on the route fake and test the new handlers.
- Modify: `src/server/sessiond/sessionDaemonApp.originGuard.test.ts:42-65` to extend the route-service fake.
- Modify: `src/server/sessiond/sessionProxyRoutes.test.ts:330-420` with cancellable and negative-control cases.
- Modify: `src/server/app.remoteProxy.test.ts:140-165` with the two new federated route assertions.
- Modify: `src/client/src/api/federatedRouteContract.test.ts:35-115` with the two new route specifications.
- Test: `src/server/sessions/sessionLinks.test.ts`.
- Test: `src/server/sessions/sessionLinksRoutes.test.ts`.

**Interfaces:**

- Consumes the exact pure exports from Task 1.

```ts
export function projectVisibleParts(rawMessage: unknown): readonly { text: string; source: SessionLinkSource; toolName?: string }[];
export function extractSessionLinks(textBlock: string): RawLinkMatch[];
export function canonicalSessionLinkTarget(raw: string): CanonicalSessionLinkTarget | undefined;
```

- Produces these exact shared wire types in `src/shared/apiTypes.ts`.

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

- Produces these exact additions to `SessionRouteService`.

```ts
sessionLinks(ref: SessionRouteLookup, signal?: AbortSignal): Promise<SessionLinksResponse>;
sessionLocator(ref: SessionRouteLookup): Promise<SessionLocatorResponse>;
```

- Produces `GET /sessions/:sessionId/links?cwd=<hint>` and `GET /sessions/:sessionId/locator?cwd=<hint>` with `{ error: { code, message } }` bodies. The resolved full id must equal the requested id byte-for-byte. Prefix ids produce `session-mismatch` with HTTP 409.

### Fixtures

Use these exact branch messages in `sessionLinks.test.ts`.

```ts
const rawToolResult = {
  role: "toolResult",
  toolCallId: "read-1",
  toolName: "read",
  content: [{ type: "text", text: "[tool graph](/tmp/tool-graph.txt)" }],
  details: { diff: "must not be scanned" },
};

const bashExecution = {
  role: "bashExecution",
  command: "cat /tmp/full-output.log",
  excludeFromContext: false,
  output: "",
  exitCode: 0,
  cancelled: false,
  truncated: false,
  fullOutputPath: "/tmp/full-output.log",
};

const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderMessage = {
  role: "assistant",
  content: `[Progress graph](</abs/state/reports/progress-12-main-${F}-${D}.txt>)\nFingerprint: sha256:${F}\nRender: #12 | boundary: ready | mode: full`,
};
const pmCitationMessage = {
  role: "assistant",
  content: `[graph](/abs/state/reports/progress-12-main-${F}-${D}.txt)\nFingerprint: sha256:${F}`,
};
```

Use a branch containing the raw `toolResult`, `bashExecution`, an assistant full-render message, an assistant citation, a custom display message, a compaction summary, a branch summary, a non-PM graph link, and a repeated older `.txt` link. Include `/tmp/a.txt#one`, `/tmp/a.txt#two`, `file://localhost/tmp/a.txt`, `https://EXAMPLE.test:443/graph`, `https://example.test/graph`, `relative.txt`, and `../outside.txt` to exercise canonical identity and server authorization boundaries. Construct 401 distinct targets for the row bound, a 256 KiB-plus projected message, a 64 MiB-plus branch, 1,001 visible parts, and 1,001 matches in one part.

### TDD steps

- [ ] **Step 1: Write the failing tests**

Create `src/server/sessions/sessionLinks.test.ts` with a fake `PiAgentSession` whose `sessionManager.getBranch()` returns the exact branch fixtures above and whose event hub reports `seq: 17`. Assert the complete response shape with this exact core assertion.

```ts
const response = await service.sessionLinks({ id: "full-session-id", cwd: "/repo" });
expect(response).toMatchObject({
  contractVersion: 1,
  sessionId: "full-session-id",
  cwd: "/repo",
  seq: 17,
  messageCount: expect.any(Number),
  links: expect.any(Array),
  truncated: false,
  oldestScannedIndex: expect.any(Number),
});
```

Add these exact assertions for the reverse scan, dedupe, evidence, and bounds.

```ts
const newest = response.links.find((link) => link.target === "/tmp/graph.txt");
expect(newest).toMatchObject({
  occurrences: 2,
  firstOrdinal: { message: 1, part: 0, match: 0 },
  lastOrdinal: { message: 4, part: 0, match: 0 },
  label: "Progress graph",
  source: { kind: "assistant" },
  verification: {
    digest: D,
    fingerprint: F,
    ordinal: { message: 4, part: 0, match: 0 },
  },
});
expect(response.links).toEqual([...response.links].sort((left, right) =>
  left.lastOrdinal.message - right.lastOrdinal.message
  || left.lastOrdinal.part - right.lastOrdinal.part
  || left.lastOrdinal.match - right.lastOrdinal.match
  || left.id.localeCompare(right.id),
));
expect((await service.sessionLinks({ id: "full-session-id", cwd: "/repo" })).readRevision).toBe(2);

const rowBound = await service.sessionLinks({ id: "row-bound", cwd: "/repo" });
expect(rowBound.links).toHaveLength(400);
expect(rowBound.truncated).toBe(true);
expect(rowBound.oldestScannedIndex).toBe(0);

const perMessageBound = await service.sessionLinks({ id: "message-bound", cwd: "/repo" });
expect(perMessageBound.truncated).toBe(true);
expect(perMessageBound.oldestScannedIndex).toBe(0);
expect(perMessageBound.links.every((link) => link.firstOrdinal.part < 1000 && link.firstOrdinal.match < 1000)).toBe(true);

const totalBound = await service.sessionLinks({ id: "total-bound", cwd: "/repo" });
expect(totalBound.truncated).toBe(true);
expect(totalBound.oldestScannedIndex).toBe(1);

const partsBound = await service.sessionLinks({ id: "parts-bound", cwd: "/repo" });
expect(partsBound.truncated).toBe(true);
expect(partsBound.oldestScannedIndex).toBe(0);
expect(partsBound.links.every((link) => link.firstOrdinal.part < 1000)).toBe(true);

const matchesBound = await service.sessionLinks({ id: "matches-bound", cwd: "/repo" });
expect(matchesBound.truncated).toBe(true);
expect(matchesBound.oldestScannedIndex).toBe(0);
expect(matchesBound.links.every((link) => link.firstOrdinal.match < 1000)).toBe(true);

const aborted = new AbortController();
aborted.abort(new Error("scan stopped"));
await expect(service.sessionLinks({ id: "full-session-id", cwd: "/repo" }, aborted.signal)).rejects.toThrow("scan stopped");
```

The 60-second test injects a clock that returns the deadline on the second message check and asserts `truncated: true` with the message index where scanning stopped. The abort test also asserts that the returned promise produces no response body. The duplicate fixture uses the newest `.txt` citation as the retained label/source and an older citation as the occurrence that lowers `firstOrdinal` without demoting the newest fields.

Create `src/server/sessions/sessionLinksRoutes.test.ts` with a route fake and these exact response assertions.

```ts
expect(response.json()).toEqual({
  contractVersion: 1,
  sessionId: "full-session-id",
  cwd: "/canonical/session/root",
  seq: 17,
  readRevision: 1,
  messageCount: 2,
  links: [],
  truncated: false,
  oldestScannedIndex: 0,
});
expect(prefixResponse.statusCode).toBe(409);
expect(prefixResponse.json()).toEqual({ error: { code: "session-mismatch", message: "The requested session identity did not match." } });
```

Cover these exact route and proxy assertions.

```ts
expect(await inject("/sessions/full-session-id/links?cwd=%2Frepo")).toMatchObject({
  statusCode: 200,
  json: expect.objectContaining({ contractVersion: 1, sessionId: "full-session-id", cwd: "/canonical/session/root", seq: 17, readRevision: 1, messageCount: 2, links: [], truncated: false, oldestScannedIndex: 0 }),
});
expect((await inject("/sessions/full-session-id/links")).statusCode).toBe(400);
expect((await inject("/sessions/full-session-id/links?cwd=%2Frepo&cwd=%2Frepo")).statusCode).toBe(400);
expect((await inject("/sessions/missing/locator?cwd=%2Frepo")).json()).toEqual({ error: { code: "not-found", message: "The session was not found." } });
expect((await inject("/sessions/prefix/locator?cwd=%2Frepo")).json()).toEqual({ error: { code: "session-mismatch", message: "The requested session identity did not match." } });
expect((await inject("/sessions/full-session-id/locator?cwd=%2Frepo")).json()).toEqual({ contractVersion: 1, sessionId: "full-session-id", cwd: "/canonical/session/root" });
expect(FEDERATED_HTTP_ROUTES).toEqual(expect.arrayContaining([
  { method: "GET", path: "/sessions/:sessionId/links" },
  { method: "GET", path: "/sessions/:sessionId/locator" },
]));
```

The proxy test records the signal argument and asserts it is an `AbortSignal` for `GET /sessions?cwd=/repo`, `GET /sessions/s1/links?cwd=/repo`, and `GET /sessions/s1/locator?cwd=/repo` under both `/api` and `/api/machines/local`. It asserts `undefined` for `GET /sessions/s1/status?cwd=/repo` and for `POST /sessions/s1/prompt`.

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run src/server/sessions/sessionLinks.test.ts`. Expected result is a missing-module or missing-method failure. Run `npm test -- --run src/server/sessions/sessionLinksRoutes.test.ts`. Expected result is missing route registration and missing service methods. Run `npm test -- --run src/server/sessiond/sessionProxyRoutes.test.ts`. Expected result is failure because `/links` and `/locator` are not in the cancellable set.

- [ ] **Step 3: Write the minimal implementation**

Add the wire types and route-service signatures exactly as listed above. Add a service-lifetime `sessionLinksReadRevision` counter beside the existing `extensionReadRevision`.

Implement `PiSessionService.sessionLinks()` with this exact operation order.

```ts
const session = await this.getOrOpen(ref);
if (session.sessionId !== ref.id) throw typedSessionMismatch();
const seq = this.events.currentSeq(session.sessionId);
this.sessionLinksReadRevision += 1;
const readRevision = this.sessionLinksReadRevision;
const messages = historyMessages(session);
const messageCount = messages.length;
```

There must be no `await` between `currentSeq()` and `historyMessages(session)`. Scan `messageCount - 1` down to `0`. Call `projectVisibleParts(rawMessage)` once per message, scan parts in order with `extractSessionLinks(part.text)`, assign `{ message: messageIndex, part: partIndex, match: matchIndex }`, and copy `part.source` and `part.toolName`. Retain only the first 1,000 parts and first 1,000 matches per part. Measure UTF-8 bytes with `new TextEncoder().encode(text).byteLength`, scan at most 256 KiB of complete UTF-8 text per message, and stop at 64 MiB total or 60 s. Check the deadline and `signal.aborted` before every message and between visible parts. An abort throws with no response body.

For assistant parts, inspect the target basename's 64-hex tokens and use the last token as `verification.digest`. Inspect the link's own line and then the next non-empty line in that same assistant message for `^\\s*Fingerprint:\\s*sha256:([0-9a-f]{64})\\s*$` case-insensitively. Store lowercase evidence with the occurrence ordinal. Never add evidence for tool, bash, custom, or system parts.

Canonicalize with `canonicalSessionLinkTarget()`. Dedupe by `identity`. On duplicates, add one occurrence, take minimum `firstOrdinal`, maximum `lastOrdinal`, replace `label` and `source` only when the candidate ordinal is greater than the retained last ordinal, and merge verification by `verification.ordinal` so evidence-free occurrences cannot clear evidence. On the 401st distinct identity, set `truncated: true`, set `oldestScannedIndex` to the current message index, and stop. Sort by `lastOrdinal` ascending and then `id` ascending. Return exactly the nine fields in `SessionLinksResponse`.

Implement `sessionLocator()` with the same lookup and exact-id comparison, returning `{ contractVersion: 1, sessionId: session.sessionId, cwd: session.sessionManager.getCwd() }`. The request cwd remains only a lookup hint.

Register both handlers in `registerSessionRoutes()`. Require exactly one non-empty cwd query value, call `normalizeRequestCwd()`, pass the link route's reply-disconnect signal to `sessionLinks()`, map malformed to 400, not-found to 404, session-mismatch to 409, and unexpected daemon failures to 500. The locator route returns the exact safe messages `The session was not found.`, `The requested session identity did not match.`, and `The session or file service is unavailable.`.

Change the proxy predicate from the single `/api` session-list case to a typed route set containing the session list, `/sessions/:sessionId/links`, and `/sessions/:sessionId/locator` under every registered proxy prefix. Pass the reply-owned signal to `daemon.request()` and preserve the existing negative controls for unrelated GETs and mutations. Add the two exact federated entries:

```ts
{ method: "GET", path: "/sessions/:sessionId/links" },
{ method: "GET", path: "/sessions/:sessionId/locator" },
```

- [ ] **Step 4: Run the focused tests, then typecheck**

Run `npm test -- --run src/server/sessions/sessionLinks.test.ts`, `npm test -- --run src/server/sessions/sessionLinksRoutes.test.ts`, and `npm test -- --run src/server/sessiond/sessionProxyRoutes.test.ts`. Expected result is PASS, including the reverse-scan duplicate rule, every bound, abort, prefix rejection, response shape, cancellation signal, and negative controls. Run `npm run typecheck`. Expected result is PASS.

- [ ] **Step 5: Commit the task**

```bash
git add src/shared/apiTypes.ts src/server/sessions/sessionService.ts src/server/sessions/piSessionService.ts src/server/sessions/sessionRoutes.ts src/server/sessiond/sessionProxyRoutes.ts src/shared/federatedRoutes.ts src/server/sessions/sessionRoutes.test.ts src/server/sessiond/sessionDaemonApp.originGuard.test.ts src/server/sessiond/sessionProxyRoutes.test.ts src/server/app.remoteProxy.test.ts src/client/src/api/federatedRouteContract.test.ts src/server/sessions/sessionLinks.test.ts src/server/sessions/sessionLinksRoutes.test.ts
git commit -m "feat(sessiond): index linked session artifacts"
```

### Acceptance

- `sessionLinks()` returns exactly `contractVersion`, `sessionId`, `cwd`, `seq`, `readRevision`, `messageCount`, `links`, `truncated`, and `oldestScannedIndex`.
- A prefix request returns HTTP 409 and `{ error: { code: "session-mismatch", message: "The requested session identity did not match." } }`.
- `sessionLocator()` returns the session manager cwd and never returns the request hint.
- A duplicate fragment or path-separator variant has one canonical identity and the newest label/source. A reverse-scan duplicate has `occurrences: 2`, the minimum first tuple, and the maximum last tuple.
- PM assistant evidence survives a later evidence-free tool citation, and a later assistant evidence occurrence replaces it only when its verification ordinal is greater.
- The 400-row, 256 KiB, 64 MiB, 60 s, part, and match limits all publish `truncated: true` with the correct `oldestScannedIndex`.
- Abort between messages rejects without a response body.
- The three daemon read routes receive disconnect signals under `/api` and `/api/machines/local`, and existing mutation/non-cancellable negative controls remain unchanged.
- Both daemon routes appear in `FEDERATED_HTTP_ROUTES` and the remote route contract tests pass.

## Task 3: Authorized linked-artifact route

**Lane:** server

**Depends on:** 2

**Implementer tier:** Advanced

**Files:**

- Create: `src/server/sessionArtifactReader.ts`.
- Create: `src/server/sessionArtifactRoutes.ts`.
- Test: `src/server/sessionArtifactRoutes.test.ts`.
- Modify: `src/server/app.ts:1-60,404-416` to import and register the route for `/api` and `/api/machines/local`.
- Modify: `src/shared/federatedRoutes.ts:88-110` to add `/session-artifacts/:sessionId`.
- Modify: `src/server/app.remoteProxy.test.ts:140-165` with artifact-route federation assertions.
- Modify: `src/server/sessiond/sessionProxyRoutes.test.ts:330-420` with the remote forwarding control for the daemon locator call used by the app route.

**Interfaces:**

- Consumes the exact daemon locator contract from Task 2.

```ts
sessionLocator(ref: SessionRouteLookup): Promise<SessionLocatorResponse>;
```

- Consumes the existing `SessionProxyDaemon` transport.

```ts
request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<{
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}>;
```

- Consumes the existing path policy functions.

```ts
pathAccessForCwd(
  cwd: string,
  projects: ProjectService,
  workspaces: WorkspaceService,
  config: Pick<PiWebUiConfigService, "read"> | undefined,
): Promise<PiWebUiPathAccessConfig | undefined>;

resolveWorkspacePathAccessTarget(
  rootPath: string,
  requestedPath: string | undefined,
  pathAccess?: PiWebUiPathAccessConfig,
): Promise<ResolvedPathAccessTarget>;
```

- Produces these exact reader types and signatures.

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

### Fixtures

`src/server/sessionArtifactRoutes.test.ts` must create these exact filesystem cases in a temporary root.

```ts
const utf8Graph = "PROGRESS 2/3\n├─ contracts done\n└─ tests pending\n";
await writeFile(join(workspaceRoot, "extensionless-graph"), Buffer.from("\ufeff" + utf8Graph, "utf8"));
await writeFile(join(workspaceRoot, "nul.txt"), Buffer.from([0x67, 0x00, 0x72, 0x61, 0x70, 0x68]));
await writeFile(join(workspaceRoot, "invalid-utf8.txt"), Buffer.from([0xc3, 0x28]));
await mkdir(join(workspaceRoot, "directory"));
await writeFile(join(externalRoot, "allowed.txt"), Buffer.from("allowed", "utf8"));
await writeFile(join(externalRoot, "space file.txt"), Buffer.from("space", "utf8"));
```

Configure `pathAccess.allowedPaths` with `[externalRoot]` for the allowed external path and use `path: join(externalRoot, "denied.txt")` for the denied external path. Use `path: "../outside.txt"` for traversal, request `path: "bad\u0000path"` for request-path NUL, and `file://localhost/tmp/a.txt` plus `/tmp/a.txt#section` in the adapter-level route fixtures. Use the exact encoded target `file:///tmp/a%2520b.txt` and require the canonical read path `/tmp/a%20b.txt`, never `/tmp/a b.txt`.

Construct a file larger than 2 MiB and assert that `mode=read` is `too-large` while `mode=probe&maxBytes=1048576` returns the first 1 MiB with `truncated: true`. Include a `fullOutputPath` file-shaped link from the bash projection and assert that the route treats it as an ordinary path subject to policy.

### TDD steps

- [ ] **Step 1: Write the failing test**

Create `src/server/sessionArtifactRoutes.test.ts` with a locator-first fake and exact assertions.

```ts
it("uses the locator cwd before any path policy or file read", async () => {
  const locator = vi.fn().mockResolvedValue({ contractVersion: 1, sessionId: "session-full", cwd: workspaceRoot });
  const resolve = vi.fn().mockResolvedValue({ kind: "workspace", root: workspaceRoot, target: join(workspaceRoot, "extensionless-graph"), displayPath: "extensionless-graph" });
  const response = await invokeArtifact({ locator, resolve, id: "session-full", cwd: "/untrusted/hint", path: "extensionless-graph" });
  expect(locator).toHaveBeenCalledBefore(resolve);
  expect(resolve).toHaveBeenCalledWith(workspaceRoot, "extensionless-graph", expect.anything());
  expect(response.statusCode).toBe(200);
});

it("rejects a prefix or mismatched id before any file read", async () => {
  const response = await invokeArtifact({ id: "session", cwd: workspaceRoot, path: "extensionless-graph" });
  expect(response.statusCode).toBe(409);
  expect(readFileBytes).not.toHaveBeenCalled();
});

it("maps policy, binary, malformed, oversize, and prefix results exactly", async () => {
  expect((await invokeArtifact({ path: join(externalRoot, "denied.txt") })).json()).toEqual({
    error: {
      code: "denied",
      message: "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.",
    },
  });
  expect((await invokeArtifact({ path: "bad\u0000path" })).json()).toEqual({ error: { code: "malformed", message: "The request is malformed." } });
  expect((await invokeArtifact({ path: "nul.txt" })).json()).toEqual({ error: { code: "unsupported", message: "This target cannot be displayed as a text graph." } });
  expect((await invokeArtifact({ path: "extensionless-graph", mode: "read", maxBytes: 1048576 })).json()).toEqual({ error: { code: "malformed", message: "The request is malformed." } });
});
```

Also assert exact-byte digest and BOM size.

```ts
const response = await invokeArtifact({ path: "extensionless-graph" });
expect(response.json()).toMatchObject({
  path: "extensionless-graph",
  content: "\ufeffPROGRESS 2/3\n├─ contracts done\n└─ tests pending\n",
  size: Buffer.byteLength("\ufeffPROGRESS 2/3\n├─ contracts done\n└─ tests pending\n"),
  sha256: createHash("sha256").update(Buffer.from("\ufeffPROGRESS 2/3\n├─ contracts done\n└─ tests pending\n", "utf8")).digest("hex"),
  truncated: false,
});
```

Add these exact reader and cancellation assertions.

```ts
await expect(readExactSessionArtifact(workspaceRoot, "extensionless-graph", undefined)).resolves.toMatchObject({
  path: "extensionless-graph",
  content: "\ufeffPROGRESS 2/3\n├─ contracts done\n└─ tests pending\n",
  truncated: false,
  size: Buffer.byteLength("\ufeffPROGRESS 2/3\n├─ contracts done\n└─ tests pending\n", "utf8"),
  sha256: createHash("sha256").update(Buffer.from("\ufeffPROGRESS 2/3\n├─ contracts done\n└─ tests pending\n", "utf8")).digest("hex"),
});
await expect(readExactSessionArtifact(workspaceRoot, "nul.txt", undefined)).rejects.toThrow("unsupported");
await expect(readExactSessionArtifact(workspaceRoot, "invalid-utf8.txt", undefined)).rejects.toThrow("unsupported");
await expect(readExactSessionArtifact(workspaceRoot, "directory", undefined)).rejects.toThrow("not a regular file");
await expect(readExactSessionArtifact(workspaceRoot, "large.txt", undefined)).rejects.toThrow("too-large");
await expect(readSessionArtifactPrefix(workspaceRoot, "large.txt", undefined, 1_048_576)).resolves.toMatchObject({ size: 1_048_576, truncated: true });

const aborted = new AbortController();
const handle = { read: vi.fn(async () => { aborted.abort(); return { bytesRead: 1 }; }), close: vi.fn(async () => undefined) };
await expect(readWithInjectedOpen(workspaceRoot, "extensionless-graph", undefined, aborted.signal, handle)).rejects.toBeInstanceOf(AbortedError);
expect(handle.close).toHaveBeenCalledOnce();
expect(reply.send).not.toHaveBeenCalled();
```

The route assertions must include a denied external path, traversal, request-path NUL, file-byte NUL, invalid UTF-8, extensionless UTF-8, directory, absent file, full oversize, truncated prefix, `file://localhost`, `/tmp/a.txt#section`, local alias, and each error-table row. Each assertion must compare both the HTTP status and `{ error: { code, message } }`, including `denied`/403, `not-found`/404, `unsupported`/415, `too-large`/413, `malformed`/400, `session-mismatch`/409, and `unavailable`/502.

- [ ] **Step 2: Run the focused test and confirm it fails**

Run `npm test -- --run src/server/sessionArtifactRoutes.test.ts`. Expected result is a missing-module failure for the new reader and route.

- [ ] **Step 3: Write the minimal implementation**

Implement the reader with `resolveWorkspacePathAccessTarget(cwd, path, pathAccess)`, `stat` before `open`, regular-file validation, exact byte reads, `TextDecoder("utf-8", { fatal: true })`, NUL rejection, `createHash("sha256")`, and a `finally` close. Call `throwIfArtifactReadAborted(signal)` before path resolution, after `stat`, before opening, after opening, before and after each asynchronous read, before decoding, and before hashing. A full reader rejects `stat.size > 2 * 1024 * 1024` before opening. A prefix reader reads at most `maxBytes`, uses `stat.size > maxBytes` for `truncated`, and hashes exactly the returned prefix. A full response always has `truncated: false`. `mediaType` is `text/markdown` for Markdown names, `application/json` for JSON names, and `text/plain` for other accepted text.

Implement the route query contract with exact fields `cwd`, `path`, optional `mode`, and optional `maxBytes`. Reject duplicates, unknown fields, empty values, a NUL request path, malformed ids, `mode=read&maxBytes=...`, missing or out-of-range probe bytes, and non-integer bytes with code `malformed` and HTTP 400. Use the existing session id bounds of 512 and cwd bounds of 32 KiB. Create `createReplyDisconnectScope(reply)` first, call the owning daemon's locator with the normalized cwd hint, require exact id equality, then call `pathAccessForCwd(locator.cwd, projects, workspaces, config)`, then call the selected reader with `locator.cwd`. Never resolve policy or read a file before locator success.

Map failures exactly. `PathAccessTargetNotFoundError`, `ENOENT`, and `ENOTDIR` become `not-found`/404. `PathAccessRootError` becomes `unavailable`/500 before errno inspection. Denial messages become `denied`/403 with the approved message. Non-regular, binary, invalid UTF-8, and file-byte NUL become `unsupported`/415. Full oversize becomes `too-large`/413. Locator absence becomes `not-found`/404, exact-id mismatch becomes `session-mismatch`/409, and daemon or remote transport errors become `unavailable`/502. Do not expose filesystem paths or raw daemon errors.

Register `registerSessionArtifactRoutes(app, projects, workspaces, sessionDaemon, config, "/api")` and the same call for `"/api/machines/local"`. Add exactly `{ method: "GET", path: "/session-artifacts/:sessionId" }` to `FEDERATED_HTTP_ROUTES`. Preserve the two aliases and remote proxy forwarding.

- [ ] **Step 4: Run the focused test, then typecheck**

Run `npm test -- --run src/server/sessionArtifactRoutes.test.ts`, `npm test -- --run src/server/app.remoteProxy.test.ts`, and `npm test -- --run src/server/sessiond/sessionProxyRoutes.test.ts`. Expected result is PASS for locator-first ordering, exact bytes, BOM, policy, all status mappings, cancellation, aliases, and federation. Run `npm run typecheck`. Expected result is PASS.

- [ ] **Step 5: Commit the task**

```bash
git add src/server/sessionArtifactReader.ts src/server/sessionArtifactRoutes.ts src/server/sessionArtifactRoutes.test.ts src/server/app.ts src/shared/federatedRoutes.ts src/server/app.remoteProxy.test.ts src/server/sessiond/sessionProxyRoutes.test.ts
git commit -m "feat(server): add authorized session artifact reads"
```

### Acceptance

- The route calls the locator before `pathAccessForCwd()` and before any filesystem read.
- The returned locator cwd is the only filesystem root. The caller's cwd hint never authorizes a path.
- `mode=read` rejects files above 2 MiB with `too-large`/413. `mode=probe&maxBytes=1048576` returns a 1 MiB prefix with `truncated: true`.
- Extensionless valid UTF-8 is accepted. A `.txt` NUL file, invalid UTF-8, directory, and other non-regular file return `unsupported`/415.
- A request-path NUL returns `malformed`/400. A file-byte NUL returns `unsupported`/415.
- `size` and `sha256` include the UTF-8 BOM bytes and match the exact returned bytes.
- `file://localhost` and fragment-bearing local targets are canonicalized before the route call, while their display targets remain unchanged.
- Abort closes an opened handle and sends no HTTP response.
- `/api/session-artifacts/:sessionId` and `/api/machines/local/session-artifacts/:sessionId` both work, and the federated entry is present.

## Task 4: Application-relative artifact paths and parser

**Lane:** client

**Depends on:** 1

**Implementer tier:** Advanced

**Files:**

- Modify: `src/client/src/api/urls.ts:1-60` with the three unresolved application-relative path helpers.
- Modify: `src/client/src/api/clients.ts:1-108,453-533` with session link, locator, and artifact adapters.
- Modify: `src/client/src/api/parsers.ts:1-70,570-610` with strict link, locator, and nested artifact response parsing.
- Modify: `src/client/src/api.ts:1-17` to export the capability parser and shared response types.
- Modify: `src/client/src/api/urls.test.ts:1-70` with exact nested-deployment path assertions.
- Modify: `src/client/src/api/federatedRouteContract.test.ts:35-115,650-760` with encoded local and remote path scenarios.
- Test: `src/client/src/api/sessionArtifactApi.test.ts`.
- Test: `src/client/src/api/parsers.sessionArtifact.test.ts`.

**Interfaces:**

- Consumes the Task 1 canonicalizer and public link types.

```ts
canonicalSessionLinkTarget(raw: string): CanonicalSessionLinkTarget | undefined;

interface PluginSessionLink {
  target: string;
  kind: "file" | "url";
  sessionId: string;
  branchEpoch: number;
}
```

- Produces these exact unresolved path helpers.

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

- Produces client adapters with these exact signatures and semantics. `sessionsApi.links(session, machineId, signal)` returns `Promise<SessionLinksResponse>`, `sessionsApi.locator(session, machineId, signal)` returns `Promise<SessionLocatorResponse>`, and the two artifact adapters preserve nested error codes and response status.

```ts
sessionsApi.artifactProbe(
  link: PluginSessionLink,
  machineId: string,
  cwd: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<PluginSessionProbeResult>;

sessionsApi.artifactRead(
  link: PluginSessionLink,
  machineId: string,
  cwd: string,
  bypassCache: boolean,
  signal?: AbortSignal,
): Promise<PluginSessionArtifactResult>;
```

- Produces this exact parser signature.

```ts
export function parseSessionArtifactResponse(
  value: unknown,
  link: PluginSessionLink,
  status: number,
): PluginSessionArtifactResult;
```

### Fixtures

Use these exact path inputs.

```ts
const machineId = "remote /?";
const sessionId = "session /?";
const cwd = "/repo with spaces/?";
const externalTarget = "/tmp/space file.txt";
const encodedTarget = "file:///tmp/a%2520b.txt";
const fragmentTarget = "/tmp/a.txt#section";
```

The exact expected unresolved references are:

```ts
expect(sessionLinksPath(machineId, sessionId, cwd)).toBe(
  "api/machines/remote%20%2F%3F/sessions/session%20%2F%3F/links?cwd=%2Frepo+with+spaces%2F%3F",
);
expect(sessionLocatorPath(machineId, sessionId, cwd)).toBe(
  "api/machines/remote%20%2F%3F/sessions/session%20%2F%3F/locator?cwd=%2Frepo+with+spaces%2F%3F",
);
expect(sessionArtifactPath(machineId, sessionId, externalTarget, { cwd, mode: "probe", maxBytes: 8192 })).toBe(
  "api/machines/remote%20%2F%3F/session-artifacts/session%20%2F%3F?cwd=%2Frepo+with+spaces%2F%3F&path=%2Ftmp%2Fspace+file.txt&mode=probe&maxBytes=8192",
);
```

Use this exact nested success body and errors.

```ts
const successBody = {
  path: "extensionless-graph",
  content: "PROGRESS 1/2\n├─ build done\n",
  size: 30,
  modifiedAt: "2026-11-22T00:00:00.000Z",
  sha256: "a".repeat(64),
  mediaType: "text/plain",
  truncated: false,
};
const deniedBody = {
  error: {
    code: "denied",
    message: "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.",
  },
};
const malformedPlainBody = { error: "plain text is not accepted" };
```

### TDD steps

- [ ] **Step 1: Write the failing tests**

Add exact URL assertions to `src/client/src/api/urls.test.ts`.

```ts
it("keeps session link paths application-relative and encodes every dynamic value", () => {
  expect(sessionLinksPath("remote /?", "session /?", "/repo with spaces/?")).toBe(
    "api/machines/remote%20%2F%3F/sessions/session%20%2F%3F/links?cwd=%2Frepo+with+spaces%2F%3F",
  );
  expect(sessionLocatorPath("remote /?", "session /?", "/repo with spaces/?")).toBe(
    "api/machines/remote%20%2F%3F/sessions/session%20%2F%3F/locator?cwd=%2Frepo+with+spaces%2F%3F",
  );
  expect(sessionArtifactPath("remote /?", "session /?", "/tmp/space file.txt", { cwd: "/repo with spaces", mode: "probe", maxBytes: 8192 })).toBe(
    "api/machines/remote%20%2F%3F/session-artifacts/session%20%2F%3F?cwd=%2Frepo+with+spaces&path=%2Ftmp%2Fspace+file.txt&mode=probe&maxBytes=8192",
  );
});

it("does not resolve a helper path and sends an empty cwd only when options are omitted", () => {
  expect(sessionArtifactPath("local", "s1", "/tmp/a.txt")).toBe(
    "api/machines/local/session-artifacts/s1?cwd=&path=%2Ftmp%2Fa.txt",
  );
});
```

Add parser assertions.

```ts
expect(parseSessionArtifactResponse(successBody, link, 200)).toMatchObject({
  ok: true,
  link,
  text: successBody.content,
  size: successBody.size,
  sha256: successBody.sha256,
  modifiedAt: successBody.modifiedAt,
  mediaType: successBody.mediaType,
  fetchedAt: expect.any(String),
});
expect(parseSessionArtifactResponse(deniedBody, link, 403)).toEqual({
  ok: false,
  link,
  error: {
    code: "denied",
    message: deniedBody.error.message,
    status: 403,
  },
});
expect(parseSessionArtifactResponse(malformedPlainBody, link, 502)).toEqual({
  ok: false,
  link,
  error: { code: "unavailable", message: "The session or file service is unavailable.", status: 502 },
});
```

const link = (input: { target: string; kind: "file" | "url" }): PluginSessionLink => ({
  id: `${input.kind}\u0000${input.target}`,
  target: input.target,
  kind: input.kind,
  occurrences: 1,
  firstOrdinal: { message: 1, part: 0, match: 0 },
  lastOrdinal: { message: 1, part: 0, match: 0 },
  sessionId: "session-1",
  branchEpoch: 1,
  source: { kind: "assistant" },
});
const lastArtifactRequestPath = (): string => String(vi.mocked(requestJson).mock.calls.at(-1)?.[0]);

Add these exact adapter assertions.

```ts
const fileLink = link({ target: "file://localhost/tmp/a.txt", kind: "file" });
await sessionsApi.artifactRead(fileLink, "local", "/repo with spaces", false);
expect(requestJson).toHaveBeenCalledWith(
  "api/machines/local/session-artifacts/session-1?cwd=%2Frepo+with+spaces&path=%2Ftmp%2Fa.txt",
  expect.anything(),
);

const fragmentLink = link({ target: "/tmp/a.txt#section", kind: "file" });
await sessionsApi.artifactRead(fragmentLink, "local", "/repo", false);
expect(lastArtifactRequestPath()).toContain("path=%2Ftmp%2Fa.txt");
expect(fragmentLink.target).toBe("/tmp/a.txt#section");

const encodedLink = link({ target: "file:///tmp/a%2520b.txt", kind: "file" });
await sessionsApi.artifactRead(encodedLink, "local", "/repo", false);
expect(lastArtifactRequestPath()).toContain("path=%2Ftmp%2Fa%2520b.txt");

await expect(sessionsApi.artifactRead(link({ target: "/outside/denied.txt", kind: "file" }), "local", "/repo", false)).resolves.toMatchObject({
  ok: false,
  error: { code: "denied", status: 403 },
});
await expect(sessionsApi.artifactRead(fileLink, "local", "/repo", false)).resolves.toMatchObject({
  ok: false,
  error: { code: "unavailable" },
});
```

The adapter tests stub `requestJson()` with the exact `successBody`, `deniedBody`, and a rejected transport promise. They assert that an undefined canonical target returns `{ ok: false, error: { code: "malformed" } }` without calling `requestJson()`, and that a URL link uses `link.target` as its route path while local file links use the canonical `result.path`.

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run src/client/src/api/urls.test.ts`. Expected result is missing helper failures. Run `npm test -- --run src/client/src/api/parsers.sessionArtifact.test.ts`. Expected result is a missing parser failure. Run `npm test -- --run src/client/src/api/sessionArtifactApi.test.ts`. Expected result is missing adapter or path-helper failures.

- [ ] **Step 3: Write the minimal implementation**

Implement each helper without `resolveAppUrl()` and without a leading slash.

```ts
export function sessionLinksPath(machineId: string, sessionId: string, cwd: string): string {
  const params = new URLSearchParams({ cwd });
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId)}/links?${params.toString()}`;
}

export function sessionLocatorPath(machineId: string, sessionId: string, cwd: string): string {
  const params = new URLSearchParams({ cwd });
  return `api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId)}/locator?${params.toString()}`;
}

export function sessionArtifactPath(
  machineId: string,
  sessionId: string,
  path: string,
  options?: { cwd: string; mode?: "read" | "probe"; maxBytes?: number },
): string {
  const params = new URLSearchParams({ cwd: options?.cwd ?? "", path });
  if (options?.mode !== undefined) params.set("mode", options.mode);
  if (options?.maxBytes !== undefined) params.set("maxBytes", String(options.maxBytes));
  return `api/machines/${encodeURIComponent(machineId)}/session-artifacts/${encodeURIComponent(sessionId)}?${params.toString()}`;
}
```

Add strict `parseSessionLinksResponse()` and `parseSessionLocatorResponse()` validation for contract version, string fields, non-negative integer sequence/revision/message counts, tuple ordinals below 1,000, link kinds, source kinds, lower-case 64-hex evidence, and `oldestScannedIndex` of `-1` or a non-negative integer. Add `parseSessionArtifactResponse()` so 2xx bodies require `path`, `content`, `size`, `sha256`, `modifiedAt`, and `truncated`, and validate optional `mediaType` as a string when supplied. Omitted media metadata remains absent in full-read and probe results. Non-2xx bodies accept only `{ error: { code, message, status? } }`. Fill omitted error status from the response status. Unknown codes, plain `{ error: string }`, malformed success bodies, unparsable bodies, and transport exceptions become `unavailable` with `The session or file service is unavailable.`. The parser must never pass `HttpRequestError.statusText` to the capability result.

Add `sessionsApi.links()` and `sessionsApi.locator()` using the path helpers and `request()`. Add the artifact adapter using `requestJson()`. For local file reads, call `canonicalSessionLinkTarget(link.target)`, return a `malformed` result without a route call when it returns `undefined`, pass `result.path` for file links, pass `link.target` for URL links, and always supply the selected snapshot cwd to `sessionArtifactPath()`.

- [ ] **Step 4: Run the focused tests, then typecheck**

Run `npm test -- --run src/client/src/api/urls.test.ts`, `npm test -- --run src/client/src/api/parsers.sessionArtifact.test.ts`, and `npm test -- --run src/client/src/api/sessionArtifactApi.test.ts`. Expected result is PASS, including the exact encoded path strings, nested error preservation, `file://localhost`, fragment removal for reads, denied external paths, and `%2520` round-trip. Run `npm run typecheck`. Expected result is PASS.

- [ ] **Step 5: Commit the task**

```bash
git add src/client/src/api/urls.ts src/client/src/api/clients.ts src/client/src/api/parsers.ts src/client/src/api.ts src/client/src/api/urls.test.ts src/client/src/api/federatedRouteContract.test.ts src/client/src/api/sessionArtifactApi.test.ts src/client/src/api/parsers.sessionArtifact.test.ts
git commit -m "feat(client): add session artifact API boundaries"
```

### Acceptance

- Every helper returns an application-relative path with encoded dynamic segments and `URLSearchParams` query values.
- `resolveAppUrl()` is absent from all three helpers, and `request()` or `requestJson()` performs the single browser-boundary resolution.
- `parseSessionArtifactResponse()` preserves nested `denied`/403 and `not-found`/404 data, fills omitted status, and maps malformed or transport failures to `unavailable`.
- `file://localhost/tmp/a.txt` and `/tmp/a.txt#section` both pass `/tmp/a.txt` as the route path while retaining the original display target.
- `file:///tmp/a%2520b.txt` is decoded once to `/tmp/a%20b.txt` and never to `/tmp/a b.txt`.
- Encoded remote machine, session, cwd, path, spaces, and query values match the exact expected strings.

## Task 5: Session link controller and host wiring

**Lane:** client

**Depends on:** 1, 2, and 4

**Implementer tier:** Capable

**Files:**

- Create: `src/client/src/controllers/sessionLinksController.ts`.
- Test: `src/client/src/controllers/sessionLinksController.test.ts`.
- Modify: `src/client/src/controllers/sessionController.ts:13-25,100-117,241-360,383-403,525-645,1320-1338,2371-2495,2560-2590` for the observer contract, lifecycle calls, event boundary, socket incarnation forwarding, and resync/discard handling.
- Modify: `src/client/src/components/PiWebUiApp.ts:1-70,294-350,3685-3760` to construct one controller, inject it into `SessionController`, and expose the same reference in runtime and Activity Rail contexts.
- Modify: `src/client/src/sessionSocket.ts:19-78` to verify and preserve the existing `onReconnect?: () => void` and `onIncarnation?: (socketIncarnation: number) => void` signature.
- Modify: `src/client/src/sessionSocket.test.ts:1-231` with the real callback-signature assertion.
- Modify: `src/client/src/components/PiWebUiApp.activityRail.test.ts:1-380` with stable-reference assertions.
- Modify: `src/client/src/plugins/registry.test.ts:1-70` with capability-context coverage for the optional service.

**Interfaces:**

- Consumes these exact Task 1 public types.

```ts
PluginSessionLinkSnapshot;
PluginSessionLink;
PluginSessionProbeResult;
PluginSessionArtifactResult;
PluginSessionLinks;
PluginSessionArtifactErrorCode;
```

- Consumes these exact Task 2 wire types.

```ts
SessionLinksResponse;
SessionLinkRecord;
```

- Consumes these exact Task 4 adapters.

```ts
sessionsApi.links(session, machineId, signal): Promise<SessionLinksResponse>;
sessionsApi.locator(session, machineId, signal): Promise<SessionLocatorResponse>;
parseSessionArtifactResponse(value: unknown, link: PluginSessionLink, status: number): PluginSessionArtifactResult;
```

- Produces this exact controller dependency interface and class.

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

- Produces this exact observer interface in `sessionController.ts`.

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

### Fixtures

Use this exact authoritative wire response in controller tests.

```ts
const authoritative: SessionLinksResponse = {
  contractVersion: 1,
  sessionId: "session-1",
  cwd: "/repo",
  seq: 10,
  readRevision: 1,
  messageCount: 4,
  links: [{
    id: "file\u0000/tmp/graph.txt",
    target: "/tmp/graph.txt",
    kind: "file",
    occurrences: 1,
    firstOrdinal: { message: 3, part: 0, match: 0 },
    lastOrdinal: { message: 3, part: 0, match: 0 },
    sessionId: "session-1",
    source: { kind: "assistant" },
  }],
  truncated: false,
  oldestScannedIndex: 0,
};
```

Use these exact live events.

```ts
const liveAssistant = { type: "message.end", message: { role: "assistant", content: "[new](/tmp/new.txt)" }, seq: 11 } as const;
const liveToolEnd = { type: "tool.end", toolName: "read", toolCallId: "tool-1", text: "[graph](/tmp/graph.txt)", isError: false, seq: 12 } as const;
const liveToolResult = { type: "message.end", message: { role: "toolResult", toolCallId: "tool-1", toolName: "read", content: [{ type: "text", text: "[graph](/tmp/graph.txt)" }] }, seq: 13 } as const;
const liveShellStart = { type: "shell.start", command: "printf ''", excludeFromContext: false, seq: 14 } as const;
const liveShellEnd = { type: "shell.end", output: "", exitCode: 0, cancelled: false, truncated: false, seq: 15 } as const;
```

const F = "f".repeat(64);
const D = "d".repeat(64);
const rawToolResult = {
  role: "toolResult",
  toolCallId: "tool-1",
  toolName: "read",
  content: [{ type: "text", text: "[graph](/tmp/graph.txt)" }],
  details: { diff: "must not be projected" },
};
const bashExecution = {
  role: "bashExecution",
  command: "cat /tmp/full-output.log",
  excludeFromContext: false,
  output: "",
  exitCode: 0,
  cancelled: false,
  truncated: false,
  fullOutputPath: "/tmp/full-output.log",
};
const pmFullRenderMessage = {
  role: "assistant",
  content: `[Progress graph](</abs/state/reports/progress-12-main-${F}-${D}.txt>)\nFingerprint: sha256:${F}\nRender: #12 | boundary: ready | mode: full`,
};
const pmCitationMessage = {
  role: "assistant",
  content: `[graph](/abs/state/reports/progress-12-main-${F}-${D}.txt)\nFingerprint: sha256:${F}`,
};
const nonPmGraphMessage = { role: "assistant", content: "[build](/tmp/non-pm-graph)" };
const extensionlessGraphMessage = { role: "assistant", content: "[latest](/tmp/latest-graph)" };
const fileLocalhostMessage = { role: "assistant", content: "[local](file://localhost/tmp/a.txt)" };
const encodedPathMessage = { role: "assistant", content: "[space](file:///tmp/a%2520b.txt)" };
const deniedExternalPathMessage = { role: "assistant", content: "[external](/outside/denied.txt)" };

Use these exact fixtures in the delayed live-versus-restored identity tests. `rawToolResult` is the restored tool result, `bashExecution` is the restored bash record, `pmFullRenderMessage` and `pmCitationMessage` carry the PM `<F>`/`<D>` evidence shapes, `nonPmGraphMessage` and `extensionlessGraphMessage` are content candidates, `fileLocalhostMessage` exercises local file URL canonicalization, `encodedPathMessage` exercises one-pass `%2520` decoding, and `deniedExternalPathMessage` exercises capability-facing denial without a direct filesystem read.

### TDD steps

- [ ] **Step 1: Write the failing tests**

Create `src/client/src/controllers/sessionLinksController.test.ts` with a deferred-link adapter and exact assertions for the state machine.

```ts
it("publishes loading, authoritative links, frozen snapshots, and idle on deselection", async () => {
  const controller = new SessionLinksController(dependencies);
  const revisions: number[] = [];
  controller.subscribe(() => revisions.push(controller.snapshot().revision));
  observer.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
  expect(controller.snapshot()).toMatchObject({ status: "loading", machineId: "local", sessionId: "session-1", sessionCwd: "/repo", links: [], branchEpoch: 1 });
  await flush();
  expect(controller.snapshot()).toMatchObject({ status: "ready", messageCount: 4, links: authoritative.links, truncated: false });
  const ready = controller.snapshot();
  expect(Object.isFrozen(ready)).toBe(true);
  expect(controller.snapshot()).toBe(ready);
  observer.deselected();
  expect(controller.snapshot()).toMatchObject({ status: "idle", machineId: "", sessionId: "", sessionCwd: "", branchEpoch: 0, messageCount: 0, links: [], truncated: false });
  expect(revisions.length).toBeGreaterThan(0);
});
```

Add these exact lifecycle and observer assertions.

```ts
observer.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
expect(observer.selected).toHaveBeenCalledWith({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
observer.branchReplaced({ machineId: "local", sessionId: "session-1" });
expect(controller.snapshot()).toMatchObject({ status: "loading", links: [], branchEpoch: 2 });
observer.reconnected({ machineId: "local", sessionId: "session-1", socketIncarnation: 2 });
expect(observer.reconnected).toHaveBeenCalledWith({ machineId: "local", sessionId: "session-1", socketIncarnation: 2 });
observer.sessionLinksIncarnation({ machineId: "local", sessionId: "session-1", socketIncarnation: 2 });
expect(observer.sessionLinksIncarnation).toHaveBeenCalledBefore(deferredLinksRead);
observer.subscribed({ machineId: "local", sessionId: "session-1" });
expect(observer.subscribed).toHaveBeenCalledOnce();
expect(observer.liveEvent).not.toHaveBeenCalledWith(expect.anything(), { type: "session.subscribed" }, expect.anything());
observer.joinOverflow({ machineId: "local", sessionId: "session-1" });
expect(observer.joinOverflow).toHaveBeenCalledOnce();
observer.discarded({ machineId: "local", sessionId: "session-1" });
expect(observer.discarded).toHaveBeenCalledOnce();

for (const event of [liveAssistant, liveToolEnd, liveShellStart, liveShellEnd] as const) {
  observer.liveEvent({ machineId: "local", sessionId: "session-1" }, event, { socketIncarnation: 1, seq: event.seq });
}
expect(observer.liveEvent).toHaveBeenCalledTimes(4);
observer.liveEvent({ machineId: "local", sessionId: "session-1" }, liveToolResult, { socketIncarnation: 1, seq: liveToolResult.seq });
expect(observer.liveEvent).toHaveBeenCalledTimes(5);

const beforeEarlier = controller.snapshot();
await sessionController.loadEarlierMessages();
expect(controller.snapshot().revision).toBe(beforeEarlier.revision);
```

The fake observer also records `session.subscribed`, `joinOverflow`, `reconnected`, `sessionLinksIncarnation`, and `discarded` calls. A separate test sends `assistant.delta`, `assistant.thinking.delta`, `tool.start`, `tool.update`, `status.update`, and `activity.update` and asserts that none reaches `liveEvent()`.

Add these exact merge assertions.

```ts
expect(snapshot.links.find((link) => link.target === "/tmp/graph.txt")?.occurrences).toBe(1);
expect(snapshot.links.find((link) => link.target === "/tmp/new.txt")?.lastOrdinal).toEqual({ message: 4, part: 0, match: 0 });
expect(snapshot.status).toBe("incomplete");
expect(snapshot.incompleteReason).toBe("journal-overflow");
expect(snapshot.truncated).toBe(true);
```

Deliver a live repeat with `liveSeq > 10` and assert that rebasing uses `{ message: authoritative.messageCount + pendingIndex, part: 0, match: 0 }`, preserves the newer last ordinal, and adds exactly one occurrence. Deliver `liveToolEnd` already represented by `authoritative` and assert the row still has `occurrences: 1`, never 2. Deliver a live completion with `seq: 11` during a delayed response and assert it is added once. Deliver `seq: 10` at or below the transcript join watermark and assert it is observed once by the links observer.

Add the exact socket signature test in `src/client/src/sessionSocket.test.ts`.

```ts
const onIncarnation = vi.fn();
const onReconnect = vi.fn();
socket.connect(session, vi.fn(), onReconnect, "local", undefined, onIncarnation);
openFirstSocket();
closeFirstSocket();
openRetrySocket();
expect(onIncarnation).toHaveBeenNthCalledWith(1, 1);
expect(onIncarnation).toHaveBeenNthCalledWith(2, 2);
expect(onReconnect).toHaveBeenCalledWith();
```

Add controller wiring assertions that `selectedSessionObserver` receives `sessionLinksIncarnation()` before the join read is admitted, that `session.subscribed` reaches only `subscribed()` and not `liveEvent()`, and that a join overflow reaches only `joinOverflow()`.

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run src/client/src/controllers/sessionLinksController.test.ts`. Expected result is a missing-module failure. Run `npm test -- --run src/client/src/sessionSocket.test.ts`. Expected result is a missing observer-wiring assertion or missing test seam. Run `npm test -- --run src/client/src/components/PiWebUiApp.activityRail.test.ts`. Expected result is failure because no stable `sessionLinks` reference exists in the runtime contexts.

- [ ] **Step 3: Write the minimal implementation**

Implement one controller with an internal identity `(machineId, sessionId, branchEpoch, incarnationKey)`, `indexRevision`, `resolverRevision`, `AbortController`s, frozen snapshots, a subscriber set, and a live journal. Use these exact bounds and sentinel.

```ts
const MAX_LIVE_JOURNAL_EVENTS = 2_000;
const MAX_LIVE_JOURNAL_BYTES = 4 * 1024 * 1024;
const DEFAULT_PROBE_BYTES = 8_192;
const LIVE_MESSAGE_SENTINEL = 2_147_483_647;
```

`selected()` increments `branchEpoch`, aborts all prior index/probe/read/resolver/cache work, clears links, publishes `loading`, resets the read baseline, and starts the daemon read. `branchReplaced()` increments `branchEpoch`, clears links immediately in a published loading snapshot, aborts all feature work, and reads again without calling `selected()` a second time. `deselected()` aborts all work and publishes the exact idle shape. `refresh()` aborts only the current index operation and resolves after the authoritative response is published.

`SessionControllerDependencies` must gain `selectedSessionObserver?: SelectedSessionObserver`. Call `selected()` at the beginning of daemon-backed `selectSession()` after incrementing `selectionSeq` and before socket/read admission. Call `deselected()` after `clearActiveSession()` clears the active state. Call `branchReplaced()` on tree navigation, Edit from here, reload, and restore before the same-identity reselection read. Call `liveEvent()` at the top of `applyEvent()` only for the six specified event types, before notification handling, watermark filtering, buffering, or transcript mutation. Route `session.subscribed` only to `subscribed()`. Route join overflow only to `joinOverflow()`. Route `resyncRequired` and explicit discard to `discarded()` before rereading. Forward every socket incarnation through `sessionLinksIncarnation()` before join-read admission, and call `reconnected()` from the no-argument reconnect callback with the latest recorded incarnation.

The controller must track `lastPublishedReadRevision` per `(machineId, sessionId, branchEpoch, incarnationKey)`. Reset the baseline to `-1` when `incarnationKey` changes, including the first successful open and a daemon restart before the first open. Refuse equal or older revisions in the same identity. Stamp `branchEpoch` onto every authoritative `SessionLinkRecord` and live row.

After a response with `seq = S`, drop live rows with `liveSeq <= S` without summing, rebase each row with `liveSeq > S` to `{ message: response.messageCount + pendingIndex, part: 0, match: n }` before comparing ordinals, and conservatively treat `liveSeq === undefined` as post-response. Merge surviving rows by canonical target using minimum first ordinal, maximum last ordinal, sum of surviving occurrences, greater-last-ordinal label/source, and greater-verification-ordinal evidence. Retain and replay only journal entries with `seq > response.seq` in ascending sequence order.

Set `incompleteReason: "scan-budget"` for an authoritative `truncated` response. On 2,000 events or 4 MiB serialized event bytes, drop the journal, publish `incomplete` with `incompleteReason: "journal-overflow"`, and rescan. Resolve stale links with `stale` before any read. Freeze each changed snapshot, store it before notifying listeners, and increment `revision` exactly once per changed snapshot.

The existing `SessionSocket.connect()` implementation remains unchanged. The controller uses its existing `onReconnect?: () => void` and `onIncarnation?: (socketIncarnation: number) => void` callbacks, records the latest incarnation delivered by `onIncarnation`, and forwards that value when the no-argument reconnect callback fires.

Construct `SessionLinksController` before `SessionController` in `PiWebUiApp`, pass its observer to `SessionControllerDependencies`, and put the same object reference in `createPluginRuntimeContextForOrigin()` as `sessionLinks`. `createActivityRailContext()` must spread that runtime context without replacing the reference. The registry scopes must preserve the reference through rerenders and plugin contributions.

Implement the host URL reader policy required by `urlProbe` and `urlRead` in the controller's adapter seam. Accept only `http:` and `https:`, use `fetch(url, { credentials: "omit", redirect: "follow", signal, cache })`, enforce a 10 s total and 5 s header deadline, reject redirects whose final `Response.url` is not HTTP(S), accept only `text/*`, `application/json`, and `application/x-ndjson`, use fatal UTF-8 decoding, cap probes at `maxBytes + 1`, cap reads at 2 MiB, cancel overflowing bodies, map rejected fetches to `network`, and never emit `cors`. Use `cache: "default"` normally and `cache: "no-store"` for refresh or `bypassCache: true`.

- [ ] **Step 4: Run the focused tests, then typecheck**

Run `npm test -- --run src/client/src/controllers/sessionLinksController.test.ts`, `npm test -- --run src/client/src/sessionSocket.test.ts`, and `npm test -- --run src/client/src/components/PiWebUiApp.activityRail.test.ts`. Expected result is PASS for all lifecycle, watermark, journal, incarnation, identity, stale, cancellation, URL policy, observer boundary, and stable-reference assertions. Run `npm run typecheck`. Expected result is PASS.

- [ ] **Step 5: Commit the task**

```bash
git add src/client/src/controllers/sessionLinksController.ts src/client/src/controllers/sessionLinksController.test.ts src/client/src/controllers/sessionController.ts src/client/src/components/PiWebUiApp.ts src/client/src/sessionSocket.test.ts src/client/src/components/PiWebUiApp.activityRail.test.ts src/client/src/plugins/registry.test.ts
git commit -m "feat(client): wire session link snapshots to selection"
```

### Acceptance

- Selection, machine changes, branch replacement, reconnect, discard, join overflow, resync, and deselection abort obsolete work before publishing their next state.
- `session.subscribed` triggers exactly one fresh daemon read without clearing the current snapshot, and never reaches `liveEvent()`.
- Observer calls happen before transcript watermark filtering and before `StreamEventBuffer` enqueueing.
- A live `tool.end` already covered by an authoritative response is replaced with one occurrence, and a post-watermark repeat is rebased and added once.
- Equal or older `readRevision` responses for the same identity are refused, while a changed incarnation baseline accepts a restarted daemon's first revision.
- Authoritative records carry the current `branchEpoch`; stale links return `stale` without a file or URL read.
- Journals stop at 2,000 events or 4 MiB, overflow publishes `incomplete` with `journal-overflow`, and the subsequent rescan establishes the authoritative snapshot.
- Snapshots are frozen, object identity is stable between revisions, and listeners run after the stored snapshot changes.
- `PiWebUiApp` exposes exactly one `SessionLinksController` reference to runtime and Activity Rail contexts across rerenders.
- URL reads enforce HTTP(S), redirect, media type, UTF-8, byte, deadline, cache, and abort rules.

## Task 6: Bundled session-graph Activity Rail activity

**Lane:** plugin

**Depends on:** 1, 2, and 5

**Implementer tier:** Advanced

**Files:**

- Create: `pi-webui-plugins/session-graph/package.json`.
- Create: `pi-webui-plugins/session-graph/pi-webui-plugin.ts`.
- Create: `pi-webui-plugins/session-graph/graphResolver.ts`.
- Create: `pi-webui-plugins/session-graph/linkedGraphElement.ts`.
- Test: `pi-webui-plugins/session-graph/linkedGraph.test.ts`.
- Test: `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`.

**Interfaces:**

- Consumes the exact Task 1 public capability.

```ts
export interface PluginRuntimeContext {
  // all existing members remain unchanged
  sessionLinks?: PluginSessionLinks;
}

export interface PluginSessionLinks {
  snapshot(): PluginSessionLinkSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  probe(link: PluginSessionLink, options?: { maxBytes?: number; signal?: AbortSignal }): Promise<PluginSessionProbeResult>;
  read(link: PluginSessionLink, options?: { bypassCache?: boolean; signal?: AbortSignal }): Promise<PluginSessionArtifactResult>;
}
```

The consumed `PluginSessionLinkSnapshot`, `PluginSessionLink`, `PluginSessionArtifactResult`, and `PluginSessionArtifactErrorCode` declarations are the exact declarations in the public capability contract. `PluginSessionLink` includes `target`, `kind`, `lastOrdinal`, `sessionId`, `branchEpoch`, `source`, and optional `verification` fields.

- Consumes the exact controller behavior from Task 5. `snapshot()` returns `PluginSessionLinkSnapshot`, `subscribe()` returns an unsubscribe function, `refresh()` resolves after authoritative merge, and `probe()`/`read()` return `stale` for another session or branch epoch.

- Produces the exact resolver contract.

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

- Produces this exact package metadata.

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

- Produces a default plugin export `{ apiVersion: 1, name: "Session Graph", activate }`, plugin id `session-graph`, Activity Rail id `session.graph`, title `Progress graph`, and body `<session-linked-graph>`.

### Fixtures

Use these exact graph and evidence fixtures in `linkedGraph.test.ts`.

```ts
const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderTarget = `/abs/state/reports/progress-12-main-${F}-${D}.txt`;
const pmFullRenderText = `Render: #12 | boundary: ready | mode: full\n│ SESSION SOURCE\n├─ Design ····· done\n└─ Lanes 0/9 pending\nPROGRESS done: 3/4`;
const pmFullRenderLink: PluginSessionLink = {
  id: `file\u0000${pmFullRenderTarget}`,
  target: pmFullRenderTarget,
  label: "Progress graph",
  kind: "file",
  occurrences: 1,
  firstOrdinal: { message: 12, part: 0, match: 0 },
  lastOrdinal: { message: 12, part: 0, match: 0 },
  sessionId: "session-1",
  branchEpoch: 1,
  source: { kind: "assistant" },
  verification: { digest: D, fingerprint: F, ordinal: { message: 12, part: 0, match: 0 } },
};
const pmCitationMessage = `[graph](${pmFullRenderTarget})\nFingerprint: sha256:${F}`;
const nonPmGraphText = `Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4`;
const extensionlessGraphTarget = "/tmp/latest-graph";
const urlGraphTarget = "https://graphs.example.test/latest";
const graphlessPmNamedText = "A report containing ordinary prose.";
```

Create these exact resolver test helpers before the assertions.

```ts
function linkFor(target: string, ordinal: number, kind: "file" | "url" = "file"): PluginSessionLink {
  return {
    id: `${kind}\u0000${target}`,
    target,
    kind,
    occurrences: 1,
    firstOrdinal: { message: ordinal, part: 0, match: 0 },
    lastOrdinal: { message: ordinal, part: 0, match: 0 },
    sessionId: "session-1",
    branchEpoch: 1,
    source: { kind: "assistant" },
  };
}

function snapshotFor(target: string, linkText = target): PluginSessionLinkSnapshot {
  const link = linkFor(target, 1, target.startsWith("http") ? "url" : "file");
  return {
    status: "ready",
    machineId: "local",
    sessionId: "session-1",
    sessionCwd: "/repo",
    messageCount: 2,
    branchEpoch: 1,
    revision: 1,
    links: [{ ...link, target: link.target, label: linkText }],
    truncated: false,
  };
}

function snapshotWith(links: readonly PluginSessionLink[]): PluginSessionLinkSnapshot {
  return { ...snapshotFor(links[0]?.target ?? "/tmp/empty.txt"), links };
}

const graphArtifact = (link: PluginSessionLink, text: string, sha256 = "a".repeat(64)): PluginSessionArtifactResult => ({
  ok: true,
  link,
  text,
  size: new TextEncoder().encode(text).byteLength,
  sha256,
  fetchedAt: "2026-11-22T00:00:00.000Z",
});

const probeText = vi.fn(async (link: PluginSessionLink) => ({ ok: true, link, text: nonPmGraphText, bytes: nonPmGraphText.length, truncated: false }));
const readGraph = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, link.target === pmFullRenderTarget ? pmFullRenderText : nonPmGraphText));
const newerNonGraphLinks = Array.from({ length: 13 }, (_, index) => linkFor(`/tmp/newer-${String(index)}.txt`, 30 - index));
```

Create more than 12 newer non-graph links using `newerNonGraphLinks`. Add repeated citations, an extensionless graph, a URL graph, `file://localhost`, an encoded path with spaces, a denied external path, and `file:///tmp/a%2520b.txt`. Probe failures must include `unsupported`, `denied`, `network`, `cors` as an input-only code, `status`, and `too-large`. Full-read failures must include `not-found`, `denied`, `network`, and `status` to prove terminal arbitration after an accepted text probe.

### TDD steps

- [ ] **Step 1: Write the failing tests**

Create `linkedGraph.test.ts` with exact classifier and resolution assertions.

```ts
it("finds an older content-shaped graph after more than twelve newer non-graph links", async () => {
  const result = await resolveLatestGraph(snapshotWith([...newerNonGraphLinks, pmFullRenderLink]), probeText, readGraph);
  expect(result.status).toBe("ready");
  expect(result.link).toBe(pmFullRenderLink);
  expect(result.title).toBe("latest graph");
});

it("accepts extensionless and non-PM graph content", async () => {
  expect((await resolveLatestGraph(snapshotFor(extensionlessGraphTarget), probeText, readGraph)).status).toBe("ready");
  expect((await resolveLatestGraph(snapshotFor("/tmp/non-pm.txt"), probeText, readNonPmGraph)).status).toBe("ready");
});

it("treats a newer accepted-text full-read failure as terminal", async () => {
  const result = await resolveLatestGraph(snapshotWith([newerAcceptedText, pmFullRenderLink]), probeAcceptedThenFail, readFails);
  expect(result).toMatchObject({ status: "error", error: { code: "not-found" } });
});

it("labels an older successful graph as latest readable graph after a newer probe failure", async () => {
  const result = await resolveLatestGraph(snapshotWith([newerDenied, pmFullRenderLink]), probeDeniedThenGraph, readGraph);
  expect(result).toMatchObject({ status: "ready", title: "latest readable graph", newerUnreadable: { target: newerDenied.target, code: "denied" } });
});
```

Add exact budget assertions.

```ts
expect(probe).toHaveBeenCalledTimes(24);
expect(result).toMatchObject({ status: "incomplete", incompleteReason: "probe-budget" });
expect(read).toHaveBeenCalledTimes(8);
expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
```

Assert no `title` for empty, graphless error, or graphless incomplete results. Assert `title: "latest graph"` for a graph without newer failures and `title: "latest readable graph"` with a newer probe failure. Assert a Refresh read uses `bypassCache: true` and `cache: "no-store"` even when size and mtime are unchanged.

Add verification matrix assertions for filename digest only, adjacent fingerprint agree, adjacent fingerprint disagree, non-adjacent fingerprint, wrong bytes, and malformed tokens. Add the two merge-order cases and the aggregate-merge case where `verification.ordinal` differs while every other aggregate field is identical. Assert `file:///tmp/a%2520b.txt` is read as `/tmp/a%20b.txt`. Assert a rejected URL fetch returns `network` and never `cors`.

Create `pi-webui-plugin.test.ts` with these exact public-boundary assertions.

```ts
expect(plugin.apiVersion).toBe(1);
expect(plugin.name).toBe("Session Graph");
expect(plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: {} }).contributions).toEqual({});
const result = plugin.activate({ apiVersion: 1, pluginId: "session-graph", html: stubTag, svg: stubTag, capabilities: { sessionLinks: true } });
const activity = result.contributions.activityRailItems?.[0];
expect(activity).toMatchObject({ id: "session.graph", title: "Progress graph" });
expect(activity?.visible?.({ state: { selectedSession: undefined }, sessionLinks: fakeLinks } as unknown as ActivityRailContext)).toBe(false);
expect(activity?.visible?.({ state: { selectedSession: { id: "session-1" } }, sessionLinks: fakeLinks } as unknown as ActivityRailContext)).toBe(true);
expect(customElements.get("session-linked-graph")).toBeDefined();
expect(host.requestRender).toHaveBeenCalledTimes(1);
expect(navigator.clipboard.writeText).toHaveBeenCalledWith(pmFullRenderTarget);
expect(window.open).toHaveBeenCalledWith(urlGraphTarget, "_blank", "noopener,noreferrer");
```

The same test instantiates the custom element, calls `connectedCallback()`, resolves each state through the fake service, and asserts the rendered text for `idle`, loading skeleton, empty, ready, error, incomplete, and newer-unreadable. It asserts `metadata-rail` has a 190–212 px wide layout class, the narrow viewport has the stacked class, the graph `<pre>` has `white-space: pre`, the `↔ scroll` text, and the edge-fade marker. It calls `disconnectedCallback()` and asserts the stored unsubscribe function once. The ready file-target render has no Open button, and a rejected clipboard promise renders the host-local clipboard failure.

- [ ] **Step 2: Run the focused tests and confirm they fail**

Run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts`. Expected result is a missing-module failure. Run `npm test -- --run pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`. Expected result is a missing package/module failure.

- [ ] **Step 3: Write the minimal implementation**

Implement `graphResolver.ts` with these exact regular expressions.

```ts
const GRAPH_HEADER = /\bgraph\s*#\d+\b|\bprogress\b/iu;
const GRAPH_BRANCH = /│|├─|└─|\+-|\|/u;
const GRAPH_METER = /\[[^\]\r\n]*[░#][^\]\r\n]*\]|\b(?:100|[1-9]?\d)%\b/u;
const GRAPH_SUMMARY = /\bPROGRESS\b|\b(?:done|pending|running|blocked)\s*[:=]?\s*\d+(?:\s*\/\s*\d+)?\b/iu;
```

Count header, branch, meter, and summary independently and accept at least two. Sort candidates by `lastOrdinal` descending. Do not gate by filename or label. Probe strictly sequentially with `{ maxBytes: 8192 }`. A successful decodable text probe proceeds to one full read. A probe failure records `{ target, code }` and continues. A full-read failure after an accepted probe returns terminal `error` and never falls back. A graphless successful full read continues. A newer probe failure plus an older successful graph returns `latest readable graph` with `newerUnreadable`. No graph plus failures returns the newest failure as `error`; no graph plus no failures returns `empty`. Stop at 24 probes or 8 full reads and return `incomplete` with the corresponding reason before claiming latest.

Use cache keys `(target, sha256, size, modifiedAt)`, with empty `modifiedAt` for URLs. Skip cache for Refresh and `bypassCache: true`. Insert cache entries only when the captured resolver revision is still current. Compute `verified` only when the exact read-byte digest equals `verification.digest` and the filename's second 64-hex token equals `verification.fingerprint` when present. Display `linked artifact` with the computed digest when verification fails.

Implement `pi-webui-plugin.ts` exactly around capability and selection checks.

```ts
const plugin: PiWebUiPlugin = {
  apiVersion: 1,
  name: "Session Graph",
  activate: ({ html, svg, capabilities }) => {
    if (capabilities?.sessionLinks !== true) return { contributions: {} };
    defineSessionLinkedGraphElement();
    return {
      contributions: {
        activityRailItems: [{
          id: "session.graph",
          title: "Progress graph",
          icon: svg`<svg data-icon="graph" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5m0 14h16M7 16l3-4 3 2 4-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>`,
          visible: (context) => context.state.selectedSession !== undefined && context.sessionLinks !== undefined,
          render: (context) => html`<session-linked-graph .context=${context}></session-linked-graph>`,
        }],
      },
    };
  },
};
```

`<session-linked-graph>` must subscribe exactly once in `connectedCallback()`, store and call the unsubscribe function in `disconnectedCallback()`, snapshot on connect, and call `host.requestRender()` only when the observed service snapshot revision changes. A service identity change unsubscribes before subscribing to the new service. Every resolver completion checks its operation revision, current session identity, branch epoch, and abort signal before changing local state. Render idle, loading, empty, ready, error, incomplete, and newer-unreadable states. Use a 190–212 px metadata rail on wide dialogs, stack metadata above the graph below 720 px, and a `<pre>` with `white-space: pre`, horizontal scrolling, visible `↔ scroll`, and an edge fade. `Copy path` calls `navigator.clipboard.writeText(link.target)`. `Open` exists only for `http(s)` and calls `window.open(link.target, "_blank", "noopener,noreferrer")`.

- [ ] **Step 4: Run the focused tests, then typecheck**

Run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts` and `npm test -- --run pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`. Expected result is PASS for sequential resolver arbitration, budgets, cache bypass, graph signals, evidence, URL policy, custom-element lifecycle, states, layout, and actions. Run `npm run typecheck`. Expected result is PASS.

- [ ] **Step 5: Commit the task**

```bash
git add pi-webui-plugins/session-graph src/client/src/controllers/sessionLinksController.test.ts
git commit -m "feat(plugins): add session graph activity"
```

### Acceptance

- `@pi-webui/session-graph-plugin` metadata contains exactly the `session-graph` entry module.
- Activation advertises no contribution when `capabilities?.sessionLinks !== true` and shows the activity only for a selected session with a service.
- The resolver examines all candidates by ordinal, including URLs, extensionless targets, and non-PM names.
- A successful probe followed by a failed full read is terminal. A failed probe may fall back and changes the title to `latest readable graph` when an older graph wins.
- Header, branch, meter, and summary signals are independent and require two signals. Filenames and labels never classify content.
- Probe and read budgets produce `incomplete` without a latest claim.
- Verification uses exact bytes and the required digest/fingerprint evidence ordinal, and evidence-free aggregates never erase stronger evidence.
- Refresh bypasses cache and uses `no-store` even when metadata is unchanged.
- The custom element subscribes/unsubscribes correctly, renders every state, and exposes only the required actions.
- No plugin source imports PM code or reads PM state.

## Task 7: Plugin and user documentation

**Lane:** docs

**Depends on:** 1 and 6

**Implementer tier:** Standard

**Files:**

- Modify: `docs/plugins.md:203-243` to add the built-in Session Graph entry after Learned Skills.
- Modify: `docs/plugins.md:1097-1143` to add the two session-link capability sections after session extension entries and before private APIs.
- Modify: `docs/navigation-panel.md:27-52` to add the Progress graph paragraph after selected-session notifications.
- Modify: `pi-webui-plugins/pluginPublicApi.test.ts:1-31` with documentation and plugin-id contract assertions.

**Interfaces:**

- Consumes the exact Task 1 public names and optionality.

```ts
PluginHostCapabilities.sessionLinks?: true;
PluginRuntimeContext.sessionLinks?: PluginSessionLinks;
PluginSessionLinkSnapshot.status: "idle" | "loading" | "ready" | "error" | "incomplete";
PluginSessionLinkSnapshot.incompleteReason?: "scan-budget" | "journal-overflow" | "probe-budget" | "read-budget";
PluginSessionLink.firstOrdinal: { message: number; part: number; match: number };
PluginSessionLink.lastOrdinal: { message: number; part: number; match: number };
PluginSessionLinks.probe(link, options?): Promise<PluginSessionProbeResult>;
PluginSessionLinks.read(link, options?): Promise<PluginSessionArtifactResult>;
```

- Consumes the exact Task 6 plugin identity and behavior.

```ts
pluginId = "session-graph";
activityId = "session.graph";
activityTitle = "Progress graph";
```

### Fixtures

The documentation contract test must search for these exact strings.

```ts
const requiredPluginDocs = [
  "### Reading links from the selected session",
  "### Reading linked artifacts",
  "capabilities?.sessionLinks === true",
  "sessionLinks",
  "subscribe()",
  "incompleteReason",
  "firstOrdinal",
  "lastOrdinal",
  "probe(link, { maxBytes })",
  "read(link)",
  "pathAccess.allowedPaths",
  "Settings → General → External path access",
  "2 MiB",
  "Refresh",
  "session-graph",
];
const requiredNavigationText = "**Progress graph** appears in the Activity Rail when a session is selected and the host provides the session-link capability.";
```

The inserted examples must retain the exact raw `toolResult`, `bashExecution` with `fullOutputPath`, PM full-render link containing `<F>` and `<D>`, adjacent PM citation fingerprint, non-PM graph, extensionless graph, `file://localhost`, encoded path with spaces, denied external path, and `%2520` round-trip language from the implementation contracts. The docs must say that HTTP(S) reads remain browser-only and that the service never proxies HTTP(S) through the server.

### TDD steps

- [ ] **Step 1: Write the failing test**

Extend `pi-webui-plugins/pluginPublicApi.test.ts` with exact documentation assertions.

```ts
it("documents the session-link capability and bundled Session Graph identity", async () => {
  const pluginDocs = await readFile("docs/plugins.md", "utf8");
  const navigationDocs = await readFile("docs/navigation-panel.md", "utf8");
  for (const text of requiredPluginDocs) expect(pluginDocs).toContain(text);
  expect(pluginDocs).toContain("**Plugin id:** `session-graph`");
  expect(pluginDocs).toContain("**Activity id:** `session.graph`");
  expect(navigationDocs).toContain(requiredNavigationText);
  expect(navigationDocs).toContain("Settings → General → External path access");
  expect(navigationDocs).toContain("**Refresh** rescans the session and rereads the selected artifact.");
});
```

- [ ] **Step 2: Run the focused test and confirm it fails**

Run `npm test -- --run pi-webui-plugins/pluginPublicApi.test.ts`. Expected result is failure because the new sections and `session-graph` entry are absent.

- [ ] **Step 3: Write the minimal implementation**

Insert the following exact section after session extension-entry documentation and before private APIs.

```markdown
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
```

Insert this built-in entry after **Learned Skills**.

```markdown
### Session Graph

**Plugin id:** `session-graph`
**Activity id:** `session.graph`
**What it does:** adds a **Progress graph** Activity Rail activity that discovers linked text artifacts in the selected session, chooses the newest readable graph-shaped document, and displays its text with size, digest, source, and verification evidence. It uses the generic session-link and artifact capabilities and has no PM dependency. It is hidden when no session is selected or the host does not advertise `sessionLinks`.
```

Insert this exact paragraph after the selected-session notification section in `docs/navigation-panel.md`.

```markdown
**Progress graph** appears in the Activity Rail when a session is selected and the host provides the session-link capability. It shows the newest readable graph-shaped text artifact, or an explicit empty, loading, error, or incomplete state. A denied local path explains that its root must be added under **Settings → General → External path access**. **Refresh** rescans the session and rereads the selected artifact.
```

Do not edit `plugin-api.d.ts`, generated declarations, `dist/`, PM files, or skill files.

- [ ] **Step 4: Run the focused test, typecheck, and final broad check**

Run `npm test -- --run pi-webui-plugins/pluginPublicApi.test.ts`. Expected result is PASS with every required capability, limit, identity, and user-facing documentation string. Run `npm run typecheck`. Expected result is PASS. Run `npm run verify`. Expected result is PASS for typecheck, lint, knip, and the serial Vitest suite.

- [ ] **Step 5: Commit the task**

```bash
git add docs/plugins.md docs/navigation-panel.md pi-webui-plugins/pluginPublicApi.test.ts
git commit -m "docs(plugins): document session-linked artifacts"
```

### Acceptance

- `docs/plugins.md` contains the exact `Reading links from the selected session` and `Reading linked artifacts` sections before private APIs.
- The docs name every capability field, snapshot status, `incompleteReason`, ordinal shape, probe/read distinction, verification evidence, local/remote behavior, `pathAccess.allowedPaths`, HTTP/CORS/cache limits, 2 MiB limit, nested deployment rule, and Refresh behavior.
- The built-in list contains plugin id `session-graph` and activity id `session.graph`.
- `docs/navigation-panel.md` contains the exact Progress graph paragraph, the approved external-path remedy, and Refresh behavior.
- `npm run verify` passes.
- `plugin-api.d.ts`, `dist/`, PM files, skill files, and global npm packages are untouched.
