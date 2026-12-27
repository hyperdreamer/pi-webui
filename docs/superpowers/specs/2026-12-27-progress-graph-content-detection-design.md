# Progress graph content detection

## Goal and selected behavior

The Progress graph viewer must show a genuine linked progress graph. When a completed scan finds no graph, it must show the existing empty state.

The user selected option A with the reply "Use A" on 2026-12-24. Keep the icon visible under its existing eligibility rules. Show its availability dot only when the shared controller reports a ready graph. The dialog displays "No progress graph found" and "Linked artifacts did not contain a graph." for an empty result.

The selected option A behavior is the authoritative UI contract from collaboration. The mockup is not a runtime input or an implementation dependency.

## Reproduced defect

`pi-webui-plugins/session-graph/graphResolver.ts` counts four independent regular-expression matches and accepts two matches. Both the header and summary expressions match the bare word progress. The branch expression also accepts any pipe character. Direct resolver calls accepted the text `progress`, a path containing progress, and a Python snippet with a progress comment as ready graphs. Existing tests explicitly assert these false positives.

The screenshot shows `author-ukm-course-deliverables/scripts/verify.py` being presented as the latest graph. Correct classification at the shared resolver will also correct the dot and dialog because both use its result.

## Detection boundary

Keep classification as a pure content decision within the existing resolver. Inspect the complete successfully read artifact. Require graph layout and independent progress evidence together. A repeated keyword must never establish two independent criteria. The following rules clarify the contracts raised in PGD-001 and PGD-002 within the selected behavior. This design expressly amends and supersedes the following classifier requirements.

- The classifier signal contract in section 9 of `docs/superpowers/specs/2026-11-22-activity-rail-linked-graph-spec.md`, including its four exact regular expressions and two-signal acceptance rule.
- The prohibition on changing the graph signal in section 1 of `docs/superpowers/specs/2026-11-24-session-graph-badge-and-theme-spec.md` and the requirement to retain the existing content signals in section 7.2 of that specification.

Implementations and reviews use the complete-artifact rules below as the current classifier contract for both specifications. Every other requirement in both specifications remains in force, including resolver traversal, budgets, cache behavior, error arbitration, UI behavior, and the generic session-link boundaries.

### Scoped repair decisions

- The `LEGACY-FRACTION` fixture follows the tree grammar. Its two branch rows precede the `PROGRESS 2/3` summary line, so the fixture tests the legacy fraction form without requiring a grammar exception.
- The PM-shaped rules below are a narrow compatibility exception for literal renderer-shaped content. They authorize recognition of complete PM text snapshots in this classifier only. They do not add PM integration, PM imports, PM state reads, PM skill or filename requirements, renderer execution, or PM protocol validation. The plugin continues to use the generic session-link capability and accepts a graph solely from artifact bytes.
- `bypassCache` is threaded through both probe and full-read calls. A bypass refresh skips and does not populate both caches, so a cached probe failure cannot suppress a newly available artifact at the same URL.

### Complete artifact rules

Spaces and indentation below mean U+0020. A blank line contains only zero or more such spaces. Decimal values use ASCII digits. A printable payload is a sequence of Unicode scalar values containing at least one non-space character and excluding C0 controls, DEL, and unpaired surrogates. Literal escaped sequences such as `\u{0009}` remain payload text. Tabs cannot supply indentation. Grammar literals are case-sensitive unless stated otherwise.

