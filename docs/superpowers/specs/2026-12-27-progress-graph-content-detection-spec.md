# Progress graph content detection technical specification

**Date** 2026-12-27
**Status** Implementation contract for the approved design
**Selected UI behavior** Option A
**Scope of this worktree change** This document only

## Approved design lineage

The approved design is `docs/superpowers/specs/2026-12-27-progress-graph-content-detection-design.md` at the current integration checkout. Its integrity pins are fixed.

| Item | Value |
| --- | --- |
| Approved design commit | `3ca1144d5c043b24a9f68eb08738fbd06777a945` |
| Approved design blob | `0ea4fb708b3d63dd558a6c4b50372ca4a13586d6` |
| Approved design SHA-256 | `80f185510314f04f659d93396f4151273fa8a5493366acdbf5d4e4a2d8bf8782` |
| Source baseline | `HEAD` of the integration worktree |
| Inherited session-link specification | `docs/superpowers/specs/2026-11-22-activity-rail-linked-graph-spec.md` |
| Inherited badge and theme specification | `docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-spec.md` |

The design file at this checkout has the supplied commit, blob, and SHA-256. The implementation planner must treat this specification as an executable refinement of that design. The approved design remains unchanged.

## 1. Purpose and acceptance boundary

The Progress graph viewer must accept a complete linked artifact only when its content is a genuine graph-shaped block with layout and independent progress evidence. A scan that completes without an admitted graph publishes the existing empty state.

Option A is authoritative for the UI.

- The Session Graph icon keeps its existing eligibility predicate. The current predicate requires a selected session, the `sessionLinks` capability, and the existing Project Manager skill availability value.
- The icon remains present when the selected session has no graph.
- The shared availability dot appears only after the shared controller publishes a current ready graph resolution.
- The graph dialog renders `No progress graph found` as its heading and `Linked artifacts did not contain a graph.` as its paragraph for a completed empty result.
- The graph element consumes the host projection. It does not resolve links or classify artifacts itself.

The content decision is local to `pi-webui-plugins/session-graph/graphResolver.ts`. The classifier has no PM integration, PM imports, PM state reads, PM protocol validation, renderer execution, or filesystem access. It receives artifact text and returns a content decision.

The correction supersedes only the old four-regex classifier contract and the instruction to preserve that signal set. All inherited session-link, artifact, transport, verification, cache, budget, controller, and UI requirements remain active unless this document states a precise replacement.

## 2. Decision register

| ID | Settled decision | Implementation consequence |
| --- | --- | --- |
| PGCD-1 | Classification uses the complete successfully read artifact | A probe prefix never establishes readiness. The full read is classified after UTF-8 decoding. |
| PGCD-2 | A graph requires a complete admitted block, graph layout, and independent progress evidence | Source wrappers, prose around a graph, arbitrary comments, and repeated keywords reject the artifact. |
| PGCD-3 | PM-shaped recognition is a private compatibility grammar in `graphResolver.ts` | No PM dependency or PM semantic validation enters the plugin or host. |
| PGCD-4 | PM workflow-only `Lanes` suffixes are admitted in both character sets | `topology unavailable` and `no lanes derived yet` are complete suffixes for the `Lanes` milestone only. |
| PGCD-5 | URL UTF-8 decoding preserves one leading BOM in returned text | The URL adapter uses BOM-preserving decoding. Hash and size continue to cover the original bytes. |
| PGCD-6 | Bypass applies to probe, full read, and classification cache | A bypass run skips cache lookup and insertion. URL requests use `cache: "no-store"`. |
| PGCD-7 | Full-read failures remain terminal for the accepted text candidate | The resolver reports the failure and does not fall back to an older candidate. |
| PGCD-8 | Older graph selection after a newer probe failure remains supported | The result is ready with `latest readable graph` and a `newerUnreadable` record. |
| PGCD-9 | Controller generations remain the publication authority | A completion from another target, branch, link set, service, or operation cannot publish or populate cache. |
| PGCD-10 | The current public plugin API remains additive and compatible | No new PM-facing API is added. Existing graph result fields and empty, error, incomplete, loading, and ready states remain available. |

## 3. Current implementation delta

The current baseline in `pi-webui-plugins/session-graph/graphResolver.ts` has four independent regular expressions named `GRAPH_HEADER`, `GRAPH_BRANCH`, `GRAPH_METER`, and `GRAPH_SUMMARY`. It counts matches and accepts two matches. That implementation accepts bare `progress`, graph-like words in paths, source comments, and a pipe character in unrelated code.

The current resolver already owns newest-first traversal, probe and read budgets, verification reporting, error results, the classification cache, and the public `GraphResolution` shape. The change replaces the signal count with the complete-artifact classifier and changes the private cache value from a signal count to the classifier result.

The current `SessionLinksController` already forwards resolver options to local and URL adapters. Its URL adapter currently calls `TextDecoder` without an explicit BOM-preserving option. The adapter change is limited to transport decoding and cache mode propagation. It does not classify content.

The current `SessionGraphAvailabilityController` already owns one shared resolver operation for the rail and dialog, target and link-set fencing, manual refresh, scheduled revalidation, and a 30-second operation deadline. The implementation must retain those behaviors while making the resolver cache and bypass contract explicit.

## 4. Ownership and file boundaries

| Owner | File | Required responsibility |
| --- | --- | --- |
| Classifier and resolver | `pi-webui-plugins/session-graph/graphResolver.ts` | Private complete-artifact normalization, tree grammar, PM and PM-SDD compatibility grammar, classification cache, traversal, budgets, error arbitration, verification result, and public resolver result. |
| URL transport | `src/client/src/controllers/sessionLinksController.ts` | HTTP(S) fetch cache mode, byte handling, fatal UTF-8 decoding with BOM preservation, SHA-256 and size reporting, and existing URL policy. |
| Shared graph state | `src/client/src/controllers/sessionGraphAvailabilityController.ts` | One shared resolution, target ownership, operation generations, source snapshot projection, refresh and revalidation behavior, and stale completion suppression. |
| Graph presentation | `pi-webui-plugins/session-graph/linkedGraphElement.ts` | Render the shared projection and preserve existing graph layout, metadata, actions, and empty text. |
| Plugin contribution | `pi-webui-plugins/session-graph/pi-webui-plugin.ts` | Keep current activity eligibility and make the dot depend on a ready shared graph. |
| Public and mirror types | `src/plugin-api.ts`, `src/client/src/plugins/types.ts` | Preserve existing session-link and graph result declarations. Add no PM-specific declarations. Change only a cache-related internal type if required by implementation. |
| Resolver and adapter tests | `pi-webui-plugins/session-graph/linkedGraph.test.ts`, `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`, `src/client/src/controllers/sessionLinksController.test.ts` | Exercise literal complete artifacts, resolver behavior, URL transport, and plugin presentation through independent expected outcomes. |
| Availability tests | `src/client/src/controllers/sessionGraphAvailabilityController.test.ts` | Exercise target, source snapshot, owner, refresh, timer, deadline, and stale-generation behavior. |

The implementation follow-up may add focused fixture files under the existing test fixture convention. It must not add a PM package dependency or a renderer source dependency.

This specification task does not modify the approved design, production source, package files, or tests. It does not create a Changeset or commit. The later implementation must add the user-visible patch Changeset required by the approved design.

## 5. Resolver interfaces and private data structures

Keep the existing public resolver entry point and public result shape.

```ts
export type GraphResolution = PluginSessionGraphResolution

export async function resolveLatestGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
): Promise<GraphResolution>
```

`resolveLatestGraph` remains an uncached resolver entry point. `createCachedGraphResolver` remains the controller-owned cached entry point. The private resolver options may use this shape.

```ts
interface ClassificationCacheEntry {
  readonly text: string
  readonly ready: boolean
}

interface ClassificationOptions {
  readonly cache: Map<string, ClassificationCacheEntry>
  readonly isCurrent: () => boolean
  readonly bypassCache?: boolean
}

export function createCachedGraphResolver(
  options: ClassificationOptions,
): typeof resolveLatestGraph
```

`ClassificationOptions` and `ClassificationCacheEntry` remain private to `graphResolver.ts`. The classifier itself is not exported. Tests reach it through a resolver run with fake probe and read adapters.

The classifier may be decomposed into local helpers such as `classifyGraphArtifact`, `normalizeClassificationView`, `classifyTreeBlock`, and `classifyPmBlock`. These helpers must remain module-private. A helper may return a boolean or a private discriminated result, but it must not return PM state, ledger records, renderer objects, file paths, or protocol results.

The classifier contract is pure.

- Input is one decoded artifact string from a successful complete read.
- It may allocate bounded local arrays and parser state.
- It performs no import of PM code, no network request, no filesystem operation, no session lookup, no environment lookup, and no renderer call.
- It returns `true` only for a complete admitted graph block.
- It returns `false` for every malformed, incomplete, mixed, wrapped, source-context, or graphless artifact.
- It never mutates the input string, link, artifact result, cache, controller, or UI state.

A ready resolution preserves `artifact.text` byte-for-byte as the decoded artifact text. The classification-only view may remove one leading U+FEFF for parsing. It must never replace the text in the ready result with that view.

## 6. Complete-artifact normalization and envelope

The classifier operates on a classification view derived in this exact order.

1. Remove exactly one leading U+FEFF from the classification view when present.
2. Split on LF and CRLF line endings. A lone CR remains part of a line and cannot provide a supported line boundary.
3. Remove trailing U+0020 spaces from each line for line recognition. Preserve all interior spaces and all leading indentation.
4. Remove leading and trailing blank lines. A blank line contains zero or more U+0020 spaces after step 3.
5. Parse the remaining lines as one contiguous block.

A second leading U+FEFF remains in the view and makes the artifact fail unless it is admitted as ordinary payload by a grammar rule. The ready result always contains the original leading BOM and all original line endings.

A printable payload is a sequence of Unicode scalar values containing at least one character other than U+0020. It excludes C0 controls, DEL, and unpaired surrogates. Literal text such as `\\u{0009}` remains payload text. Tabs cannot supply indentation, separators, or continuation ownership.

The remaining content must be one of these alternatives.

```text
graph-block  = tree-block | pm-block
```

A graph block may have one outer Markdown fence. The opening line must be exactly three backticks, optionally followed by `text` or `plaintext`. The closing line must be exactly three backticks. The fence must enclose the entire graph block after normalization. A `python`, `json`, or other language tag is rejected. A fence embedded in prose is rejected. A second fence is rejected.

Every line must belong to the selected block's heading, layout, summary or meter, admitted PM annotation, live SDD record, diagnostic note, or an explicitly owned continuation. An internal blank line, arbitrary prose, orphan continuation, unrecognized line, source comment, assignment, import, function body, string delimiter, or wrapper rejects the entire artifact.

The classifier never extracts a graph substring. It never strips comments, quotes, assignments, imports, source-language syntax, or document prose. A valid graph embedded in a larger document rejects the complete artifact. Filename, link label, verification metadata, MIME type, and URL path never qualify an artifact.

## 7. Generic tree grammar

A generic tree block consists of the following ordered elements.

```text
tree-block = heading? opening-rule? branch-row branch-row+ closing-rule? evidence-line*
```

The block must contain a heading or at least one evidence line. `evidence-line` is a summary or meter line. A heading itself supplies progress evidence, so a tree with a valid heading may omit summary and meter lines. A tree without a valid heading requires at least one summary or meter line. The layout always requires at least two labeled branch rows.

### 7.1 Branch rows and rails

Unicode and ASCII branch rows cannot be mixed in one block.

- A Unicode branch row has a prefix made only of U+0020 spaces and U+2502 `│`, followed by `├─` or `└─`, one U+0020 space, and a nonempty printable label.
- An ASCII branch row has a prefix made only of U+0020 spaces and ASCII `|`, followed by `+-`, one U+0020 space, and a nonempty printable label.
- Additional consecutive dashes in the branch marker are permitted.
- A line containing only the selected rail and U+0020 spaces is permitted between branch rows. It supplies no labeled row and no evidence.
- A horizontal rule is at least three repetitions of `─` in Unicode output or `-` in ASCII output, with no other content.
- Rails and rules do not establish layout on their own.

The block must contain at least two labeled branch rows from the same character set. A row label may contain status words, pipes, percentages, or the word `progress`. Those contents do not supply progress evidence when they are inside a branch label.

### 7.2 Headings

A tree heading is the first line of the block, ignoring an optional Markdown heading prefix of one to six `#` characters followed by one U+0020 space. The heading text is case-insensitively exactly one of these values.

- `Progress`
- `Progress graph`
- `Build progress`
- `Graph`
- `Graph #N`, where `N` is a positive ASCII decimal integer

No other leading or trailing words are allowed. `progress` by itself is a valid heading token but has no layout and therefore produces an empty result. The same heading followed by two admitted branch rows is ready.

A path containing `progress`, a sentence mentioning `progress`, a filename containing `progress`, and a source comment containing `progress` are not headings.

### 7.3 Summary and meter evidence

Summary and meter lines occur after all branch rows and the optional closing rule. They cannot be interleaved with branch rows. They must belong to the same complete block.

A summary line contains one or more numeric fields. It may begin with `PROGRESS` followed by one U+0020 space. The `PROGRESS` prefix is case-insensitive. Field names are case-insensitive and are limited to `done`, `complete`, `total`, `pending`, `running`, `waiting`, `blocked`, `failed`, and `unknown`.

- A bare fraction is `N/D`, with nonnegative ASCII decimal integers for both values.
- A named field uses `:` or `=` with optional spaces, or at least one space, followed by a nonnegative ASCII decimal count with optional `/total`.
- Multiple fields are separated by a comma and optional spaces, at least two U+0020 spaces, or a spaced `·` or `|` separator.
- The legacy line `PROGRESS 2/3` is admitted. It does not require a named field.
- A bare keyword without a numeric field is insufficient.
- A percentage embedded in prose is insufficient.

A meter line contains an optional `Progress ` prefix, a bracketed run of at least two cells, and an optional U+0020 space followed by an integer percentage from `0%` through `100%`.

- The cell family is either `█▓░` or `#+-`.
- The two families cannot be mixed in one meter.
- A percentage without the bracketed meter is not meter evidence.

The classifier counts evidence by semantic role. A repeated word cannot satisfy two roles. For example, a branch label containing `progress` cannot act as a heading or summary, and a pipe inside source code cannot act as a branch rail.

## 8. PM and PM-SDD compatibility grammar

PM-shaped recognition is a narrow content compatibility exception. It recognizes literal renderer-shaped text snapshots as complete graph artifacts. It does not recover PM identifiers, inspect PM state, validate PM protocol semantics, execute a renderer, authenticate a ledger, or interpret the meaning of counts, hashes, statuses, lanes, or task IDs.

### 8.1 Character sets and common lexical rules

A PM block chooses Unicode or ASCII output from its heading and uses that choice consistently for structural glyphs, rails, rules, leader dots, and field separators.

| Structural item | Unicode | ASCII |
| --- | --- | --- |
| Horizontal rule | `─` | `-` |
| Spine rail | exactly two spaces followed by `│` | exactly four spaces followed by `|` |
| Branch marker | `├─` or `└─` | `+-` |
| Leader dots | `·` | `.` |
| Header and footer field separator | `  ·  ` | `  |  ` |
| SDD task-state separator | ` · ` | ` | ` |
| Live-record dash separator | ` — ` | ` - ` |
| Milestone glyphs | `✓`, `●`, `◐`, `○`, `✗`, `?` | `[x]`, `[>]`, `[~]`, `[ ]`, `[!]`, `[?]` |
| Task glyphs | the milestone glyphs plus `·` | the milestone glyphs plus `.` |
| Reviewed-task glyph | `◈` | `[r]` |

The selected character set is fixed for the whole block. A bracket, dot, pipe, or checkmark in an unrelated line does not establish a structural token.

A printable dynamic field uses the printable-payload definition in Section 6. It contains at least one non-space character. Fixed spaces in PM literals are exact. Alignment before a group fraction and before its percentage may contain additional U+0020 spaces.

Counts, revisions, and graph numbers are one or more ASCII digits with no sign, decimal point, or exponent. Graph numbers are positive. Other counts and revisions are nonnegative. Percentages are ASCII digits followed immediately by `%`, with values from 0 through 100. Leading zeroes are allowed.

Header metadata follows `graph #N` and requires the selected header separator before every optional field. Each metadata field ends at the next selected separator or the end of the line. Every field must be nonempty. Metadata is opaque. A space followed by arbitrary words immediately after `N` is invalid.

A topology name consumes the payload after the exact ` topology: ` prefix through the end of that line. A milestone raw status is the complete suffix `unknown (TOKEN)`. `TOKEN` is the payload between that opening parenthesis and the final closing parenthesis at the end of the row. Interior parentheses remain payload.

A group label is `lane ` followed by a payload, or exactly `unassigned` or `merge gate`. It ends before the complete fraction, optional meter, percentage or `n/a`, and status suffix. An evidence suffix is exactly two spaces, `[`, a payload, and `]`. Its closing bracket ends the row or immediately precedes the optional cursor suffix. Interior brackets remain payload.

A cursor suffix is exactly two spaces, `cursor `, and a complete finite JSON-number token at end of row. The token permits an optional minus sign before zero or a nonzero integer, an optional fractional part, and an optional exponent. Converting it to a JavaScript number must produce a finite value.

A membership task ID consumes the payload after its glyph and one space until the first exact `   needs ` delimiter or the end of the row. The delimiter commits the row to an inline dependency clause. Every dependency ID is a nonempty payload separated by commas. A detached clause begins with exactly four spaces and `needs ` and belongs only to the immediately preceding task with no inline clause.

The current-task list in SDD state ends at the exact ` current` suffix. Unknown-status tokens consume the remainder of their summary continuation. A list comma is literal punctuation followed by exactly one space between same-line items. Inline dependency continuations use the task-ID indentation. Detached dependency clauses and all of their comma-owned continuations use exactly four leading spaces. Empty items and a final comma without a continuation reject the artifact.

### 8.2 PM workflow layout

A PM block begins with one of these forms.

```text
PM WORKFLOW
PM WORKFLOW   graph #N[  ·  METADATA...]
PM WORKFLOW   graph #N[  |  METADATA...]
```