1. For classification, remove exactly one leading U+FEFF from a classification-only view, then split LF or CRLF lines, ignore trailing spaces on each line, and remove leading and trailing blank lines. Preserve indentation and all remaining content. Return the original artifact text when ready, including any leading BOM.
2. The remaining content must be one contiguous graph block admitted below. It may have one outer Markdown fence whose opening line is exactly three backticks, optionally followed by `text` or `plaintext`, and whose closing line is exactly three backticks. The fence must enclose the entire block. No other fence, block quote, list wrapper, or indentation removal is supported.
3. Every line inside the block must belong to its heading, layout, associated summary or meter, or explicitly admitted PM annotation. An internal blank line, arbitrary prose, orphan continuation, or unrecognized line rejects the complete artifact. Evidence cannot be assembled across separate blocks.
4. Unrecognized content before or after an otherwise valid graph also rejects the complete artifact. Do not extract a substring or strip source comments, quotes, assignments, imports, function bodies, or string delimiters. These envelope rules define detection of surrounding source context. They also reject a graph example embedded in a larger document without requiring source-language guessing.
5. Filenames, link labels, verification metadata, source language, and MIME type alone cannot qualify an artifact. Genuine graphs at extensionless paths and URLs continue through the existing service.

### Tree layout and independent evidence

A tree block consists, in order, of an optional heading, an optional horizontal rule, tree rows, an optional closing rule, and optional summary or meter lines. It must contain at least two labeled branch rows from the same character set. Unicode branch rows have a prefix made only of spaces and `│`, followed by `├─` or `└─`, a space, and a nonempty printable label. ASCII branch rows use a prefix made only of spaces and `|`, followed by `+-`, a space, and a nonempty printable label. Additional consecutive dashes in a branch marker are permitted. A line containing only the corresponding rail and spaces is permitted between branch rows. It supplies no labeled row. A horizontal rule is at least three repetitions of `─` or `-` with no other content. Rules and rails do not establish layout by themselves.

Tree labels may contain status words, but no status-bearing row is mandatory for this form. The minimum layout is two labeled branch rows. At least one separate heading, summary, or meter line must supply progress evidence. A label containing `progress`, a pipe, or a percentage cannot also supply that evidence.

A tree heading occupies the first line and, case-insensitively, is exactly `Progress`, `Progress graph`, `Build progress`, `Graph`, or `Graph #N`, where `N` is a positive decimal integer. An optional Markdown heading prefix consists of one to six `#` characters followed by one space. No other leading or trailing words are allowed. Thus `progress` alone is an eligible heading token with no layout and produces an empty result. The same heading immediately followed by two admitted branch rows qualifies. A path containing progress or a sentence mentioning progress is never a heading.

A tree summary is a complete line of one or more numeric fields, optionally prefixed by `PROGRESS` and one space. Summary and meter lines occur after the tree rows and optional closing rule in the block order above. A bare fraction field is `N/D`, where both values are nonnegative decimal integers. A named field uses `done`, `complete`, `total`, `pending`, `running`, `waiting`, `blocked`, `failed`, or `unknown`, followed by `:` or `=` with optional spaces, or by at least one space, and a nonnegative decimal count with optional `/total`. The legacy renderer form `PROGRESS 2/3` is therefore admitted without requiring a named field. Field names and `PROGRESS` are case-insensitive. Multiple fields are separated by a comma and optional spaces, at least two spaces, or a spaced `·` or `|`. A meter is a complete line with an optional `Progress ` prefix, a bracketed run of at least two cells from `█▓░` or from `#+-`, and an optional space and integer percentage from `0%` through `100%`. The cell families cannot be mixed in one meter. Summary and meter evidence must be part of the same admitted block. Bare keywords and a percentage embedded in prose are insufficient.

### PM dynamic fields and delimiters

The following rules complete the lexical contract for dynamic PM fields. A payload uses the printable-payload definition above. Remove only the U+0020 padding belonging to a field boundary when identifying its value. Internal spaces and punctuation remain payload text. Literal `\u{...}` sequences stay opaque and are never decoded. Each field must contain a non-space character. Dynamic text occupies only the positions admitted below, with physical continuations permitted only by the dependency, SDD, and diagnostic-note rules.

All fixed spaces in PM literals are exact. Alignment before a group fraction and before its percentage may contain zero or more additional spaces. Header and footer field separators are exactly `  ·  ` or `  |  `. The SDD task-state separator is exactly ` · ` or ` | `, and the live-record dash separator is exactly ` — ` or ` - `. Select the Unicode or ASCII form consistently with the block. A list comma is literal punctuation followed by exactly one space between items on the same physical line. A dependency line may instead end at that comma and resume at the required continuation indentation. Empty list items and a final comma without a continuation reject the artifact.