The unnumbered form is permitted only as the exact heading `PM WORKFLOW`. The numbered form uses a positive graph number. Metadata is optional and opaque. Unicode output uses `  ·  ` separators. ASCII output uses `  |  ` separators.

The PM heading supplies independent progress evidence. It still requires layout. A PM block contains at least two distinct status-marked milestone rows connected by spine rails. The optional milestone labels occur in renderer order as a subsequence of `Design`, `Spec`, `Plan + manifest`, `Lanes`, `Audit`, and `Delivery`.

Each milestone row begins with one space, a selected milestone glyph, one space, and its label. Between the label and the status, the renderer may place one space, selected leader dots, and one space. The terminal status is one of `done`, `running`, `waiting`, `pending`, `blocked`, and `unknown`. An `unknown` status may have a parenthesized raw token.

The `Lanes` milestone has these additional forms.

- It may use the normal terminal status and leaders.
- It may omit its terminal status and leaders when lane group rows follow.
- When no lane groups exist, its complete terminal suffix may be exactly `topology unavailable`.
- When no lane groups exist, its complete terminal suffix may be exactly `no lanes derived yet`.

The two suffixes are admitted only on the `Lanes` milestone. They are case-sensitive. Their status glyph remains mandatory. A suffix on `Design`, `Spec`, `Plan + manifest`, `Audit`, or `Delivery` rejects the block.

Each milestone has a selected spine rail. Lanes annotations and descendants occur before that milestone's final rail. At least two milestone rows and the connecting rail are required even when a heading or summary is present. Branch rows and numeric task counts are unnecessary for a workflow-only block.

The following optional annotations occur only below the `Lanes` milestone.

- A rail may carry ` topology: ` and a nonempty printable topology name.
- The line ` PM integration / dependencies` may follow the topology line when live SDD evidence is present.
- An SDD task-state line may begin `SDD task state  ` and contain fields in this order. The fields are a decimal count followed by ` reviewed`, one or more comma-separated task IDs followed by ` current`, a decimal count followed by ` pending`, ` awaiting owner decision`, ` under final review`, or ` blocked`, or `all tasks reviewed` when no other field applies.
- SDD task-state fields use ` · ` in Unicode output or ` | ` in ASCII output.
- Wrapped SDD task-state continuations begin with exactly two spaces and continue only that annotation.

Lane group rows occur below `Lanes`. Their prefix is two spaces plus `├─` or `└─` in Unicode output, or four spaces plus `+-` in ASCII output. The prefix is followed by one space, a group glyph, one space, a group label, a decimal fraction, an optional bracketed meter, a percentage or `n/a`, and a status word.

Full, barless, and compact renderer alignments are admitted. Alignment spaces may occur before the fraction and percentage. A bracketed evidence payload may follow the status. A finite cursor may follow the evidence. Counts and percentages are syntactic fields. The classifier does not recompute them.

Membership task rows follow their owning group. Their prefix is the group rail indentation, the rail, four spaces, a selected task glyph, and one space. The row then contains a nonempty task ID. An inline dependency clause begins with three spaces and `needs `. A detached clause may immediately follow on a line beginning with exactly four spaces and `needs `. A dependency list is nonempty and comma-separated. A physical line ending in a comma may continue on the next line at the task-ID indentation. The final dependency line ends with a nonempty ID and no trailing comma. A bare indented ID elsewhere is an orphan and rejects the artifact.

### 8.3 PM summaries and diagnostics

After the milestone layout and optional closing rule, the block may contain one `INTEGRATION  N/D integrated` line. It may then contain at most one PM progress summary.

```text
PROGRESS  no work items yet
PROGRESS  lanes n/n (n/a)  ·  L lane(s)
PROGRESS  lanes N/D tasks (P%)  ·  C of L lane(s) complete
```

The no-task summary uses the literal lowercase token `n/n` in both Unicode and ASCII renderer output. It is not a numeric placeholder and must be admitted exactly as shown. Unicode uses `  · `. ASCII uses `  | `. The no-work summary is valid with workflow layout and has no numeric count.

After a numeric task summary, one counter continuation line may begin with exactly ten spaces and contain the counters `active`, `waiting`, `pending`, `failed`, and `unknown`, separated by the selected renderer separator. A PM progress summary of any form may then have one unknown-status continuation beginning with exactly ten spaces and `? unrecognized status token(s): ` followed by nonempty printable tokens. This continuation is independently owned by the immediately preceding PM summary and is admitted after `no work items yet`, literal `lanes n/n (n/a)`, and numeric task summaries. Summary continuations are admitted before diagnostic notes or live SDD records, remain owned by the immediately preceding PM summary, and supply no layout. After any PM progress summary and its owned continuations, zero or more diagnostic notes may begin at column zero with `! ` and nonempty printable text. Their immediate continuations begin with exactly four spaces and remain owned by that note. A PM summary may then be followed directly by live SDD records or by diagnostic notes. Notes after a completed live SDD section use the same ownership rules.

### 8.4 PM-SDD live records

PM-SDD is the PM workflow layout followed by complete live SDD records. A record is parsed as one logical record before any task ID or detail is considered. A physical continuation beginning with exactly two spaces joins the preceding logical record with one inserted space. Other free text is forbidden except for the single optional unavailable reason paragraph.

An available record has this structure.

```text
LIVE SDD lane NAME — ACCEPTED PM EVIDENCE
SDD revision N — PHASE
SDD run ID
TASK-ID reviewed — integrated|not integrated
TASK-ID under final review — DETAIL
TASK-ID awaiting owner decision — DETAIL
TASK-ID blocked — DETAIL
TASK-ID current — DETAIL
TASK-ID pending
State SHA-256 HEX
Progress SHA-256 HEX
Previous state SHA-256 HEX
Typed event SHA-256 HEX
```

Unicode uses ` — `. ASCII uses ` - `. The first status line is either `ACCEPTED PM EVIDENCE` or `LIVE / UNCAPTURED`. `NAME`, `PHASE`, `ID`, and task details use the payload boundaries in Section 8.1. Each hash is exactly 64 hexadecimal characters. `Previous state SHA-256` and `Typed event SHA-256` are optional. The `State` and `Progress` prefixes and their continuations are reserved records and cannot be consumed as task IDs when malformed.

For a task record with a status and dash, the rightmost boundary that leaves a nonempty ID and a complete status-plus-dash suffix is selected. If no such suffix exists, only the terminal literal ` pending` is admitted and its preceding payload becomes the task ID. Status words, dash separators, and hash-like labels inside an already selected detail remain payload.

An unavailable record begins with `LIVE SDD STALE` or `LIVE SDD UNAVAILABLE`, followed by the selected dash separator and `lane NAME`. It may have one nonempty printable reason paragraph. Wrapped reason lines begin with exactly two spaces. The reason ends before the next `LIVE SDD` record or snapshot marker.

A PM summary may transition directly to diagnostic notes or to the first live SDD record. After the final live SDD record and its snapshot marker, diagnostic notes may follow. In every position, a note begins at column zero with `! ` and nonempty printable text. Its immediate continuations begin with exactly four spaces and nonempty printable text. A continuation belongs to that note only. Notes supply no heading or layout and cannot introduce another graph block.

### 8.5 Delimiter precedence and continuation ownership

Parsing consumes each complete row or logical record. A failed required suffix rejects the artifact. The parser uses these precedence rules.

1. Parse a group row from its terminal cursor, then its evidence suffix, then its status, percentage or `n/a`, optional meter, fraction, and label. A present meter has at least two cells from one selected meter family and is enclosed in brackets. Require one space between the fraction and meter, one space after the meter, and one space between percentage and status. A barless row requires one space between fraction and percentage. Alignment may add spaces before the fraction and percentage. The group status is exactly `done`, `running`, `waiting`, `pending`, `blocked`, or `unknown`. If multiple label and fraction divisions could consume the row, choose the leftmost fraction that leaves a valid nonempty label. The evidence suffix starts at the exact two-space `  [` immediately following the selected status and ends at its last closing bracket. Delimiter-looking text inside the selected label or evidence remains payload.
2. Split an inline dependency clause at the first exact `   needs ` after the task glyph. A malformed clause cannot be reinterpreted as part of the task ID. Join only comma-owned inline continuations at the task-ID indentation. A detached clause begins with exactly four spaces and `needs `, and its comma-owned continuations also begin with exactly four spaces. Each task has at most one inline or detached dependency clause. A continuation's first non-space character starts the next ID. No continuation may provide an empty ID.
3. Join SDD physical continuations only while a task-state annotation, live record, or its reason paragraph is open. Each continuation starts with exactly two spaces followed by non-space payload text, and joining inserts one space. Split SDD task-state fields at every selected separator. Admit each field at most once in the declared order of reviewed, current, pending, awaiting owner decision, under final review, and blocked. The standalone `all tasks reviewed` form cannot be combined with another field.
4. In an available live SDD record, recognize the required revision, run, hash, next-record, and snapshot prefixes in their declared positions before attempting a task record. A malformed reserved record cannot be consumed as a task ID or detail. For a task record, choose the rightmost boundary of an ID and a complete status-plus-dash suffix whose detail obeys Section 8.4. If no such suffix exists, require the terminal literal ` pending` and use its preceding payload as the ID. Reason paragraphs and diagnostic notes consume only their explicitly owned continuations.



## 9. Resolver traversal, budgets, and error arbitration

The resolver receives a `PluginSessionLinkSnapshot` and sorts its links newest-first by descending `lastOrdinal.message`, then descending `lastOrdinal.part`, then descending `lastOrdinal.match`. The input snapshot is not mutated.

The constants remain:

```ts
const PROBE_BUDGET = 24
const READ_BUDGET = 8
const PROBE_BYTES = 8192
```

Candidates are processed sequentially. Candidate `n + 1` starts only after candidate `n` settles.

1. If the probe budget is already exhausted, return `{ status: "incomplete", incompleteReason: "probe-budget" }`.
2. Probe the candidate with the exact options `{ maxBytes: 8192, bypassCache }`. The implementation may omit an optional `bypassCache` property only when its value is false, but the boolean decision must reach the adapter. The controller-owned wrapper must preserve the signal as well.
3. A successful probe indicates a readable text candidate and triggers one full read. The probe text is never classified.
4. A probe failure records the candidate, error code, message, and optional status, then continues to the next older candidate unless the probe budget has been reached.
5. Before a full read, if the read budget is exhausted, return `incomplete` with `read-budget`.
6. Read the complete artifact with `{ bypassCache }`. A successful read is classified against the complete `artifact.text`.
7. A graphless complete artifact is rejected and the scan continues to the next older candidate within the budgets.
8. The first complete read accepted by the classifier wins.
9. A full-read failure is terminal for that candidate and for the resolver run. Return `error` with that failure and the candidate link. Do not try an older candidate.
10. If no graph is found and one or more probe failures were recorded, return `error` with the newest probe failure, which is the first failure in newest-first traversal.
11. If no graph is found and no failure was recorded, return `{ status: "empty" }`.
12. If a budget is exhausted before a graph or terminal full-read failure is returned, return `incomplete` with the exact budget reason. The incomplete result wins over accumulated probe failures.

A ready graph has `title: "latest graph"` when no newer probe failure exists. It has `title: "latest readable graph"` and `newerUnreadable: { target, code }` when a newer probe failure exists. The record uses the newest failed candidate only. A ready result may carry `verified`, `artifact`, `link`, and the original `text`. Empty results have no title or link. Error results have no title unless an already-ready projection is retained by the controller while a new operation is loading.

A rejected content candidate is ordinary scan progress. It does not become an error and does not set `newerUnreadable`.

### 9.1 Classification cache

The cache key is the tuple `(target, sha256, size, modifiedAt)`. The undefined `modifiedAt` component is the empty string. The key serialization remains stable and private to the resolver.

The value stores the complete text and the boolean classification result. A cached value may be reused only when its stored text equals the full-read text. If metadata is unchanged but the text differs, classify the new text and replace the entry when the operation remains current.

The cache has a maximum of 400 entries. Evict the oldest insertion when adding an entry above that bound. A stale operation must not insert or replace a cache entry.

When `bypassCache` is `true`, the resolver must not read the classification cache and must not insert or update it. The full read still supplies the complete text and the same classifier runs. The controller clears the entire classification cache when the selected target changes.

### 9.2 Verification reporting

Use the inherited link verification contract. A ready artifact's verification result is calculated from the exact full-read bytes.

- If the link has no verification evidence, omit `verified`.
- If the artifact SHA-256 differs from `verification.digest`, return `verified: false`.
- If the digest matches and no fingerprint exists, return `verified: true`.
- If a fingerprint exists, remove only unescaped query or fragment text from the display target, consume escaped `\#` and `\?` pathname markers, and inspect filename 64-hex tokens. The last token must equal the artifact digest and the second token must equal the fingerprint, case-insensitively. Both comparisons use lowercase values.
- If either fingerprint condition fails, return `verified: false`.

The UI reports `Verified artifact` only for `verified: true`. It reports `linked artifact · sha256:<computed digest>` for `verified: false`. It reports `Linked artifact` when verification is absent. The classifier never uses verification metadata as graph evidence.

## 10. Cache and URL transport contract

### 10.1 Adapter options

`PluginSessionProbeOptions` remains the inherited type with optional `maxBytes`, `bypassCache`, and `signal`. `SessionLinksController.probe` and `read` preserve the operation signal and bypass decision through the injected file and URL adapters.

For a resolver run, every probe receives `maxBytes: 8192` and the run's `bypassCache` decision. Every full read receives the run's `bypassCache` decision. The controller wrapper must not drop the decision when it adds the current operation signal.

When `bypassCache` is true, neither the resolver classification cache nor the browser HTTP cache is consulted. The URL probe and URL full read call `fetch` with `cache: "no-store"`. Ordinary URL operations call `fetch` with `cache: "default"`. Local file reads retain their existing authorization and artifact-reader behavior. There is no local file content cache introduced by this feature.

A cached URL probe failure must not suppress a bypass probe at the same URL. A changed URL artifact must be reread and reclassified in a bypass pass even when the ordinary pass cached a graphless prefix or a URL failure.

### 10.2 URL request policy

The inherited URL policy remains exact.

- Only `http:` and `https:` targets are eligible.
- Credentials are omitted.
- Redirects are followed only while the final response URL remains HTTP(S).
- A redirect to another scheme returns `unsupported` without classifying content.
- The total deadline is 10 seconds.
- The response-header deadline is 5 seconds.
- Accepted media types begin with `text/`, or equal `application/json` or `application/x-ndjson`, after parameter removal and lowercasing.
- A non-2xx response returns `status` with its numeric HTTP status.
- A rejected browser fetch returns `network`. The adapter does not infer `cors` from a browser fetch rejection.
- URL probes read at most `maxBytes + 1` bytes, decide truncation, cancel the body after the decision, and return a prefix bounded by `maxBytes`.
- URL full reads cap at 2 MiB and return an error when the response exceeds that bound.
- UTF-8 decoding is fatal.
- Hashing and byte size use the exact bytes received before decoding.

### 10.3 BOM-preserving decoding

The URL adapter's decode helper must use a fatal UTF-8 `TextDecoder` configured to preserve a leading BOM. In JavaScript terms, the decoder configuration includes `ignoreBOM: true`.

The following behavior is required for full reads and probe prefixes.

- Bytes `EF BB BF` at the beginning of a valid response decode to one leading U+FEFF in `text`.
- `size` includes the three BOM bytes.
- `sha256` includes the BOM bytes.
- A ready result retains U+FEFF in its `text` even though classification removes one BOM from its classification view.
- A probe prefix that begins with a BOM preserves that BOM when the prefix includes the complete three-byte sequence.
- Invalid UTF-8 remains a transport or artifact decode failure under the existing error mapping.

The adapter must keep the streaming truncation behavior. A truncated probe may use a streaming decoder to inspect the returned prefix, but it must use the same `ignoreBOM: true` configuration. The URL adapter does not classify the decoded text.

## 11. Controller state, concurrency, and stale-generation rules

The `SessionGraphAvailabilityController` remains the single owner of graph resolution for the Activity Rail and dialog. It keeps the current target, `PluginSessionLinks` identity, source snapshot, classification cache, one active operation, one operation deadline timer, one revalidation timer, and refresh token.

The public controller interface remains:

```ts
export interface SessionGraphAvailabilityControllerDependencies {
  resolveLatestGraph?: typeof resolveLatestGraph
  createResolver?: typeof createCachedGraphResolver
  now?: () => number
  setTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof globalThis.setTimeout>
  clearTimeout?: (timer: ReturnType<typeof globalThis.setTimeout>) => void
  onChange?: (value: PluginSessionGraphAvailability) => void
}

export interface SessionGraphAvailabilityController {
  setTarget(target: SelectedFeatureTarget | undefined, links: PluginSessionLinks | undefined): void
  setOwners(owners: {
    readonly railVisible: boolean
    readonly dialogVisible: boolean
    readonly documentVisible: boolean
  }): void
  refresh(): Promise<void>
  snapshot(): PluginSessionGraphAvailability
  dispose(): void
}
```

### 11.1 Operation identity

Each operation captures the target key, links service identity, source snapshot, link-set key, operation token, and an `AbortController`.

`graphLinkSetKey(snapshot)` remains based on machine ID, session ID, branch epoch, and each link's ID, target, kind, first ordinal, and last ordinal. It excludes snapshot revision and message count. A changed link-set key, source status, source incomplete reason, target, service, branch epoch, or selected workspace retires the operation.

A completion can publish only when all of these checks pass.

- The operation object is still current.
- Its token equals the current operation token.
- Its controller signal is not aborted.
- The selected target key is unchanged.
- The links service identity is unchanged.
- The current service snapshot has the same machine ID, session ID, session cwd, branch epoch, status, incomplete reason, and link-set key as the captured snapshot.
- The controller is active and the document is visible.

A stale completion changes neither projection nor classification cache. Target replacement aborts the old operation before the new operation begins. `dispose()` aborts the operation, clears timers and subscriptions, clears the target and service, and publishes idle.

### 11.2 Initial and snapshot-driven resolution