| Dynamic field | Lexical form and boundary |
| --- | --- |
| Counts, revisions, and graph numbers | One or more ASCII digits, with no sign, decimal point, or exponent. Graph numbers have a value greater than zero. Other counts and revisions are nonnegative. A percentage uses the same digits followed immediately by `%` and has a value from 0 through 100. Leading zeroes are permitted. |
| Heading metadata | After `graph #N`, require the selected header separator before each optional metadata field. Each field is a payload ending at the next such separator or the end of the line. A separator always divides metadata fields, and every resulting field must be nonempty. A space followed by arbitrary words immediately after `N` is invalid. The classifier treats the metadata values as opaque. |
| Topology and raw status | A topology name consumes the payload after the exact ` topology: ` prefix through the end of that line. A milestone's optional raw status has the complete suffix `unknown (TOKEN)`. Its token is the payload between that opening parenthesis and the final closing parenthesis at the end of the row. Interior parentheses are payload characters. |
| Group label and evidence | A label is `lane ` followed by a payload, or exactly `unassigned` or `merge gate`. It ends before the complete fraction, optional meter, percentage or `n/a`, and status suffix. An evidence suffix is exactly two spaces, `[`, a payload, and `]`. Its closing bracket ends the row or immediately precedes the optional cursor suffix. Interior brackets are payload characters. |
| Cursor | The suffix is exactly two spaces and `cursor ` followed by a complete JSON-number token with no internal whitespace. An optional `-` precedes either `0` or a nonzero ASCII digit followed by zero or more ASCII digits. An optional fractional part is `.` followed by one or more ASCII digits. An optional exponent is `e` or `E`, an optional `+` or `-`, and one or more ASCII digits. Converting the token to a JavaScript number must produce a finite value. The token ends at the end of the row. |
| Membership task and dependency ids | A membership task id consumes the payload after its glyph and space, ending at the first exact `   needs ` delimiter or at the end of the row. That delimiter commits the row to an inline dependency clause. Every dependency id is a payload delimited by a comma or the end of its logical list. Commas always divide ids in lists. A detached clause begins with exactly four spaces and `needs ` and belongs only to the immediately preceding task without an inline clause. |
| SDD task-state ids and unknown-status tokens | Current task ids and unknown-status tokens use the same nonempty comma-separated payload list. The current-id list ends at the exact ` current` suffix of its field. An unknown-status list consumes the rest of its summary continuation. |
| Live SDD lane name | In an available record, the name is the payload after `LIVE SDD lane ` and before the final dash separator and complete capture-status literal at the end of the logical record. In a stale or unavailable record, it is the payload after the exact `lane ` field through the end of that logical record. |
| Live SDD phase, run id, and task detail | The phase consumes the payload after the revision's dash separator. The run id consumes the payload after `SDD run `. A task detail consumes the payload after its status and dash separator. Each ends at the end of its logical record. Reviewed detail is exactly `integrated` or `not integrated`. No PM identifier or phase enumeration is imposed on these payloads. |

Apply the following delimiter precedence to displayed bytes. A failed required suffix rejects the artifact, and parsing must consume each complete row or logical record.

1. Parse a group row against its complete suffix in the order `N/D`, optional meter, percentage or `n/a`, status, optional evidence, and optional cursor. A present meter has at least two cells from the selected character set's meter family and is enclosed in `[` and `]`. Require one space between the fraction and meter, one space after the meter, and one space between percentage and status. A barless row requires one space between fraction and percentage. Alignment may add spaces before the fraction and percentage. The group status is exactly `done`, `running`, `waiting`, `pending`, `blocked`, or `unknown`. If several label/fraction divisions consume the complete row, select the leftmost fraction that leaves a valid nonempty label. Full and barless aligned rows may have no intervening space between the label and fraction, while the compact form has one. Parse an optional terminal cursor first, then the evidence suffix after the status. The evidence starts at the exact `  [` immediately following the status and ends at its last closing bracket. Delimiter-looking text inside the selected label or evidence remains payload.
2. Split an inline dependency clause at the first exact `   needs ` after the task glyph. A malformed clause cannot be reinterpreted as part of the task id. Join only its immediately following comma-owned continuations at the documented indentation. Each task has at most one inline or detached clause. On a dependency continuation, the first non-space character starts the next id. No continuation may supply an empty id.
3. Join SDD physical continuations only while a task-state annotation, live record, or its reason paragraph is open. Each starts with exactly two spaces followed by non-space payload text, and joining inserts one space. Then split SDD task-state fields at every selected separator. Admit each field at most once in the declared order of reviewed, current, pending, awaiting owner decision, under final review, and blocked. The standalone `all tasks reviewed` form cannot be combined with other fields.
4. Within an available live SDD record, recognize the required revision, run, hash, next-live-record, and snapshot prefixes in their declared positions before attempting a task record. A malformed reserved record cannot be consumed as a task id or detail. For a task record, choose the rightmost boundary of an id and a complete status-plus-dash suffix whose detail obeys the table. If no such suffix exists, require the terminal literal ` pending` and use its preceding payload as the id. Status words, dash separators, or hash labels inside an already selected detail remain payload. Reason paragraphs and diagnostic notes consume only their explicitly owned continuations.

These lexical rules classify the rendered text without recovering source identifiers or validating ledger semantics. They preserve the required milestone layout, complete-artifact envelope, independent progress evidence, and current renderer workflow-only suffixes.

### PM workflow layout

Within the narrow compatibility exception above, maintain both PM renderer character sets, including graphs before lane work begins. A PM block starts with `PM WORKFLOW`, either alone or followed by three spaces, `graph #N`, and optional printable renderer metadata on that same line. `N` is a positive decimal integer. Optional metadata is separated by `  ·  ` in Unicode output or `  |  ` in ASCII output. A PM heading supplies independent progress evidence. It still requires layout. A PM block uses one character set consistently for structural glyphs, rails, rules, leader dots, and field separators.

A PM block has an optional opening rule, at least two distinct status-marked milestone rows connected by spine rails, an optional closing rule, and optional footer records. Milestone labels occur in renderer order as a subsequence of `Design`, `Spec`, `Plan + manifest`, `Lanes`, `Audit`, and `Delivery`. Every milestone row starts with one space, a status glyph, a space, and its label. It ends with a space and `done`, `running`, `waiting`, `pending`, `blocked`, or `unknown`, optionally with a parenthesized raw token after `unknown`. Between the label and status word, the renderer may insert a space, a run of leader dots, and a space. Unicode leaders are `·` and ASCII leaders are `.`. The `Lanes` row may omit its trailing status word and leaders when lane group rows follow. When no lane groups exist, the `Lanes` milestone may instead end with the exact renderer-specific suffix `topology unavailable` or `no lanes derived yet`. These two suffixes are admitted only for the `Lanes` milestone and remain complete literal suffixes. Its status glyph still marks that milestone.

Unicode milestone and group glyphs are `✓`, `●`, `◐`, `○`, `✗`, and `?`. ASCII equivalents are `[x]`, `[>]`, `[~]`, `[ ]`, `[!]`, and `[?]`. Task glyphs additionally allow Unicode `·` or ASCII `.`, and the reviewed-task glyph Unicode `◈` or ASCII `[r]`. Recognize these as complete glyph tokens. A bracket, dot, or pipe elsewhere in a line is insufficient. A Unicode spine rail is exactly two spaces followed by `│`. An ASCII spine rail is exactly four spaces followed by `|`. Each milestone is followed by its rail, with any `Lanes` annotations and descendants occurring before that milestone's final rail. At least two milestone rows and the connecting rail are required, even when a heading or summary is present. Branch rows and numeric task counts are unnecessary for a workflow-only graph.