The controller resolves only source snapshots whose status is `ready` or `incomplete`. It publishes loading before starting the resolver and passes `bypassCache: false` for initial and ordinary snapshot-driven passes.

A source snapshot with status `ready` projects `sourceSnapshot: { status: "ready" }`. A source snapshot with status `incomplete` projects `sourceSnapshot: { status: "incomplete", incompleteReason }` using `scan-budget` or `journal-overflow` when present. A ready graph found from an incomplete source remains ready and retains that source projection. The dot may appear for that ready graph. The dialog shows the existing incomplete-source notice.

Status transitions to idle, loading, or error retire the active resolver and clear revalidation. The source-status projection retains an already published resolution only where the current controller behavior requires it for loading presentation. A stale source result cannot restore a badge.

A message-only revision with an unchanged link-set key does not restart graph resolution. A branch or link identity change does restart it.

### 11.3 Manual refresh and scheduled revalidation

Manual `refresh()` first awaits `PluginSessionLinks.refresh()`. After the authoritative snapshot is stored, it starts one current resolution with `bypassCache: true`. A newer refresh token supersedes an older refresh and prevents the older completion from publishing.

When an owner remains visible and the document remains visible, the controller schedules the next pass 30,000 ms after the preceding pass settles. It never starts a second pass while one is active. Scheduled revalidation uses `bypassCache: true`.

Each resolver pass has a 30,000 ms wall deadline from operation start. The deadline aborts the operation, publishes no positive result, and retires the pass token. The controller publishes the existing unavailable deadline error state and schedules the next revalidation after settlement. A late resolver completion is ignored.

Hiding the document or both owners clears the revalidation timer and aborts the operation. Becoming visible with an owner schedules one current pass. A visible dialog keeps the controller active while the rail owner becomes false.

### 11.4 Hydration compatibility

Retain the existing hydration path for injected resolver implementations that return a ready link without an artifact. The controller performs one complete `read` for that link, then revalidates the complete artifact through the normal resolver boundary. Hydration uses the same target, signal, cache, and current-operation fences. A hydration failure publishes the existing error result. A hydration result from an old operation is discarded.

## 12. UI state and selected option A

`PiWebUiApp` remains the owner of the controller instance. It calls `setTarget` when the selected machine, workspace, session, archive flag, or `sessionLinks` service changes. It calls `setOwners` after Activity Rail contribution projection, graph dialog ownership, or document visibility changes.

The Session Graph contribution keeps the existing visibility rule.

```ts
visible: (context) =>
  context.state.selectedSession !== undefined
  && context.sessionLinks !== undefined
  && context.state.projectManagerSkillInstalled === true
```

The contribution keeps `badgeLabel: "progress graph available"`. Its badge returns the availability dot only when both conditions hold.

```ts
context.sessionGraphResolution?.status === "ready"
&& context.sessionGraphResolution.resolution?.status === "ready"
```

The dot has `aria-hidden="true"`. It is decorative and carries no count or text. The existing Activity Rail accessible-name behavior remains unchanged.

The custom element receives `ActivityRailContext.sessionGraphResolution`. It performs no `snapshot`, `subscribe`, `probe`, `read`, or resolver call. The element continues to render these states from the shared projection.

| Projection | Required presentation |
| --- | --- |
| `idle` | `Session graph` and `Select a session to find a progress graph.` |
| `loading` | Existing loading heading, skeleton, and `Loading progress graph...` |
| `empty` | Heading `No progress graph found` and paragraph `Linked artifacts did not contain a graph.` |
| `ready` | Complete original graph text, metadata rail, verification state, Copy path, optional HTTP(S) Open, and Refresh |
| `error` | Existing capability-facing error message and Refresh unless a retained ready graph is shown |
| `incomplete` | Existing incomplete heading, budget reason, and Refresh. A readable graph may remain visible with the existing incomplete banner. |

The graph remains a preformatted, horizontally scrollable `<pre>` with the existing scroll affordance, edge fade, metadata layout, theme tokens, focus preservation, and action behavior. The classifier does not change graph rendering.

## 13. Inherited session-link requirements

The implementation must preserve the inherited contract in `2026-11-22-activity-rail-linked-graph-spec.md`. The approved design expressly supersedes only its four-regex classifier contract. The following requirements remain normative.

### 13.1 Link discovery and identity

- `src/shared/sessionLinks.ts` remains pure and independent of PM, filesystem, network, DOM, and server modules.
- Restored and live projection use the shared visible-part rules. Tool details, thinking, signatures, images, and partial tool updates remain outside discovery text.
- Shell discovery uses the shared command and output projection. It remains available when output is empty because command text is visible.
- Link extraction retains existing Markdown, URL, file URL, absolute path, relative path, Windows path, line suffix, code-span, and code-fence behavior.
- Percent decoding occurs once with round-trip validation. Escaped pathname `\#` and `\?` preserve file identity. Canonicalization remains the source of file read paths.
- Matches remain source ordered and bounded by the inherited 1,000-match and 1,000-visible-part limits.
- Link identity remains `kind + "\u0000" + normalized path without fragment`.

### 13.2 Daemon index and session ownership

- The full selected branch is scanned newest-first with the inherited 400-row, 256 KiB per-message, 64 MiB total, 60-second wall, 1,000-part, and 1,000-match bounds.
- `messageCount`, `seq`, `readRevision`, `oldestScannedIndex`, and `truncated` preserve their existing meanings.
- Authoritative rows are stamped with the current client branch epoch. A public link from another session or branch returns `stale` without reading its target.
- Live rows use the existing join watermark, `liveSeq` partition, pending ordinal sentinel, post-watermark rebasing, journal limit, and journal-overflow rescan rules.
- A live `tool.end` represented in the authoritative response is replaced once, never summed twice.
- Selection, deselection, branch replacement, reconnect, resync, discard, and join overflow abort and retire the existing link, probe, read, graph, and cache operations before publishing their new state.
- Frozen snapshots are stored before listener notification. Revisions are monotonic and increment exactly once per changed snapshot.

### 13.3 Artifact routes and browser boundaries

- Local artifacts use the existing locator-first route and selected session cwd. The untrusted cwd hint never authorizes a read.
- Local reads retain workspace and configured external-path authorization, descriptor identity checks, regular-file checks, NUL and invalid UTF-8 rejection, extensionless UTF-8 support, 2 MiB full-read bound, and exact-byte SHA-256.
- File URL fragments remain display metadata. Canonical path helpers remove them before the route call.
- HTTP(S) reads remain browser-owned. The server never fetches an HTTP(S) artifact for the plugin.
- Application-owned browser paths remain unresolved application-relative references until the normal request boundary. Dynamic path segments and query values continue to use the existing encoding helpers.
- The nested artifact error parser preserves typed codes and HTTP status. Plain or malformed error bodies map to `unavailable`.

### 13.4 Error presentation and verification

The existing capability-facing messages remain exact.

| Code | Message |
| --- | --- |
| `denied` | `PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.` |
| `not-found` | `The linked file no longer exists at <display target>.` |
| `session-mismatch` | `This link belongs to a session that is no longer selected.` |
| `unsupported` | `This target cannot be displayed as a text graph.` |
| `too-large` | `The linked file is larger than the 2 MiB readable limit.` |
| `malformed` | `The link is not a valid file or URL target.` |
| `network` or `cors` | `The browser could not fetch this URL (network or CORS).` |
| `status` | `The URL answered <status>.` |
| `unavailable` | `The session or file service is unavailable.` |
| `stale` | Suppress the old error and render the current selection. |

Verification remains per occurrence and merges by verification ordinal. An evidence-free aggregate never clears existing evidence. The graph classifier never qualifies an artifact from its filename, label, or verification evidence.

## 14. Required fixture inventory

Every fixture in this section is a complete artifact. A fixture is passed as the full result of a successful `read`, including the final LF where the literal contains one. Expected values are literal `ready` or `empty` strings. Tests must not derive expectations by copying implementation expressions, counting classifier internals, or calling the classifier to generate the expected result.

### 14.1 Core vectors

Use this JSON vector inventory. The `text` values are exact UTF-8 strings.