The following additional lines are admitted only in their PM positions. They do not increase the minimum milestone count or independently qualify an artifact.

- Immediately below `Lanes`, a rail may carry ` topology: ` and a nonempty printable topology name. The line ` PM integration / dependencies` may follow that topology line when live SDD evidence is present. If live SDD task evidence is available, the renderer may then emit `SDD task state  ` followed by one or more fields in renderer order: a decimal count and ` reviewed`; one or more comma-separated task ids and ` current`; a decimal count followed by ` pending`, ` awaiting owner decision`, ` under final review`, or ` blocked`; or `all tasks reviewed` when no other field applies. Fields are separated by ` · ` in Unicode output or ` | ` in ASCII output. Wrapped continuation lines begin with exactly two spaces and continue only this annotation. This line and its continuations supply no milestone or layout evidence.
- Lane group rows occur below `Lanes`. They use two spaces and `├─` or `└─` in Unicode, or four spaces and `+-` in ASCII, followed by a space, a group glyph, and a space. Their payload has `lane ` and a nonempty name, `unassigned`, or `merge gate`, followed by a decimal fraction, an optional bracketed meter, `0%` through `100%` or `n/a`, and a status word. Alignment spaces, a trailing bracketed evidence value, and a trailing `cursor ` with a finite numeric value are permitted. Full, barless, and compact renderer alignments are all admitted. Counts and percentages are recognized syntactically without recomputing progress.
- Membership task rows follow their owning group. Their prefix is the rail indentation, the rail, four spaces, a task glyph, and a space, followed by a nonempty printable task id. An optional inline dependency clause begins with three spaces and `needs `. A detached clause may instead immediately follow the task row on a line beginning with exactly four spaces and `needs `.
- A dependency list is nonempty and comma-separated. A physical line ending in a comma may continue immediately on the next line. Inline continuations are indented to the task-id column, accounting for the glyph width. Detached continuations have exactly four spaces. The final line must end in a nonempty dependency without a trailing comma. A bare indented id anywhere else is an orphan and rejects the artifact. These rules admit both forms of wrapping without treating any indented source line as a continuation.

### PM summaries and diagnostic records

After the milestone layout and optional closing rule, admit an optional `INTEGRATION  N/D integrated` line, then at most one PM progress summary in one of the renderer forms below. `N`, `D`, `P`, `C`, and `L` stand for decimal integers, with `P` in the range 0 through 100. Separators use the selected character set. The no-work summary is valid with workflow layout even though it has no numeric count.

- `PROGRESS  no work items yet`
- `PROGRESS  lanes n/n (n/a)` followed by a separator and `L lane(s)`
- `PROGRESS  lanes N/D tasks (P%)` followed by a separator and `C of L lane(s) complete`

The numeric task summary may be followed by a single line beginning with ten spaces and the five decimal counters in order, `active`, `waiting`, `pending`, `failed`, and `unknown`, separated by the renderer separator. An additional line beginning with ten spaces and `? unrecognized status token(s): ` plus nonempty printable tokens is permitted after a PM progress summary. These continuations are tied to that summary and never count as layout.

Full PM output may then contain live SDD records. Recognize each logical record before interpreting its fields. A physical continuation beginning with exactly two spaces joins the preceding logical record with a space. Other free text is forbidden except for the single optional reason paragraph described below. Unicode uses ` — ` and ASCII uses ` - ` between fields.

- An available record begins with `LIVE SDD lane NAME` followed by the dash separator and `ACCEPTED PM EVIDENCE` or `LIVE / UNCAPTURED`. It is followed by `SDD revision N` and the dash separator and a nonempty phase, then `SDD run ID`, zero or more task records, `State SHA-256 HEX`, `Progress SHA-256 HEX`, optional `Previous state SHA-256 HEX`, and optional `Typed event SHA-256 HEX`. Each `HEX` is exactly 64 hexadecimal characters.
- A task record has a nonempty id followed by `pending`, or by one of `reviewed`, `under final review`, `awaiting owner decision`, `blocked`, or `current` and the dash separator and its nonempty detail. Reviewed details are `integrated` or `not integrated`.
- An unavailable record begins with `LIVE SDD STALE` or `LIVE SDD UNAVAILABLE`, followed by the dash separator and `lane NAME`. It may be followed by exactly one nonempty printable reason paragraph, with any wrapped physical continuations indented by two spaces. The reason ends before the next `LIVE SDD` record or snapshot marker.
- One or more live SDD records must end with `LIVE SDD SNAPSHOT SHA-256` and a line containing exactly 64 hexadecimal characters. An isolated live SDD marker, hash, or continuation is insufficient.

Finally, zero or more diagnostic notes may follow a PM summary or completed live SDD section. Each note begins at column zero with `! ` and nonempty printable text. Its immediate wrapped continuations begin with exactly four spaces and nonempty printable text. A continuation is admitted only while reading that note. Notes are allowed at the end of the graph, supply no heading or layout evidence, and cannot introduce a graph block elsewhere in an artifact.

These are content classification rules. They do not validate PM ledger semantics, authenticate a renderer, or execute any linked content. Do not add a renderer dependency or filesystem access to the classifier.

## Resolver and controller integration

Retain newest-first candidate traversal, complete-artifact reads, current probe and read budgets, unreadable-newer reporting, error precedence, verification reporting, cached revalidation, and bypass-cache refresh for both probe and read operations, together with selected-session ownership. Ordinary rejected candidates allow the scan to continue to an older genuine graph within the existing budgets. A budget-limited scan keeps its incomplete result.

Use the same classification rule for cached and uncached reads. The resolver run's `bypassCache` flag reaches every candidate probe and its corresponding full read. Each probe uses `{ maxBytes: 8192, bypassCache }`, and the full read uses `{ bypassCache }`. The approved `PluginSessionProbeOptions` and the injected file and URL probe adapters preserve this flag alongside `signal`. When `bypassCache` is true, neither probe nor read may consult or populate its cache, and URL probe and read requests use `cache: "no-store"`. A cached URL probe failure cannot prevent a bypass run from issuing a new probe at the same URL. Preserve the controller's generation checks and cache identity so a result from an older session cannot supply the active session's badge or dialog. Cache representation changes, if needed, must be updated at its existing owner.

The public plugin API and the existing empty, error, incomplete, loading, and ready presentations remain compatible.

## Architecture and scope

The main classifier change belongs in `pi-webui-plugins/session-graph/graphResolver.ts`. Keep helpers local and intention-revealing. Update `src/client/src/controllers/sessionGraphAvailabilityController.ts` only if the cache value type needs to reflect the new classifier. Use the existing plugin and element boundaries for UI coverage.

The URL artifact adapter in `src/client/src/controllers/sessionLinksController.ts` must decode UTF-8 with BOM preservation so a ready URL result can return the original artifact text required by the complete-artifact contract. This adapter change only preserves transport bytes and does not classify content. Add a URL regression that supplies a leading UTF-8 BOM and verifies the ready result retains the BOM.

This fix affects browser graph classification and its normal web/UI reload path. It requires no session-daemon runtime changes or PM integration. The PM-shaped compatibility grammar remains confined to content classification in `graphResolver.ts`. Include a patch Changeset when implementing the user-visible correction.

## Acceptance and regression coverage