```json
[
  {"id":"BARE","expected":"empty","text":"progress"},
  {"id":"HEADING","expected":"ready","text":"progress\n├─ contracts done\n└─ tests pending\n"},
  {"id":"BUILD-U","expected":"ready","text":"Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"},
  {"id":"LOWERCASE-SUMMARY","expected":"ready","text":"├─ contracts done\n└─ tests pending\nprogress done: 3/4\n"},
  {"id":"LEGACY-FRACTION","expected":"ready","text":"├─ contracts done\n└─ tests pending\nPROGRESS 2/3\n"},
  {"id":"BOM-BUILD-U","expected":"ready","text":"\ufeffBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"},
  {"id":"BUILD-A","expected":"ready","text":"Build progress\n+- contracts done\n+- tests pending\nPROGRESS done: 3/4\n"},
  {"id":"SUMMARY","expected":"ready","text":"├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"},
  {"id":"METER","expected":"ready","text":"├─ contracts\n└─ tests\n[#####-----] 50%\n"},
  {"id":"NO-EVIDENCE","expected":"empty","text":"├─ contracts done\n└─ tests pending\n"},
  {"id":"ONE-ROW","expected":"empty","text":"Progress graph\n└─ contracts done\nPROGRESS done: 1/1\n"},
  {"id":"ONE-MILESTONE","expected":"empty","text":"PM WORKFLOW\n ✓ Design done\n  │\nPROGRESS  no work items yet\n"},
  {"id":"TWO-MILESTONES","expected":"ready","text":"PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\n"},
  {"id":"CONNECTORS","expected":"empty","text":"PM WORKFLOW\n  │\n  │\nPROGRESS  no work items yet\n"},
  {"id":"CITATION","expected":"empty","text":"PM WORKFLOW   graph #8 unchanged\nfingerprint abcdef12  ·  gen 1  ·  0 lanes  ·  0 tasks\nbookmark: find \"graph #8\" (Ctrl+F)\n"},
  {"id":"PATH","expected":"empty","text":"/tmp/progress-12.txt"},
  {"id":"URL","expected":"empty","text":"https://example.test/progress.done"},
  {"id":"PROSE","expected":"empty","text":"A report named progress-12.txt containing ordinary prose."},
  {"id":"PIPES","expected":"empty","text":"# progress\nvalue: int | None = None\nprint(value)\n"},
  {"id":"SOURCE-STRING","expected":"empty","text":"import sys\ngraph = \"\"\"\nBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n\"\"\"\nprint(graph)\n"},
  {"id":"SOURCE-PREFIX","expected":"empty","text":"from pathlib import Path\n\nBuild progress\n├─ contracts done\n└─ tests pending\n"},
  {"id":"SOURCE-SUFFIX","expected":"empty","text":"Build progress\n+- contracts done\n+- tests pending\nprint(\"progress\")\n"},
  {"id":"SOURCE-COMMENTS","expected":"empty","text":"# Build progress\n# ├─ contracts done\n# └─ tests pending\n"},
  {"id":"DOCUMENT","expected":"empty","text":"Example output\n```text\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n"},
  {"id":"FENCED","expected":"ready","text":"```text\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n"},
  {"id":"SOURCE-FENCE","expected":"empty","text":"```python\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n"},
  {"id":"DISTANT","expected":"empty","text":"progress\n\n├─ contracts done\n└─ tests pending\n"},
  {"id":"ORPHAN-DEPENDENCY","expected":"empty","text":"PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\n    T-018\n"},
  {"id":"ORPHAN-NOTE","expected":"empty","text":"PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\nPROGRESS  no work items yet\n    records\n"}
]
```

The `TWO-MILESTONES` vector is a minimal PM layout. It has two milestone rows and connecting rails. It does not require a numeric summary. The `ONE-MILESTONE` vector remains empty because one milestone is insufficient.

### 14.2 PM-U and PM-A complete renderer snapshots

Copy these exact artifacts into repository fixtures. The Unicode fixture uses U+2500/U+2502 structural glyphs and Unicode field separators. The ASCII fixture uses ASCII structural glyphs and separators.

#### PM-U

```text
PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
──────────────────────────────────────────────────────────────────────────────
 ✓ Design ······························································· done
  │
 ✓ Spec ································································· done
  │
 ✓ Plan + manifest ······················································ done
  │
 ● Lanes
  │ topology: manifest
  ├─ ◐ lane review           1/1 [██████████] 100% waiting
  │    ✓ T-018
  ├─ ● lane session          1/2 [█████░░░░░]  50% running
  │    ✓ T-018
  │    ○ T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018, T-018,
         T-018
  └─ ● merge gate            0/2 [░░░░░░░░░░]   0% running
  │
 ○ Audit ····························································· pending
  │
 ○ Delivery ·························································· pending
  │
──────────────────────────────────────────────────────────────────────────────
PROGRESS  lanes 1/2 tasks (50%)  ·  0 of 2 lane(s) complete
          1 active  ·  1 waiting  ·  0 pending  ·  0 failed  ·  0 unknown