1. The screenshot-style Python source, bare progress text, progress-containing filenames and URLs used as content, ordinary prose, source-code pipes, and misleading labels or verification metadata produce empty results after a complete graph-free scan.
2. A newer unrelated source file is skipped and an older genuine graph is selected within budget.
3. Full Unicode and ASCII PM outputs, PM workflow-only outputs, non-PM Build progress trees, extensionless artifacts, and URL artifacts remain ready.
4. Classification uses complete artifact bytes even when the probe prefix appears graph-like or differs from the final read.
5. The uncached and cached resolver paths agree, including refresh and changed artifact contents. A bypass refresh sends `bypassCache` to both probe and read and observes `no-store` for URL operations. URL artifacts with a leading UTF-8 BOM preserve that BOM in a ready result.
6. A real availability-controller integration with graph-free artifacts publishes empty. An eligible plugin keeps its icon visible, omits the availability dot, and renders the existing empty text without unrelated file content.
7. A real availability-controller integration with a valid graph publishes ready, supplies the availability dot, and renders that graph.
8. Existing budget, failure, verification, stale-result, and navigation tests continue to pass.

Replace classifier tests that reproduce production regexes with independent expected behavior and representative complete artifacts. In particular, retire the old signal-expression expectations and replace the synthetic `pmFullRenderText` with real renderer snapshots. Fixtures used by controller and UI tests must obey the same content contract. A formerly accepted graph prefix followed by arbitrary prose must now produce empty. Preserve long-read coverage with a complete admitted graph, such as PM output with wrapped diagnostic notes. Record failing regression evidence before changing production code.

### Complete artifact fixtures

Each fixture below is the entire artifact, with no omitted prefix or suffix. Multiline `text` blocks include a final LF. The JSON vectors encode the exact complete text using JSON string escapes. Their expected statuses assume one successfully probed and completely read candidate, a completed scan, and no service failure or exhausted budget. Test expectations must be literal `ready` or `empty` values. They must not be derived by copying classifier expressions, counting signals, or calling the classifier to create an expected value. A ready result preserves the complete original text. An empty result has no selected link or graph title.

The PM-U and PM-A snapshots match the installed `project-manager` skill's golden fixtures at `tests/fixtures/ledgers/full-unicode-78.txt` and `full-ascii-78.txt`, with SHA-256 values `10e3cbbe07b3a43df2be15e6786705a3a4b0686811701b93e17261db1ca98ca2` and `d9e30a3bb133d1599a23ebd64f421cc0b5d1fed6c5ffc647cb555ad01f161143`. The installed renderer at `scripts/lib/render.mjs` has SHA-256 `8af41363069385f60353ff47ba88b5a5f1a7e0d5b7b59f9bca74854bfe626b7c`. These citations record the current fixture and renderer evidence. Implementation tests must copy the literal artifact bytes into repository fixtures and require no installed skill or host path.

The following `PM-SDD-U` and `PM-SDD-A` artifacts are complete Unicode and ASCII compatibility fixtures for the PM-SDD grammar. They are pinned literal artifacts that exercise the accepted renderer-shaped content contract, including available SDD records, an unavailable record with wrapped reason text, available records both with and without the optional previous-state and typed-event hashes, wrapped hash lines, and the final snapshot marker and digest. The current installed renderer does not emit these PM-SDD records, so the fixtures do not claim current-renderer provenance. Treat both complete artifacts as ready. Include both in uncached, cold-cache, and warm-cache resolver coverage.

The embedded PM-SDD artifacts are pinned below by SHA-256 of their exact UTF-8 bytes. Hash only the content between each fixture's `text` fences, including its final LF and excluding the fences and surrounding Markdown. The `LIVE SDD SNAPSHOT SHA-256` value describes the renderer's SDD evidence model. Use the following pins when verifying the copied fixture bytes.

| Fixture | Byte length | Artifact SHA-256 |
| --- | --- | --- |
| PM-SDD-U | 3162 | `c00b587e631c9b8ee0e98bc7813d1344ac4b29d18c3da54eb6cdbb37a4d3e613` |
| PM-SDD-A | 2436 | `5bbb5bdd19bbb558315011a39d8f036a8a5c00f8644cd7f840a2070e9d4fdc63` |

#### PM-U is ready

This complete Unicode snapshot includes lane and task statuses, a wrapped dependency, summary counters, and a trailing diagnostic note.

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

#### PM-A is ready

This is the complete ASCII counterpart, including its different dependency indentation and wrapping.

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

#### PM-SDD-U is ready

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

#### PM-SDD-A is ready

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

#### WF-U is ready

The renderer produced this complete workflow-only Unicode artifact with no lanes or tasks. No branch marker, numeric summary, or progress bar is required.

```text
PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
──────────────────────────────────────────────────────────────────────────────
 ● Design ···························································· running
  │
 ○ Spec ······························································ pending
  │
 ○ Plan + manifest ··················································· pending
  │
 ○ Lanes ····························································· pending
  │ topology: none
  │
 ○ Audit ····························································· pending
  │
 ○ Delivery ·························································· pending
  │
──────────────────────────────────────────────────────────────────────────────
PROGRESS  no work items yet
```

#### WF-A is ready

The same complete workflow-only artifact uses ASCII status tokens and spine rails.

```text
PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
------------------------------------------------------------------------------
 [>] Design .......................................................... running
    |
 [ ] Spec ............................................................ pending
    |
 [ ] Plan + manifest ................................................. pending
    |
 [ ] Lanes ........................................................... pending
    | topology: none
    |
 [ ] Audit ........................................................... pending
    |
 [ ] Delivery ........................................................ pending
    |
------------------------------------------------------------------------------
PROGRESS  no work items yet
```

#### Heading, source-context, and minimum-layout vectors

These literal expectations define the regression boundary independently of the current regex behavior. `SOURCE-STRING` contains the same complete Build progress graph as `BUILD-U`, wrapped in Python source. `DOCUMENT` contains a fenced graph inside prose. Both reject the whole artifact. `FENCED` contains only an admitted outer text fence and its graph.

The workflow-only fixture set also includes four current-renderer snapshots. `WF-U-TOPOLOGY-UNAVAILABLE` and `WF-A-TOPOLOGY-UNAVAILABLE` use the complete Unicode and ASCII workflow layouts with `Lanes ... topology unavailable`. `WF-U-NO-LANES-DERIVED` and `WF-A-NO-LANES-DERIVED` use the corresponding layouts with `Lanes ... no lanes derived yet`. Each has at least two milestone rows, connecting rails, and the `PROGRESS  no work items yet` footer. All four are complete artifacts expected to classify as `ready`.

```json
[
  {"id":"BARE","expected":"empty","text":"progress"},
  {"id":"HEADING","expected":"ready","text":"progress\n├─ contracts done\n└─ tests pending\n"},
  {"id":"BUILD-U","expected":"ready","text":"Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"},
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

In addition to the literal inputs, exercise these precisely defined complete variants. PM-U and PM-A with CRLF line endings remain ready. Replacing only PM-U's dependency continuation with an unindented `T-018` makes it empty. Replacing only its final note with `! task total differs\n    from lane membership\n` keeps it ready, with `\n` decoded as LF. Appending `print("progress")\n` to any of PM-U, PM-A, WF-U, or WF-A makes that complete artifact empty. Replacing both labeled rows in HEADING with a single rail makes it empty. These variants pin continuation ownership and complete-artifact source rejection.

Use BUILD-U unchanged for extensionless and URL candidates and for the positive controller/UI integration. Use PIPES and SOURCE-STRING for graph-free controller/UI integration and for a newer rejected candidate before an older BUILD-U. Run every literal JSON vector and both PM-SDD snapshots through uncached resolution, a cold cache, and a warm cache. Also change a previously ready candidate from BUILD-U to SOURCE-STRING and exercise ordinary revalidation and bypass-cache refresh. Expected classifications must remain those declared here, while budgets, failures, verification, and session ownership retain their existing behavior.

## Verification

Run focused resolver, availability-controller, and plugin/element tests first. Run typecheck and relevant lint after source changes. Use the repository broad verification profile for final integration. Perform a browser check of the normal dialog entry point when the environment supports it, and report the actual verification performed.

## Design review and authorization

Option A settles the UI behavior. Independently review this design before the snapshot-bound design continuation gate. Execution approval and final specification sign-off use the PM workflow's existing gates.