! task total 2 differs from lane membership 3
```

Expected classification is `ready`. Its exact artifact SHA-256 is `10e3cbbe07b3a43df2be15e6786705a3a4b0686811701b93e17261db1ca98ca2` when encoded as UTF-8 with the final LF.

#### PM-A

```text
PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
------------------------------------------------------------------------------
 [x] Design ............................................................. done
    |
 [x] Spec ............................................................... done
    |
 [x] Plan + manifest .................................................... done
    |
 [>] Lanes
    | topology: manifest
    +- [~] lane review           1/1 [##########] 100% waiting
    |    [x] T-018
    +- [>] lane session          1/2 [#####-----]  50% running
    |    [x] T-018
    |    [ ] T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018,
             T-018, T-018
    +- [>] merge gate            0/2 [----------]   0% running
    |
 [ ] Audit ........................................................... pending
    |
 [ ] Delivery ........................................................ pending
    |
------------------------------------------------------------------------------
PROGRESS  lanes 1/2 tasks (50%)  |  0 of 2 lane(s) complete
          1 active  |  1 waiting  |  0 pending  |  0 failed  |  0 unknown
! task total 2 differs from lane membership 3
```

Expected classification is `ready`. Its exact artifact SHA-256 is `d9e30a3bb133d1599a23ebd64f421cc0b5d1fed6c5ffc647cb555ad01f161143` when encoded as UTF-8 with the final LF.

### 14.3 PM-SDD-U and PM-SDD-A complete compatibility snapshots

These fixtures exercise available live records, unavailable records, wrapped reasons, optional hashes, wrapped hash lines, and the final snapshot marker. They are compatibility fixtures and do not claim current-renderer provenance. Tests must copy their literal bytes and must not read an installed skill or host path.

| Fixture | Byte length | Artifact SHA-256 |
| --- | ---: | --- |
| PM-SDD-U | 3162 | `c00b587e631c9b8ee0e98bc7813d1344ac4b29d18c3da54eb6cdbb37a4d3e613` |
| PM-SDD-A | 2436 | `5bbb5bdd19bbb558315011a39d8f036a8a5c00f8644cd7f840a2070e9d4fdc63` |

#### PM-SDD-U

```text
PM WORKFLOW   graph #1  ·  pm-run-20260912-012815-01038a52  ·  epoch 1
────────────────────────────────────────────────────────────────────────────────
 ✓ Design ································································· done
  │
 ✓ Spec ··································································· done
  │
 ✓ Plan + manifest ························································ done
  │
 ✓ Lanes
  │ topology: none
 PM integration / dependencies
SDD task state  1 reviewed · SHORT-TASK current · 1 pending · 1 under final review
  ├─ ● lane review-lane 0/3 [░░░░░░░░░░]   0% running
  │    ◈ TASK-REVIEW-ALPHA
  │    ◐ TASK-SESSION-BETA
  │    ○ TASK-DOCS-GAMMA
  └─ ● lane short-lane 0/1 [░░░░░░░░░░]   0% running
  │    ● SHORT-TASK
  │
 ✓ Audit ·································································· done
  │
 ✓ Delivery ······························································· done
  │
────────────────────────────────────────────────────────────────────────────────
INTEGRATION  0/0 integrated
PROGRESS  no work items yet
LIVE SDD lane review-lane — ACCEPTED PM EVIDENCE
SDD revision 27 — FINAL_REVIEW_PENDING
SDD run ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss
TASK-REVIEW-ALPHA reviewed — not integrated
TASK-SESSION-BETA under final review — FINAL_REVIEW_PENDING
TASK-DOCS-GAMMA pending
State SHA-256 1111111111111111111111111111111111111111111111111111111111111111
Progress SHA-256
  2222222222222222222222222222222222222222222222222222222222222222
Previous state SHA-256
  3333333333333333333333333333333333333333333333333333333333333333
Typed event SHA-256
  4444444444444444444444444444444444444444444444444444444444444444
LIVE SDD lane short-lane — LIVE / UNCAPTURED
SDD revision 8 — IMPLEMENT_RUNNING
SDD run rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr
SHORT-TASK current — IMPLEMENT_RUNNING
State SHA-256 5555555555555555555555555555555555555555555555555555555555555555
Progress SHA-256
  6666666666666666666666666666666666666666666666666666666666666666
LIVE SDD UNAVAILABLE — lane unavailable-lane
The lane state and progress evidence could not be read because the pinned files
  changed during the authoritative snapshot check.
LIVE SDD SNAPSHOT SHA-256
514bd8c79dd506858244ddbb2294ef7fe3c114bc80cd2d0ac1fa8c5402c29ecf
! edges unavailable: no manifest parsed
! manifest and ledger lane topology both unavailable
```

#### PM-SDD-A

```text
PM WORKFLOW   graph #1  |  pm-run-20260912-012815-01038a52  |  epoch 1
------------------------------------------------------------------------------
 [x] Design ............................................................. done
    |
 [x] Spec ............................................................... done
    |
 [x] Plan + manifest .................................................... done
    |
 [x] Lanes
    | topology: none
 PM integration / dependencies
SDD task state  1 reviewed | SHORT-TASK current | 1 pending | 1 under final review
    +- [>] lane review-lane 0/3 [----------]   0% running
    |    [r] TASK-REVIEW-ALPHA
    |    [~] TASK-SESSION-BETA
    |    [ ] TASK-DOCS-GAMMA
    +- [>] lane short-lane 0/1 [----------]   0% running
    |    [>] SHORT-TASK
    |
 [x] Audit .............................................................. done
    |
 [x] Delivery ........................................................... done
    |
------------------------------------------------------------------------------
INTEGRATION  0/0 integrated
PROGRESS  no work items yet
LIVE SDD lane review-lane - ACCEPTED PM EVIDENCE
SDD revision 27 - FINAL_REVIEW_PENDING
SDD run ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss
TASK-REVIEW-ALPHA reviewed - not integrated
TASK-SESSION-BETA under final review - FINAL_REVIEW_PENDING
TASK-DOCS-GAMMA pending
State SHA-256 1111111111111111111111111111111111111111111111111111111111111111
Progress SHA-256
  2222222222222222222222222222222222222222222222222222222222222222
Previous state SHA-256
  3333333333333333333333333333333333333333333333333333333333333333
Typed event SHA-256
  4444444444444444444444444444444444444444444444444444444444444444
LIVE SDD lane short-lane - LIVE / UNCAPTURED
SDD revision 8 - IMPLEMENT_RUNNING
SDD run rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr
SHORT-TASK current - IMPLEMENT_RUNNING
State SHA-256 5555555555555555555555555555555555555555555555555555555555555555
Progress SHA-256
  6666666666666666666666666666666666666666666666666666666666666666
LIVE SDD UNAVAILABLE - lane unavailable-lane
The lane state and progress evidence could not be read because the pinned
  files changed during the authoritative snapshot check.
LIVE SDD SNAPSHOT SHA-256
514bd8c79dd506858244ddbb2294ef7fe3c114bc80cd2d0ac1fa8c5402c29ecf
! edges unavailable: no manifest parsed
! manifest and ledger lane topology both unavailable
```

Expected classification is `ready` for both PM-SDD snapshots. The `Progress SHA-256` and optional hash fields may be physically wrapped exactly as shown. The parser must join owned continuations before validating the 64-character digest.

### 14.4 Workflow-only renderer fixtures

These four artifacts are required concrete fixtures. Each has the complete workflow layout, at least two milestone rows, connecting rails, and `PROGRESS  no work items yet`. Each must classify as `ready`. No lane group, numeric task summary, branch row, or progress meter is required.

#### WF-U-TOPOLOGY-UNAVAILABLE

```text
PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
──────────────────────────────────────────────────────────────────────────────
 ● Design ····························································· running
  │
 ○ Spec ······························································ pending
  │
 ○ Plan + manifest ··················································· pending
  │
 ○ Lanes ······················································· topology unavailable
  │
 ○ Audit ····························································· pending
  │
 ○ Delivery ·························································· pending
  │
──────────────────────────────────────────────────────────────────────────────
PROGRESS  no work items yet
```

#### WF-A-TOPOLOGY-UNAVAILABLE

```text
PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
------------------------------------------------------------------------------
 [>] Design .......................................................... running
    |
 [ ] Spec ............................................................ pending
    |
 [ ] Plan + manifest ................................................. pending
    |
 [ ] Lanes ................................................. topology unavailable
    |
 [ ] Audit ........................................................... pending
    |
 [ ] Delivery ........................................................ pending
    |
------------------------------------------------------------------------------
PROGRESS  no work items yet
```

#### WF-U-NO-LANES-DERIVED

```text
PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
──────────────────────────────────────────────────────────────────────────────
 ● Design ····························································· running
  │
 ○ Spec ······························································ pending
  │
 ○ Plan + manifest ··················································· pending
  │
 ○ Lanes ····················································· no lanes derived yet
  │
 ○ Audit ····························································· pending
  │
 ○ Delivery ·························································· pending
  │
──────────────────────────────────────────────────────────────────────────────
PROGRESS  no work items yet
```

#### WF-A-NO-LANES-DERIVED

```text
PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
------------------------------------------------------------------------------
 [>] Design .......................................................... running
    |
 [ ] Spec ............................................................ pending
    |
 [ ] Plan + manifest ................................................. pending
    |
 [ ] Lanes .................................................. no lanes derived yet
    |
 [ ] Audit ........................................................... pending
    |
 [ ] Delivery ........................................................ pending
    |
------------------------------------------------------------------------------
PROGRESS  no work items yet
```

The four suffixes are exact complete-artifact fixtures. Tests must assert each is ready in Unicode and ASCII form. Tests must also mutate the suffix onto `Design` and assert empty, and mutate only the suffix text to an unrecognized phrase on `Lanes` and assert empty.

#### WF-U-N-TASKS

This is the complete `WF-U-TOPOLOGY-UNAVAILABLE` artifact with its final line replaced by the exact Unicode summary `PROGRESS  lanes n/n (n/a)  ·  0 lane(s)`. It is a literal complete fixture expected to classify as `ready`.

#### WF-A-N-TASKS

This is the complete `WF-A-TOPOLOGY-UNAVAILABLE` artifact with its final line replaced by the exact ASCII summary `PROGRESS  lanes n/n (n/a)  |  0 lane(s)`. It is a literal complete fixture expected to classify as `ready`.

The `n/n` summary fixtures must be copied as complete repository fixtures with their exact bytes. Tests must assert the literal `ready` result for both and must reject `PROGRESS  lanes 0/0 (n/a)` when the no-task form is expected.

### 14.5 Required variants and resolver scenarios

Add these literal variants to resolver coverage.

| Variant | Expected result |
| --- | --- |
| PM-U with a ten-space unknown-status continuation after its numeric summary | `ready` |
| PM-A with a ten-space unknown-status continuation after its numeric summary | `ready` |
| WF-U with a ten-space unknown-status continuation after `PROGRESS  no work items yet` | `ready` |
| WF-A with a ten-space unknown-status continuation after `PROGRESS  no work items yet` | `ready` |
| WF-U-N-TASKS with a ten-space unknown-status continuation after literal `n/n` | `ready` |
| WF-A-N-TASKS with a ten-space unknown-status continuation after literal `n/n` | `ready` |
| WF-U-N-TASKS with literal `PROGRESS  lanes n/n (n/a)  ·  0 lane(s)` | `ready` |
| WF-A-N-TASKS with literal `PROGRESS  lanes n/n (n/a)  |  0 lane(s)` | `ready` |
| PM-U-DETACHED-DEPENDENCY with a detached four-space dependency clause | `ready` |
| PM-A-DETACHED-DEPENDENCY with a detached four-space dependency clause | `ready` |
| PM-U-DETACHED-DEPENDENCY with a three-space clause or wrong-indented continuation | `empty` |
| PM-A-DETACHED-DEPENDENCY with a five-space clause or wrong-indented continuation | `empty` |
| PM-U dependency continuation replaced by an unindented `T-018` | `empty` |
| PM-U final note replaced by `! task total differs\n    from lane membership\n` | `ready` |
| Append `print("progress")\n` to PM-U, PM-A, WF-U, or WF-A | `empty` |
| Replace both labeled rows in HEADING with one rail | `empty` |
| Use BUILD-U at an extensionless file target | `ready` |
| Use BUILD-U at an extensionless HTTP(S) URL | `ready` |
| Replace BUILD-U text with SOURCE-STRING at the same target | `empty` |
| Probe prefix resembles BUILD-U but full read is SOURCE-STRING | `empty` |
| Probe prefix is ordinary but full read is BUILD-U | `ready` |
| Valid PM-U or PM-A artifact larger than 8,192 bytes with owned diagnostic continuations | `ready` with complete returned text |

The unknown-status continuation variants insert exactly ten U+0020 characters followed by `? unrecognized status token(s): stale` immediately after the owned summary continuation and before any diagnostic note. The no-work, `n/n`, and numeric variants are literal complete artifacts with `ready` expectations in both character sets. A three-space or four-space indentation, or a continuation after an unrelated line, must classify empty.

Add literal `LONG-PM-U` and `LONG-PM-A` fixtures by taking the corresponding complete PM-U and PM-A artifacts and appending 80 diagnostic notes in renderer character-set-neutral note syntax. Each note is `! long diagnostic note NN ` followed by exactly 128 ASCII `x` characters, where `NN` is the two-digit sequence from `01` through `80`, followed by LF. The resulting artifact must exceed 8,192 bytes, remain a complete admitted graph, classify as `ready`, and preserve the exact returned text. Run both through the probe path so the 8,192-byte prefix is graph-like while the complete read exceeds the probe limit.

The detached dependency fixtures are literal complete artifacts derived from PM-U and PM-A. Remove the inline `needs` clause from the `T-019` membership row, then place `    needs T-018, T-018, T-018,` on the immediately following line with exactly four U+0020 characters at column zero, followed by a physical continuation `    T-018` with exactly four spaces and a nonempty ID. The Unicode and ASCII fixtures retain their own structural glyphs. The wrong-indentation variants change the detached clause to three or five leading spaces and must classify empty. The inline continuation variants remain separately covered by PM-U and PM-A.

Run every core vector, the lowercase summary vector, PM-U, PM-A, PM-SDD-U, PM-SDD-A, all four workflow-only fixtures, both `n/n` fixtures, all six unknown-status summary variants, both detached-dependency fixtures, and both long-read fixtures through uncached resolution, a cold cache, and a warm cache. Run the same set after changing a previously ready target from BUILD-U to SOURCE-STRING. Run ordinary revalidation and bypass refresh. Expected classification remains the literal fixture value.

## 15. Test seams and exact test expectations

### 15.1 Resolver seam

Use `resolveLatestGraph` or `createCachedGraphResolver` with fake `PluginSessionLinkSnapshot`, probe, and read functions. The fake probe returns a bounded prefix and the fake full read returns the complete artifact result. The expected status comes from the fixture inventory.

Tests must assert the exact call sequence and options.

- Candidates are probed one at a time in newest-first order.
- A successful probe is followed by one full read.
- A graphless full read proceeds to the next older candidate.
- A full-read error terminates the run and no older candidate is read.
- Probe budget is 24 and read budget is 8.
- A newer probe failure followed by an older graph yields `latest readable graph` and the newest unreadable record.
- An ordinary graphless candidate does not create `newerUnreadable`.
- A ready result preserves the complete original text, including a BOM.
- A cache hit is reused only when the cached text equals the full read text.
- A bypass run sends its bypass decision to every probe and full read, does not read the classification cache, and does not write it.
- A stale `isCurrent()` result does not write the cache.

Expected values are literal fixture statuses. No test may implement a second copy of the production grammar or compute expected readiness from the resolver's internal helpers.

### 15.2 Classifier boundary seam

PM-shaped classification remains private. Tests must prove the boundary by inspecting imports and calls.

- `graphResolver.ts` has no PM package import.
- `graphResolver.ts` does not call a PM renderer or protocol validator.
- The classifier accepts only a string and private parser state.
- The classifier has no `fs`, URL fetch, session service, environment, or plugin runtime access.
- The plugin test proves the contribution uses generic session links and does not inspect PM names, labels, paths, custom entries, or filenames.

A source-level test or static review may verify these conditions. It must not expose a new PM-specific public export to make the test easier.

### 15.3 URL transport seam

Use `probeSessionLinkUrl`, `readSessionLinkUrl`, and injected `SessionLinksControllerDependencies` with a mocked global `fetch`.

- Ordinary probe and read use `cache: "default"`.
- Bypass probe and read use `cache: "no-store"`.
- Fetch receives `credentials: "omit"`, `redirect: "follow"`, and an `AbortSignal`.
- A leading UTF-8 BOM returns text beginning with U+FEFF.
- The returned size includes BOM bytes.
- The returned digest hashes BOM bytes.
- A graph with a leading BOM classifies ready after the classifier removes one BOM only from its view.
- A cached graphless or failed URL becomes available on bypass without a new target identity.
- A rejected fetch returns `network`, never `cors`.
- Unsupported redirect schemes, media types, invalid UTF-8, non-2xx status, limits, and deadlines retain inherited results.

### 15.4 Availability-controller seam

Use injected `createResolver`, deterministic timers, `now`, `onChange`, and controllable promises.

- Initial `ready` and `incomplete` snapshots resolve once.
- A ready graph from an incomplete source carries the exact source status and reason.
- Empty, error, incomplete, loading, and idle projections have no ready dot.
- A status-only source transition retires the old operation.
- An unchanged link-set key with only a revision change does not restart resolution.
- Target, branch epoch, workspace, service, or link-set changes retire the old result.
- Manual refresh awaits `links.refresh()` before the bypass resolver pass.
- Scheduled revalidation uses bypass and begins 30 seconds after settlement.
- A deadline publishes no positive result and ignores the late resolver completion.
- Hiding the document or owners aborts work and clears timers.
- A visible dialog keeps work active while the rail owner is false.
- The same resolution object reaches the badge projection and dialog projection.

### 15.5 Plugin and element seam

Use the existing jsdom plugin and custom-element tests.

- Activation without the session-links capability contributes no Activity Rail item.
- The current selected-session and Project Manager eligibility predicate remains unchanged.
- A selected eligible session with an empty resolution keeps the icon and has no dot.
- A ready resolution supplies exactly one decorative availability dot.
- Loading, empty, error, incomplete, and ready presentations match Section 12.
- The empty presentation contains both exact strings from Option A.
- The element performs no link service calls.
- Graph text remains exact in a preformatted element.
- File targets retain Copy path. HTTP(S) targets retain Open. Refresh delegates to the host.

### 15.6 Regressions to retire

Replace tests that assert the old four regexes or the old synthetic `pmFullRenderText` as a graph. The new positive PM tests use the literal PM-U or PM-A snapshots. Existing tests for generic non-PM graphs use BUILD-U, BUILD-A, SUMMARY, or METER. Existing tests for false positives use BARE, PATH, URL, PROSE, PIPES, SOURCE-STRING, SOURCE-PREFIX, SOURCE-SUFFIX, SOURCE-COMMENTS, DOCUMENT, SOURCE-FENCE, DISTANT, ORPHAN-DEPENDENCY, and ORPHAN-NOTE.

A formerly accepted prefix followed by arbitrary prose must classify empty. A screenshot-style Python source must classify empty. A graph-free controller integration must publish empty and the plugin must render the exact empty text without source content. A positive controller integration must publish ready, supply the dot, and render the complete graph text.

## 16. Planner sequencing

The implementation planner should execute the work in this order.

1. Copy the literal fixtures and add resolver regressions with independent expected values. Record the old-production RED evidence for the false positives before changing the classifier.
2. Implement complete-artifact normalization and generic tree grammar in private resolver helpers. Replace the four-regex signal count with the boolean complete-artifact result.
3. Add PM workflow, PM-SDD, and the four workflow-only `Lanes` suffix rules. Verify all positive and negative fixture variants through the resolver seam.
4. Change the private classification cache value, cache freshness check, cache bound, stale insertion fence, and bypass behavior.
5. Thread the bypass decision through probe and full-read options. Preserve the existing resolver budgets, traversal, terminal read errors, newer unreadable reporting, and verification result.
6. Change URL decoding to fatal BOM-preserving UTF-8 and add the leading-BOM transport regression. Verify ordinary and no-store cache modes.
7. Run availability-controller regressions for target generations, source snapshots, refresh, scheduled revalidation, deadline, and stale completions.
8. Run plugin and element regressions for Option A. Confirm the icon eligibility predicate remains unchanged and only the dot depends on ready graph availability.
9. Run the full acceptance commands and static scope checks. Add the implementation Changeset in the implementation follow-up, outside this specification-only task.

## 17. Acceptance commands

Run focused tests from the repository root after implementation.

```bash
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm test -- --run pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts
npm test -- --run src/client/src/controllers/sessionLinksController.test.ts
npm test -- --run src/client/src/api/parsers.sessionArtifact.test.ts
```

Then run the repository verification profile.

```bash
npm run typecheck
npm run lint
npm run knip
npm run verify:fast
```

When a browser environment supports it, open the normal progress-graph dialog entry point with a graph-free artifact and with a valid graph. Verify the selected option A icon, availability dot, empty strings, and complete graph text in the rendered dialog. Record which browser check ran and its actual result in the verification report. If the environment does not support the browser check, record that it was unavailable and retain the focused and repository verification results.

The focused test run must prove these result classes.

| Scenario | Required result |
| --- | --- |
| Complete valid generic tree | `ready` |
| Complete valid PM-U, PM-A, PM-SDD-U, and PM-SDD-A | `ready` |
| All four workflow-only suffix fixtures | `ready` |
| Bare progress, path, URL, prose, source code, source wrapper, and embedded document | `empty` |
| Newer probe failure followed by older graph | `ready` with `latest readable graph` |
| Full-read failure | `error` with no older fallback |
| Exhausted probe or read budget | `incomplete` with the exact reason |
| URL BOM artifact | `ready` with U+FEFF retained in returned text |
| Graphless controller integration | `empty` and no dot |
| Ready controller integration | `ready` and dot present |
| Stale target or operation completion | no state or cache publication |

Run specification-only checks for this document from the integration worktree.

```bash
sha256sum docs/superpowers/specs/2026-12-27-progress-graph-content-detection-design.md
git hash-object docs/superpowers/specs/2026-12-27-progress-graph-content-detection-design.md
git diff --check -- docs/superpowers/specs/2026-12-27-progress-graph-content-detection-spec.md
rg -n -e 'T''ODO' -e 'T''BD' -e 'FIX''ME' -e '<place''holder>' docs/superpowers/specs/2026-12-27-progress-graph-content-detection-spec.md || true
rg -n '[[:blank:]]+$' docs/superpowers/specs/2026-12-27-progress-graph-content-detection-spec.md || true
git status --short --untracked-files=all
```

The design SHA-256 command must print `80f185510314f04f659d93396f4151273fa8a5493366acdbf5d4e4a2d8bf8782`. The design blob command must print `0ea4fb708b3d63dd558a6c4b50372ca4a13586d6`. The final worktree check for this task must show only the requested specification as a new path, with no source, test, package, or approved-design mutation.

## 18. Operational boundary

This feature changes browser, resolver, controller, and plugin behavior. It does not change `src/server/sessiond.ts`, session runtime ownership, the session daemon protocol, or any code path loaded only by the session daemon. The implementation therefore does not require a manual session-daemon restart under the project agent notes. Normal UI/API autoreload is sufficient after implementation.
