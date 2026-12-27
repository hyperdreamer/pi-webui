# Progress Graph Content Detection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the deterministic
> subagent-driven-development controller to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Session Graph viewer accept only complete graph-shaped artifacts with independent progress evidence, preserve valid generic and PM-shaped renderer output, and publish the selected Option A empty state for graph-free artifacts.

**Architecture:** Keep a pure, module-private complete-artifact classifier and the existing newest-first resolver in `pi-webui-plugins/session-graph/graphResolver.ts`. Keep URL decoding and HTTP cache policy in `SessionLinksController`, and keep one generation-fenced cached resolution in `SessionGraphAvailabilityController`. The Activity Rail contribution and graph element continue to consume the host projection, with tests proving the icon, dot, empty state, and ready graph behavior through the existing plugin boundaries.

**Tech Stack:** TypeScript, Vitest, jsdom, Lit custom elements, the PI WEBUI plugin API, browser Fetch and `TextDecoder`, SHA-256 verification, and Changesets.

**Source-plan integrity**

The starting SHA-256 for this plan-only repair is `beaf7197bba0f4c22099214cbf8240912ad559ecf290fe64d9256ff631d74267`. It identifies the source plan before these repairs. The current SHA-256 is computed from the actual saved bytes by the handoff validation below. Task 1 stamps that current digest, and all later scope and report assertions compare against that stamp. Keep the historical starting value separate from current-digest assertions. Report the final current digest outside the plan so its value covers every edited byte.

## Global Constraints

- The approved design is `docs/superpowers/specs/2026-12-27-progress-graph-content-detection-design.md` with SHA-256 `80f185510314f04f659d93396f4151273fa8a5493366acdbf5d4e4a2d8bf8782`.
- The signed-off implementation contract is `docs/superpowers/specs/2026-12-27-progress-graph-content-detection-spec.md` with SHA-256 `91069ec26b9e86658db58e0e48a1b616d3f265a0b432dd2cd030f2afccac8f4e`.
- Keep the public resolver entry point exactly `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>` and keep the public `GraphResolution` alias unchanged.
- Keep classification confined to `pi-webui-plugins/session-graph/graphResolver.ts`. The classifier remains module-private and has no PM imports, PM state reads, PM protocol validation, renderer execution, filesystem access, network access, environment lookup, session lookup, or plugin-runtime access.
- Classification uses the complete successfully read artifact. It removes exactly one leading U+FEFF only from the classification view and preserves the original decoded text in every ready result.
- Preserve `PROBE_BUDGET = 24`, `READ_BUDGET = 8`, `PROBE_BYTES = 8192`, the URL 10-second total deadline, the URL 5-second response-header deadline, and the 2 MiB full-read limit.
- A classification cache is private, stores complete text plus a boolean ready result, is keyed by `(target, sha256, size, modifiedAt ?? "")`, has a maximum of 400 insertion-ordered entries, and never reads or writes when `bypassCache` is true.
- Every resolver probe receives `maxBytes: 8192` and the run's bypass decision, and every full read receives the run's bypass decision. Bypass URL operations use `cache: "no-store"` and ordinary URL operations use `cache: "default"`.
- Preserve newest-first traversal, complete-artifact reads, read and probe budgets, terminal full-read failures, newest probe-failure arbitration, verification reporting, source ownership, stale-generation suppression, public plugin result fields, and existing loading, empty, error, incomplete, and ready presentations.
- Use no new runtime dependency. Do not modify `src/server/sessiond.ts`, session runtime ownership, the session daemon protocol, or daemon-only code.
- Add one patch Changeset for the user-visible correction. Do not edit `CHANGELOG.md` manually.
- All eight tasks run in the one sequential lane `progress-graph-content-detection`, strictly in this order. The exact same-lane predecessor edges are `Task 1 → Task 2`, `Task 2 → Task 3`, `Task 3 → Task 4`, `Task 4 → Task 5`, `Task 5 → Task 6`, `Task 6 → Task 7`, and `Task 7 → Task 8`. There are no parallel task dispatches.
- Each task implementer exclusively writes the exact owned-path patterns in its `Ownership` and `Files` blocks. Reviewers and fixers remain within that same scope. Repeated paths are serialized by the predecessor chain. `graphResolver.ts` is shared by Tasks 2, 3, and 4. `linkedGraph.test.ts` is shared by Tasks 2, 3, 4, and 7. The availability-controller files are shared by Tasks 4 and 6, and `sessionLinksController.test.ts` is shared by Tasks 4 and 5. All these overlaps therefore have an ordered single writer.
- `CORE_GRAPH_FIXTURES` contains only generic tree artifacts. `ONE-MILESTONE`, `TWO-MILESTONES`, `CONNECTORS`, `CITATION`, `ORPHAN-DEPENDENCY`, and `ORPHAN-NOTE` are PM grammar fixtures owned by Task 3.
- Tasks 2 and 3 add `classifyCompleteArtifact(text: string): boolean` while retaining the existing `graphSignals(text: string): number` compatibility wrapper and `{ text, signals }` cache-entry shape. Task 4 alone removes that wrapper and migrates every cache declaration and test value to `{ readonly text: string; readonly ready: boolean }` across `graphResolver.ts`, `linkedGraph.test.ts`, `sessionGraphAvailabilityController.ts`, `sessionGraphAvailabilityController.test.ts`, and `sessionLinksController.test.ts`. Tasks 1 through 3 run focused tests and `npm run typecheck` with the compatibility shape intact. Task 4 runs `npm run typecheck` after the complete five-file migration.

## Task 1: Materialize the complete graph fixture corpus

**Implementer tier:** Standard

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 1 implementer exclusively owns `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts` and `pi-webui-plugins/session-graph/graphFixtures.test.ts` in the repository, plus `/tmp/pi-webui-progress-graph-content-detection.base` and `/tmp/pi-webui-progress-graph-content-detection.plan-sha256` for verification stamps. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessors: none.

**Files:**

- Create: `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts`
- Create: `pi-webui-plugins/session-graph/graphFixtures.test.ts`
- Write verification stamps outside the repository at `/tmp/pi-webui-progress-graph-content-detection.base` and `/tmp/pi-webui-progress-graph-content-detection.plan-sha256`.

**Interfaces:**

- Consumes: nothing. This task creates the test-only artifact corpus before production behavior changes.
- Produces: `GraphFixture = { readonly id: string; readonly expected: "ready" | "empty"; readonly text: string }` and `ALL_GRAPH_FIXTURES: readonly GraphFixture[]` from `graphFixtures.testSupport.ts`.
- Produces: named fixture collections `CORE_GRAPH_FIXTURES`, `PM_MINIMAL_FIXTURES`, `PM_RENDERER_FIXTURES`, `PM_GROUP_ROW_FIXTURES`, `PM_SDD_FIXTURES`, `WORKFLOW_ONLY_FIXTURES`, `N_OVER_N_FIXTURES`, `ZERO_OVER_ZERO_FIXTURES`, `UNKNOWN_STATUS_FIXTURES`, `UNKNOWN_STATUS_NEGATIVE_FIXTURES`, `DETACHED_DEPENDENCY_FIXTURES`, `ADDITIONAL_VARIANT_FIXTURES`, `LONG_READ_FIXTURES`, `ALL_GRAPH_FIXTURES`, and `PINNED_FIXTURE_HASHES`. Every fixture has complete literal text, a literal expected status, and one pinned SHA-256.
- Produces: `BUILD_U`, `BUILD_A`, `SOURCE_STRING`, `PIPES`, `PM_U`, `PM_A`, `PM_SDD_U`, and `PM_SDD_A` as named complete text constants for later task-local test helpers.

### Materialize the core vectors

- [ ] **Step 1: Record the implementation base and create the fixture module**

Run the following commands before editing. The base stamp pins the implementation comparison commit. The plan stamp pins the complete source-plan bytes for later scope and handoff checks. Every scope check includes the source plan explicitly and examines all untracked paths. No pre-existing path is subtracted from the candidate set.

```bash
set -euo pipefail
git rev-parse HEAD > /tmp/pi-webui-progress-graph-content-detection.base
sha256sum docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md > /tmp/pi-webui-progress-graph-content-detection.plan-sha256
test -s /tmp/pi-webui-progress-graph-content-detection.base
test -s /tmp/pi-webui-progress-graph-content-detection.plan-sha256
```

Create `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts` with the following exact core vector inventory. Keep the expected value as fixture data and never compute it from classifier code.

```ts
export type GraphFixtureStatus = "ready" | "empty";

export interface GraphFixture {
  readonly id: string;
  readonly expected: GraphFixtureStatus;
  readonly text: string;
}

const fixture = (id: string, expected: GraphFixtureStatus, text: string): GraphFixture => ({ id, expected, text });

export const CORE_GRAPH_FIXTURES = [
  fixture("BARE", "empty", "progress"),
  fixture("HEADING", "ready", "progress\n├─ contracts done\n└─ tests pending\n"),
  fixture("BUILD-U", "ready", "Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"),
  fixture("LOWERCASE-SUMMARY", "ready", "├─ contracts done\n└─ tests pending\nprogress done: 3/4\n"),
  fixture("LEGACY-FRACTION", "ready", "├─ contracts done\n└─ tests pending\nPROGRESS 2/3\n"),
  fixture("BOM-BUILD-U", "ready", "\uFEFFBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"),
  fixture("DOUBLE-BOM-BUILD-U", "empty", "\uFEFF\uFEFFBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"),
  fixture("BOM-PAYLOAD-BUILD-U", "ready", "\uFEFFBuild progress\n├─ contracts \uFEFFdone\n└─ tests pending\nPROGRESS done: 3/4\n"),
  fixture("BUILD-A", "ready", "Build progress\n+- contracts done\n+- tests pending\nPROGRESS done: 3/4\n"),
  fixture("SUMMARY", "ready", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n"),
  fixture("METER", "ready", "├─ contracts\n└─ tests\n[#####-----] 50%\n"),
  fixture("NO-EVIDENCE", "empty", "├─ contracts done\n└─ tests pending\n"),
  fixture("ONE-ROW", "empty", "Progress graph\n└─ contracts done\nPROGRESS done: 1/1\n"),
  fixture("PATH", "empty", "/tmp/progress-12.txt"),
  fixture("URL", "empty", "https://example.test/progress.done"),
  fixture("PROSE", "empty", "A report named progress-12.txt containing ordinary prose."),
  fixture("PIPES", "empty", "# progress\nvalue: int | None = None\nprint(value)\n"),
  fixture("SOURCE-STRING", "empty", "import sys\ngraph = \"\"\"\nBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n\"\"\"\nprint(graph)\n"),
  fixture("SOURCE-PREFIX", "empty", "from pathlib import Path\n\nBuild progress\n├─ contracts done\n└─ tests pending\n"),
  fixture("SOURCE-SUFFIX", "empty", "Build progress\n+- contracts done\n+- tests pending\nprint(\"progress\")\n"),
  fixture("SOURCE-COMMENTS", "empty", "# Build progress\n# ├─ contracts done\n# └─ tests pending\n"),
  fixture("DOCUMENT", "empty", "Example output\n```text\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n"),
  fixture("FENCED", "ready", "```text\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n"),
  fixture("SOURCE-FENCE", "empty", "```python\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n"),
  fixture("DISTANT", "empty", "progress\n\n├─ contracts done\n└─ tests pending\n"),
] as const;

export const BUILD_U = "Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n";
export const BUILD_A = "Build progress\n+- contracts done\n+- tests pending\nPROGRESS done: 3/4\n";
export const SOURCE_STRING = "import sys\ngraph = \"\"\"\nBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n\"\"\"\nprint(graph)\n";
export const PIPES = "# progress\nvalue: int | None = None\nprint(value)\n";
```

### Materialize PM-U, PM-A, PM-SDD-U, and PM-SDD-A

- [ ] **Step 2: Add the literal current-renderer snapshots**

Add the following complete strings to the fixture module. Preserve the final LF in every template literal. `PM-U` must hash to `10e3cbbe07b3a43df2be15e6786705a3a4b0686811701b93e17261db1ca98ca2`, and `PM-A` must hash to `d9e30a3bb133d1599a23ebd64f421cc0b5d1fed6c5ffc647cb555ad01f161143` when encoded as UTF-8.

```ts
export const PM_U = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
`;

export const PM_A = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
`;

export const PM_RENDERER_FIXTURES = [
  fixture("PM-U", "ready", PM_U),
  fixture("PM-A", "ready", PM_A),
] as const;
```

Add these eight complete group-row artifacts to the same fixture module. Keep every byte literal, including the final LF. The first four are accepted controls for the selected meter family and the percentage `n/a`. The last four reject a meter from the other character set or `n/a` in the fraction position. Each pair differs only in the group-row field being tested. Step 8 pins every ID and its complete UTF-8 hash.

```ts
export const PM_GROUP_ROW_FIXTURES = [
  fixture("PM-U-GROUP-METER", "ready", `PM WORKFLOW   graph #8  ·  group grammar
 ✓ Design done
  │
 ● Lanes
  │ topology: manifest
  └─ ● lane review  1/3 [█▓░] 33% running
  │    ✓ TASK-1
  │    ○ TASK-2
  │    ○ TASK-3
  │
PROGRESS  lanes 1/3 tasks (33%)  ·  0 of 1 lane(s) complete
`),
  fixture("PM-A-GROUP-METER", "ready", `PM WORKFLOW   graph #8  |  group grammar
 [x] Design done
    |
 [>] Lanes
    | topology: manifest
    +- [>] lane review  1/3 [#+-] 33% running
    |    [x] TASK-1
    |    [ ] TASK-2
    |    [ ] TASK-3
    |
PROGRESS  lanes 1/3 tasks (33%)  |  0 of 1 lane(s) complete
`),
  fixture("PM-U-GROUP-PERCENTAGE-NA", "ready", `PM WORKFLOW   graph #8  ·  group grammar
 ✓ Design done
  │
 ● Lanes
  │ topology: manifest
  └─ ● lane review  1/3 [█▓░] n/a running
  │    ✓ TASK-1
  │    ○ TASK-2
  │    ○ TASK-3
  │
PROGRESS  lanes 1/3 tasks (33%)  ·  0 of 1 lane(s) complete
`),
  fixture("PM-A-GROUP-PERCENTAGE-NA", "ready", `PM WORKFLOW   graph #8  |  group grammar
 [x] Design done
    |
 [>] Lanes
    | topology: manifest
    +- [>] lane review  1/3 [#+-] n/a running
    |    [x] TASK-1
    |    [ ] TASK-2
    |    [ ] TASK-3
    |
PROGRESS  lanes 1/3 tasks (33%)  |  0 of 1 lane(s) complete
`),
  fixture("PM-U-GROUP-ASCII-METER", "empty", `PM WORKFLOW   graph #8  ·  group grammar
 ✓ Design done
  │
 ● Lanes
  │ topology: manifest
  └─ ● lane review  1/3 [#+-] 33% running
  │    ✓ TASK-1
  │    ○ TASK-2
  │    ○ TASK-3
  │
PROGRESS  lanes 1/3 tasks (33%)  ·  0 of 1 lane(s) complete
`),
  fixture("PM-A-GROUP-UNICODE-METER", "empty", `PM WORKFLOW   graph #8  |  group grammar
 [x] Design done
    |
 [>] Lanes
    | topology: manifest
    +- [>] lane review  1/3 [█▓░] 33% running
    |    [x] TASK-1
    |    [ ] TASK-2
    |    [ ] TASK-3
    |
PROGRESS  lanes 1/3 tasks (33%)  |  0 of 1 lane(s) complete
`),
  fixture("PM-U-GROUP-NA-FRACTION", "empty", `PM WORKFLOW   graph #8  ·  group grammar
 ✓ Design done
  │
 ● Lanes
  │ topology: manifest
  └─ ● lane review  n/a [█▓░] 33% running
  │    ✓ TASK-1
  │    ○ TASK-2
  │    ○ TASK-3
  │
PROGRESS  lanes 1/3 tasks (33%)  ·  0 of 1 lane(s) complete
`),
  fixture("PM-A-GROUP-NA-FRACTION", "empty", `PM WORKFLOW   graph #8  |  group grammar
 [x] Design done
    |
 [>] Lanes
    | topology: manifest
    +- [>] lane review  n/a [#+-] 33% running
    |    [x] TASK-1
    |    [ ] TASK-2
    |    [ ] TASK-3
    |
PROGRESS  lanes 1/3 tasks (33%)  |  0 of 1 lane(s) complete
`),
] as const;
```

- [ ] **Step 3: Add the literal PM-SDD compatibility snapshots**

Add the following two complete strings. Do not read an installed skill or host path at test time. Assert `PM-SDD-U` is 3,162 UTF-8 bytes with SHA-256 `c00b587e631c9b8ee0e98bc7813d1344ac4b29d18c3da54eb6cdbb37a4d3e613`, and assert `PM-SDD-A` is 2,436 UTF-8 bytes with SHA-256 `5bbb5bdd19bbb558315011a39d8f036a8a5c00f8644cd7f840a2070e9d4fdc63`.

```ts
export const PM_SDD_U = `PM WORKFLOW   graph #1  ·  pm-run-20260912-012815-01038a52  ·  epoch 1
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
`;

export const PM_SDD_A = `PM WORKFLOW   graph #1  |  pm-run-20260912-012815-01038a52  |  epoch 1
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
`;

export const PM_SDD_FIXTURES = [
  fixture("PM-SDD-U", "ready", PM_SDD_U),
  fixture("PM-SDD-A", "ready", PM_SDD_A),
] as const;
```

### Materialize workflow-only, n/n, continuation, detached, and long-read fixtures

- [ ] **Step 4: Add the four workflow-only suffix fixtures and both n/n fixtures**

Add these four complete workflow artifacts exactly, with the suffix only on the `Lanes` milestone. The four expected statuses are `ready`.

```ts
export const PM_MINIMAL_FIXTURES = [
  fixture("ONE-MILESTONE", "empty", "PM WORKFLOW\n ✓ Design done\n  │\nPROGRESS  no work items yet\n"),
  fixture("TWO-MILESTONES", "ready", "PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\n"),
  fixture("CONNECTORS", "empty", "PM WORKFLOW\n  │\n  │\nPROGRESS  no work items yet\n"),
  fixture("CITATION", "empty", "PM WORKFLOW   graph #8 unchanged\nfingerprint abcdef12  ·  gen 1  ·  0 lanes  ·  0 tasks\nbookmark: find \"graph #8\" (Ctrl+F)\n"),
  fixture("ORPHAN-DEPENDENCY", "empty", "PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\n    T-018\n"),
  fixture("ORPHAN-NOTE", "empty", "PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\nPROGRESS  no work items yet\n    records\n"),
] as const;

// These are complete signed-off workflow artifacts. Keep every byte literal, including the final LF.
// Do not derive any signed-off workflow, n/n, or unknown-status fixture with replace(), suffix concatenation, or template interpolation.
export const WF_U_TOPOLOGY_UNAVAILABLE = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
`;

export const WF_A_TOPOLOGY_UNAVAILABLE = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
`;

export const WF_U_NO_LANES_DERIVED = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
`;

export const WF_A_NO_LANES_DERIVED = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
`;

export const WF_U_N_TASKS = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
PROGRESS  lanes n/n (n/a)  ·  0 lane(s)
`;

export const WF_A_N_TASKS = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
PROGRESS  lanes n/n (n/a)  |  0 lane(s)
`;

export const WORKFLOW_ONLY_FIXTURES = [
  fixture("WF-U-TOPOLOGY-UNAVAILABLE", "ready", WF_U_TOPOLOGY_UNAVAILABLE),
  fixture("WF-A-TOPOLOGY-UNAVAILABLE", "ready", WF_A_TOPOLOGY_UNAVAILABLE),
  fixture("WF-U-NO-LANES-DERIVED", "ready", WF_U_NO_LANES_DERIVED),
  fixture("WF-A-NO-LANES-DERIVED", "ready", WF_A_NO_LANES_DERIVED),
] as const;

export const N_OVER_N_FIXTURES = [
  fixture("WF-U-N-TASKS", "ready", WF_U_N_TASKS),
  fixture("WF-A-N-TASKS", "ready", WF_A_N_TASKS),
] as const;

export const WF_U_ZERO_OVER_ZERO = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
PROGRESS  lanes 0/0 (n/a)  ·  0 lane(s)
`;

export const WF_A_ZERO_OVER_ZERO = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
PROGRESS  lanes 0/0 (n/a)  |  0 lane(s)
`;

export const ZERO_OVER_ZERO_FIXTURES = [
  fixture("WF-U-ZERO-OVER-ZERO", "empty", WF_U_ZERO_OVER_ZERO),
  fixture("WF-A-ZERO-OVER-ZERO", "empty", WF_A_ZERO_OVER_ZERO),
] as const;
```

- [ ] **Step 5: Add literal summary-continuation positives and negatives**

Each export below is the entire artifact as a source literal. Do not derive any variant by modifying another string. The hash manifest in Step 8 pins every fixture ID. The valid continuation has exactly ten leading spaces. Negative fixtures cover three-space and four-space continuation indentation and an unrelated line before an otherwise valid ten-space continuation.

```ts
export const PM_U_UNKNOWN = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
          ? unrecognized status token(s): stale
! task total 2 differs from lane membership 3
`;
export const PM_A_UNKNOWN = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
          ? unrecognized status token(s): stale
! task total 2 differs from lane membership 3
`;
export const WF_U_UNKNOWN = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
          ? unrecognized status token(s): stale
`;
export const WF_A_UNKNOWN = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
          ? unrecognized status token(s): stale
`;
export const WF_U_N_TASKS_UNKNOWN = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
PROGRESS  lanes n/n (n/a)  ·  0 lane(s)
          ? unrecognized status token(s): stale
`;
export const WF_A_N_TASKS_UNKNOWN = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
PROGRESS  lanes n/n (n/a)  |  0 lane(s)
          ? unrecognized status token(s): stale
`;

export const UNKNOWN_STATUS_FIXTURES = [
  fixture("PM-U-UNKNOWN", "ready", PM_U_UNKNOWN),
  fixture("PM-A-UNKNOWN", "ready", PM_A_UNKNOWN),
  fixture("WF-U-UNKNOWN", "ready", WF_U_UNKNOWN),
  fixture("WF-A-UNKNOWN", "ready", WF_A_UNKNOWN),
  fixture("WF-U-N-TASKS-UNKNOWN", "ready", WF_U_N_TASKS_UNKNOWN),
  fixture("WF-A-N-TASKS-UNKNOWN", "ready", WF_A_N_TASKS_UNKNOWN),
] as const;

export const WF_U_UNKNOWN_THREE_SPACES = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
   ? unrecognized status token(s): stale
`;
export const WF_A_UNKNOWN_FOUR_SPACES = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
    ? unrecognized status token(s): stale
`;
export const WF_U_N_TASKS_UNKNOWN_THREE_SPACES = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
PROGRESS  lanes n/n (n/a)  ·  0 lane(s)
   ? unrecognized status token(s): stale
`;
export const WF_A_N_TASKS_UNKNOWN_FOUR_SPACES = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
PROGRESS  lanes n/n (n/a)  |  0 lane(s)
    ? unrecognized status token(s): stale
`;
export const WF_U_UNKNOWN_AFTER_UNRELATED_LINE = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
unrelated
          ? unrecognized status token(s): stale
`;
export const WF_U_SUFFIX_ON_DESIGN = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
──────────────────────────────────────────────────────────────────────────────
 ● Design ····························································· topology unavailable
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
`;
export const WF_A_SUFFIX_ON_DESIGN = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
------------------------------------------------------------------------------
 [>] Design .......................................................... topology unavailable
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
`;
export const WF_U_UNRECOGNIZED_LANES_SUFFIX = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
──────────────────────────────────────────────────────────────────────────────
 ● Design ····························································· running
  │
 ○ Spec ······························································ pending
  │
 ○ Plan + manifest ··················································· pending
  │
 ○ Lanes ······················································· unexpected suffix
  │
 ○ Audit ····························································· pending
  │
 ○ Delivery ·························································· pending
  │
──────────────────────────────────────────────────────────────────────────────
PROGRESS  no work items yet
`;
export const WF_A_UNRECOGNIZED_LANES_SUFFIX = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
------------------------------------------------------------------------------
 [>] Design .......................................................... running
    |
 [ ] Spec ............................................................ pending
    |
 [ ] Plan + manifest ................................................. pending
    |
 [ ] Lanes ................................................. unexpected suffix
    |
 [ ] Audit ........................................................... pending
    |
 [ ] Delivery ........................................................ pending
    |
------------------------------------------------------------------------------
PROGRESS  no work items yet
`;

export const UNKNOWN_STATUS_NEGATIVE_FIXTURES = [
  fixture("WF-U-UNKNOWN-THREE-SPACES", "empty", WF_U_UNKNOWN_THREE_SPACES),
  fixture("WF-A-UNKNOWN-FOUR-SPACES", "empty", WF_A_UNKNOWN_FOUR_SPACES),
  fixture("WF-U-N-TASKS-UNKNOWN-THREE-SPACES", "empty", WF_U_N_TASKS_UNKNOWN_THREE_SPACES),
  fixture("WF-A-N-TASKS-UNKNOWN-FOUR-SPACES", "empty", WF_A_N_TASKS_UNKNOWN_FOUR_SPACES),
  fixture("WF-U-UNKNOWN-AFTER-UNRELATED-LINE", "empty", WF_U_UNKNOWN_AFTER_UNRELATED_LINE),
  fixture("WF-U-SUFFIX-ON-DESIGN", "empty", WF_U_SUFFIX_ON_DESIGN),
  fixture("WF-A-SUFFIX-ON-DESIGN", "empty", WF_A_SUFFIX_ON_DESIGN),
  fixture("WF-U-UNRECOGNIZED-LANES-SUFFIX", "empty", WF_U_UNRECOGNIZED_LANES_SUFFIX),
  fixture("WF-A-UNRECOGNIZED-LANES-SUFFIX", "empty", WF_A_UNRECOGNIZED_LANES_SUFFIX),
] as const;
```

- [ ] **Step 6: Add literal detached-dependency artifacts**

Copy each complete artifact literally. The positive detached clauses have exactly four leading U+0020 spaces and an immediately owned comma continuation. The negative fixtures pin three-space and five-space clause indentation and wrong continuation indentation.

```ts
export const PM_U_DETACHED_DEPENDENCY = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
  │    ○ T-019
    needs T-018, T-018, T-018,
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
`;
export const PM_A_DETACHED_DEPENDENCY = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
    |    [ ] T-019
    needs T-018, T-018, T-018,
    T-018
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
`;
export const PM_U_DETACHED_THREE_SPACES = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
  │    ○ T-019
   needs T-018, T-018, T-018,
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
`;
export const PM_A_DETACHED_FIVE_SPACES = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
    |    [ ] T-019
     needs T-018, T-018, T-018,
    T-018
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
`;
export const PM_U_DETACHED_CONTINUATION_THREE_SPACES = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
  │    ○ T-019
    needs T-018, T-018, T-018,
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
`;
export const PM_A_DETACHED_CONTINUATION_FIVE_SPACES = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
    |    [ ] T-019
    needs T-018, T-018, T-018,
     T-018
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
`;

export const DETACHED_DEPENDENCY_FIXTURES = [
  fixture("PM-U-DETACHED-DEPENDENCY", "ready", PM_U_DETACHED_DEPENDENCY),
  fixture("PM-A-DETACHED-DEPENDENCY", "ready", PM_A_DETACHED_DEPENDENCY),
  fixture("PM-U-DETACHED-THREE-SPACES", "empty", PM_U_DETACHED_THREE_SPACES),
  fixture("PM-A-DETACHED-FIVE-SPACES", "empty", PM_A_DETACHED_FIVE_SPACES),
  fixture("PM-U-DETACHED-CONTINUATION-THREE-SPACES", "empty", PM_U_DETACHED_CONTINUATION_THREE_SPACES),
  fixture("PM-A-DETACHED-CONTINUATION-FIVE-SPACES", "empty", PM_A_DETACHED_CONTINUATION_FIVE_SPACES),
] as const;
```

- [ ] **Step 7: Add literal line-ending, source-context, and long-read variants**

The CRLF values use explicit `\r\n` escapes inside one complete string literal. All other variants below are complete literals. Each long artifact contains the full renderer snapshot and all 80 literal 128-character note payloads. Do not use `replace`, `insertBefore`, interpolation, `repeat`, or suffix concatenation to produce a fixture.

```ts
export const PM_U_CRLF = "PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE\r\n──────────────────────────────────────────────────────────────────────────────\r\n ✓ Design ······························································· done\r\n  │\r\n ✓ Spec ································································· done\r\n  │\r\n ✓ Plan + manifest ······················································ done\r\n  │\r\n ● Lanes\r\n  │ topology: manifest\r\n  ├─ ◐ lane review           1/1 [██████████] 100% waiting\r\n  │    ✓ T-018\r\n  ├─ ● lane session          1/2 [█████░░░░░]  50% running\r\n  │    ✓ T-018\r\n  │    ○ T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018, T-018,\r\n         T-018\r\n  └─ ● merge gate            0/2 [░░░░░░░░░░]   0% running\r\n  │\r\n ○ Audit ····························································· pending\r\n  │\r\n ○ Delivery ·························································· pending\r\n  │\r\n──────────────────────────────────────────────────────────────────────────────\r\nPROGRESS  lanes 1/2 tasks (50%)  ·  0 of 2 lane(s) complete\r\n          1 active  ·  1 waiting  ·  0 pending  ·  0 failed  ·  0 unknown\r\n! task total 2 differs from lane membership 3\r\n";
export const PM_A_CRLF = "PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE\r\n------------------------------------------------------------------------------\r\n [x] Design ............................................................. done\r\n    |\r\n [x] Spec ............................................................... done\r\n    |\r\n [x] Plan + manifest .................................................... done\r\n    |\r\n [>] Lanes\r\n    | topology: manifest\r\n    +- [~] lane review           1/1 [##########] 100% waiting\r\n    |    [x] T-018\r\n    +- [>] lane session          1/2 [#####-----]  50% running\r\n    |    [x] T-018\r\n    |    [ ] T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018,\r\n             T-018, T-018\r\n    +- [>] merge gate            0/2 [----------]   0% running\r\n    |\r\n [ ] Audit ........................................................... pending\r\n    |\r\n [ ] Delivery ........................................................ pending\r\n    |\r\n------------------------------------------------------------------------------\r\nPROGRESS  lanes 1/2 tasks (50%)  |  0 of 2 lane(s) complete\r\n          1 active  |  1 waiting  |  0 pending  |  0 failed  |  0 unknown\r\n! task total 2 differs from lane membership 3\r\n";
export const PM_U_UNINDENTED_DEPENDENCY = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
`;
export const PM_U_WRAPPED_FINAL_NOTE = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
! task total differs
    from lane membership
`;
export const PM_U_WITH_SOURCE_SUFFIX = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
print("progress")
`;
export const PM_A_WITH_SOURCE_SUFFIX = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
print("progress")
`;
export const WF_U_WITH_SOURCE_SUFFIX = `PM WORKFLOW   graph #1  ·  pm-run-demo  ·  epoch 1  ·  phase DESIGNING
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
print("progress")
`;
export const WF_A_WITH_SOURCE_SUFFIX = `PM WORKFLOW   graph #1  |  pm-run-demo  |  epoch 1  |  phase DESIGNING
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
print("progress")
`;
export const HEADING_WITH_ONE_RAIL = `progress
├─ contracts done
│
`;

export const ADDITIONAL_VARIANT_FIXTURES = [
  fixture("PM-U-CRLF", "ready", PM_U_CRLF),
  fixture("PM-A-CRLF", "ready", PM_A_CRLF),
  fixture("PM-U-UNINDENTED-DEPENDENCY", "empty", PM_U_UNINDENTED_DEPENDENCY),
  fixture("PM-U-WRAPPED-FINAL-NOTE", "ready", PM_U_WRAPPED_FINAL_NOTE),
  fixture("PM-U-WITH-SOURCE-SUFFIX", "empty", PM_U_WITH_SOURCE_SUFFIX),
  fixture("PM-A-WITH-SOURCE-SUFFIX", "empty", PM_A_WITH_SOURCE_SUFFIX),
  fixture("WF-U-WITH-SOURCE-SUFFIX", "empty", WF_U_WITH_SOURCE_SUFFIX),
  fixture("WF-A-WITH-SOURCE-SUFFIX", "empty", WF_A_WITH_SOURCE_SUFFIX),
  fixture("HEADING-WITH-ONE-RAIL", "empty", HEADING_WITH_ONE_RAIL),
] as const;

export const LONG_PM_U = `PM WORKFLOW   graph #8  ·  pm-run-demo  ·  epoch 1  ·  phase SCHEDULING_ACTIVE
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
! long diagnostic note 01 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 02 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 03 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 04 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 05 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 06 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 07 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 08 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 09 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 10 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 11 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 12 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 13 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 14 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 15 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 16 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 17 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 18 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 19 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 20 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 21 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 22 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 23 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 24 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 25 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 26 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 27 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 28 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 29 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 30 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 31 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 32 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 33 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 34 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 35 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 36 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 37 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 38 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 39 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 40 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 41 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 42 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 43 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 44 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 45 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 46 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 47 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 48 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 49 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 50 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 51 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 52 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 53 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 54 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 55 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 56 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 57 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 58 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 59 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 60 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 61 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 62 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 63 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 64 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 65 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 66 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 67 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 68 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 69 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 70 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 71 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 72 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 73 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 74 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 75 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 76 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 77 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 78 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 79 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 80 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
`;
export const LONG_PM_A = `PM WORKFLOW   graph #8  |  pm-run-demo  |  epoch 1  |  phase SCHEDULING_ACTIVE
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
! long diagnostic note 01 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 02 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 03 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 04 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 05 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 06 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 07 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 08 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 09 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 10 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 11 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 12 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 13 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 14 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 15 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 16 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 17 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 18 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 19 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 20 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 21 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 22 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 23 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 24 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 25 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 26 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 27 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 28 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 29 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 30 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 31 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 32 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 33 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 34 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 35 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 36 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 37 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 38 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 39 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 40 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 41 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 42 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 43 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 44 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 45 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 46 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 47 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 48 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 49 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 50 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 51 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 52 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 53 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 54 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 55 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 56 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 57 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 58 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 59 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 60 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 61 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 62 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 63 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 64 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 65 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 66 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 67 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 68 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 69 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 70 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 71 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 72 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 73 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 74 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 75 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 76 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 77 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 78 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 79 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
! long diagnostic note 80 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
`;

export const LONG_READ_FIXTURES = [
  fixture("LONG-PM-U", "ready", LONG_PM_U),
  fixture("LONG-PM-A", "ready", LONG_PM_A),
] as const;
```

- [ ] **Step 8: Assemble and hash every fixture**

Export the exact collection order below. `PINNED_FIXTURE_HASHES` contains one SHA-256 per complete fixture, including every unknown-status variant. Hash UTF-8 bytes, including each literal's final LF and preserving CRLF bytes. The hash object must have exactly the fixture IDs in `ALL_GRAPH_FIXTURES`.

```ts
export const ALL_GRAPH_FIXTURES = [
  ...CORE_GRAPH_FIXTURES,
  ...PM_MINIMAL_FIXTURES,
  ...PM_RENDERER_FIXTURES,
  ...PM_GROUP_ROW_FIXTURES,
  ...PM_SDD_FIXTURES,
  ...WORKFLOW_ONLY_FIXTURES,
  ...N_OVER_N_FIXTURES,
  ...ZERO_OVER_ZERO_FIXTURES,
  ...UNKNOWN_STATUS_FIXTURES,
  ...UNKNOWN_STATUS_NEGATIVE_FIXTURES,
  ...DETACHED_DEPENDENCY_FIXTURES,
  ...ADDITIONAL_VARIANT_FIXTURES,
  ...LONG_READ_FIXTURES,
] as const;

export const PINNED_FIXTURE_HASHES: Readonly<Record<string, string>> = {
  "BARE": "b5f90a96e680140d51e2ba945461716e44cc385940aee21f66020e66193647b7",
  "HEADING": "86818e62525184589554d189c61aafd7834d8de11d028c85d67d6a5f0a66cc11",
  "BUILD-U": "98e401e9d400853bc4fe8d71523e9f0c9bed3acbaf5a3cd4c520784f6828b84b",
  "LOWERCASE-SUMMARY": "d1b62af6dfd3befe2c6a9f8d72705abc1e29a8d9675f8df91c00b0d667928aea",
  "LEGACY-FRACTION": "5b8f1fa36dc76cb5b5ecc6228cf8751e2524f3ddebc7fd80e8c472b9d171fc2f",
  "BOM-BUILD-U": "b0efc38b5f91734d3da42561062477a7e61fef9633b3bf205d5ab5b73149b5b8",
  "DOUBLE-BOM-BUILD-U": "89c1ce10fca7596d65ee6062b348e3498cb6a75fd0b04780922b1a72c03e2fb2",
  "BOM-PAYLOAD-BUILD-U": "1c035441daaf26684f1fb9891eb986abb34df5fcc0f5c8022ce30734fbadfa9e",
  "BUILD-A": "261abf6f6cd732f33b2d1b74974b4bbe9c812200b404b818407e5bcaa86eada6",
  "SUMMARY": "dcf51c7b8e639e3eab189de6dea9a921a4c1f9ad5083e24fbf5d8a0fce8a60d4",
  "METER": "733c4278f2e31bf929716d59791253df5b4c503487b4e5abcc5ba0262f8c3fb0",
  "NO-EVIDENCE": "58e3a313da91990eaed0fbe2bbf0827ee6a7e7a8b384bbbfd52fe9a7c60226a4",
  "ONE-ROW": "93be6a6b16333d2cd6c80faf6b1a0d9208586b709b4891ab97540e06debb3be6",
  "PATH": "aab894e1cb966989a6afa5cb4f9d64487a13b04eae4668282e7fc5b73ec4a2d6",
  "URL": "65e95f9078f1aea5268b4a0fb674c5bc20edd58ec38402f9fd582c32b49d414d",
  "PROSE": "e251dc506d2088f038c073d4d671f90eb34fa5b279bf0ff935d7cd9bf54c24af",
  "PIPES": "3e35fadd93a53b61c67b10be070b3781d1e4e8458ee572d1db6f30a36abd645a",
  "SOURCE-STRING": "9c6b71f982a73aa0d5ad72123844245adc8c3d56b9ec442f2c1a00d430848698",
  "SOURCE-PREFIX": "0176ec04b8e9cffe7435b8c93e57b210570555e20232ce1678f2b2343dfb8f20",
  "SOURCE-SUFFIX": "ce473be2ef6812139357fb04450def889163e1a200f0ddc87f9b503ab502167a",
  "SOURCE-COMMENTS": "e794b8f57a457d60b70f905d118632efa11d0fb3e9df2be79cb959a56954aa2f",
  "DOCUMENT": "6165a647f83ee41c0b4e3d503431e109d5dd9679d83e33688a7c7e4d4bae91f1",
  "FENCED": "fccc011c3a043cb7ea82fcc2a3b94dd95ddc22c4cf20d6866b91827b6b1276ea",
  "SOURCE-FENCE": "4a64203ea755df7412d9d6bc1b88eb3dad618a11a9583e8a67aba700d8995e2b",
  "DISTANT": "2f2774ac127a59f3c30b049ed1a76fe6fbeb42595b5f3929fdca1c8d7dc30730",
  "ONE-MILESTONE": "90b224603a00e35b7ddf4a6f74f97a57d4c93b973fc7ee940a9515ed4e69819e",
  "TWO-MILESTONES": "9a3d0eeb12e2445760ad0831c65d80764c1a1694ffe4ae48dfa599af1a7edcca",
  "CONNECTORS": "f8073eb34297c0502eadc4209e18fe0216f0597d5f38bd0ba4360258e9f23de8",
  "CITATION": "3d706749e75a28f1da2e4c18d8ad2e00ad2c5fb5476d4210463537b5be89947f",
  "ORPHAN-DEPENDENCY": "207587e14c79bf2979917760fc6282983fb2935672d35392c3280be1d3bf5348",
  "ORPHAN-NOTE": "4b92dfdceaa7eff9d88840c3bcb2b9b7ec975f264eb93f88d076b7d09b63a067",
  "PM-U": "10e3cbbe07b3a43df2be15e6786705a3a4b0686811701b93e17261db1ca98ca2",
  "PM-A": "d9e30a3bb133d1599a23ebd64f421cc0b5d1fed6c5ffc647cb555ad01f161143",
  "PM-U-GROUP-METER": "9b8cb438eaba87f830920fdb37168e42f05bd37775346c0abda7f6c0888e9c21",
  "PM-A-GROUP-METER": "ae5b5b5816ceef52ff46d340d1e18f605629ab4a0ac472491c39a1c9b4a5ab3f",
  "PM-U-GROUP-PERCENTAGE-NA": "760ad8fdb19ddbd5ccee1d2c5fe931194af2ee7d31303a51ecad9b05a695f484",
  "PM-A-GROUP-PERCENTAGE-NA": "8c692ae53ec22fe5df18a103d5fafb25495505406ed9fec79f03ab9f826b33e7",
  "PM-U-GROUP-ASCII-METER": "3d86cb891904ba865237cfefbc4eb697d6b40aa0000c07a7dfc55cd1f0f6406d",
  "PM-A-GROUP-UNICODE-METER": "d863fe02d72ac2db8c2650cac0fc15aa5944258d444a29b285f82dedc112d167",
  "PM-U-GROUP-NA-FRACTION": "b9e4bb10be9d8720a9d1104311512dd4c7b24cd1b828c6f21b878b8b6bfdf150",
  "PM-A-GROUP-NA-FRACTION": "e3a7be53de7c0c055a7988dda461aa7add7d979f8bd0979681491f5d72e17218",
  "PM-SDD-U": "c00b587e631c9b8ee0e98bc7813d1344ac4b29d18c3da54eb6cdbb37a4d3e613",
  "PM-SDD-A": "5bbb5bdd19bbb558315011a39d8f036a8a5c00f8644cd7f840a2070e9d4fdc63",
  "WF-U-TOPOLOGY-UNAVAILABLE": "f3cc50f1fc0aa751cf4c77234537f2dd95b977d1cbb5f6fdbf629663cb959aaa",
  "WF-A-TOPOLOGY-UNAVAILABLE": "ec8b29e849b1f97cddfa185227418524ba051fa1afdaa90d812cb869ddad7cf8",
  "WF-U-NO-LANES-DERIVED": "7fbb6f2de255e7060c58cf7b37bcfee6514104be4b0ed10571cd3286f94d3e0f",
  "WF-A-NO-LANES-DERIVED": "7ed30484f09a8764213ed896c33b53c6e8a858b9eb3965fa49798d2ef4806a14",
  "WF-U-N-TASKS": "01870eb44c567660d09a30c249a4294c66d736419098d2888ba32d197470cb65",
  "WF-A-N-TASKS": "167ffa4c99420df8310c9827beb9f8246f83a621a55eed67e66c0371b8642c7d",
  "WF-U-ZERO-OVER-ZERO": "6133fb5568f7f2ebf8f75ecdb403e8941e09c753b7614bb2744f6c5aba09f5e6",
  "WF-A-ZERO-OVER-ZERO": "d08ee18197f2a74e093fc319a8d2061d089b4ecb2553e3ecae13cacf4b248bc3",
  "PM-U-UNKNOWN": "916fd4b83312ceebdb3c0b1a48cf98f3909fd90c084fe0653cd1bf9692110384",
  "PM-A-UNKNOWN": "62f37096281192cc6fc9ecc360495cf5c192ae3f418cbafe64aede10f3cc9bc7",
  "WF-U-UNKNOWN": "606cbf5d650b45f54ee6991cfed54e65c59664c9a8f91b0ab92dc0827cbcde37",
  "WF-A-UNKNOWN": "3b36d77a4dd12b0679f666a567393d5c2b4676694160cfadcd9d02507059f407",
  "WF-U-N-TASKS-UNKNOWN": "19de05c22e551c7368ec52d66bffb98c4fd4bec9ae49c35613e6a6843cd54547",
  "WF-A-N-TASKS-UNKNOWN": "9e4ba591b159852d52fcd514d6d0ffe40a3a518682a0ce255146d28b849eb4e3",
  "WF-U-UNKNOWN-THREE-SPACES": "50d57e02f786da3d1d1c131bbf20f799668787c8c414c47e27b0c2da57562930",
  "WF-A-UNKNOWN-FOUR-SPACES": "b9a7268f404cdc426749558153a716c40034fd2ada397deedbed55f57c50ca5d",
  "WF-U-N-TASKS-UNKNOWN-THREE-SPACES": "45f3779336be3dfd34b24520dd0bb038ec2f5bcd3ccdeb170a94f216205c5bd4",
  "WF-A-N-TASKS-UNKNOWN-FOUR-SPACES": "4eb7058eed74040d6e8996a0af7c2b1fcfc433401cd933ec14f9cc4abfbf0809",
  "WF-U-UNKNOWN-AFTER-UNRELATED-LINE": "29b2c63ab6f18f6612a91a00118fe01f17ea8d5314434a464bcd382e7b535e34",
  "WF-U-SUFFIX-ON-DESIGN": "2e228bfb59cb4e5b8098760c8e0866c563898d3493662c1b38ebad747bb5c90f",
  "WF-A-SUFFIX-ON-DESIGN": "a0891dafd2aa28d0a8e2ae8a411c0e2e5015a5cfb7476198dd9b3182b09eeebf",
  "WF-U-UNRECOGNIZED-LANES-SUFFIX": "d0a9baff8ae9776991a5679f1e36891a1411304ec9e8fb8b068a0c27debbc2c0",
  "WF-A-UNRECOGNIZED-LANES-SUFFIX": "4c7e58c378b0bdd38e68309ff23f1c49c94b5e68f619b0081284ece0bec4f1a6",
  "PM-U-DETACHED-DEPENDENCY": "210d7e10ebdce58120040d719db79df74668cf46f7aae3ea1cac4cf47066d0f3",
  "PM-A-DETACHED-DEPENDENCY": "b8d5032d43e19daf27230886d0c06eb8b1b8df486bd74dc424ceb32ded9cf382",
  "PM-U-DETACHED-THREE-SPACES": "7dd870076973e31828a0c7409aa9b06f1ba374c0ab91a59d497d5ee17af2bb50",
  "PM-A-DETACHED-FIVE-SPACES": "5d6a509b87a4391a20a2cd34d68d6cef476b8ca211ec40f92f12d8f75f591aa8",
  "PM-U-DETACHED-CONTINUATION-THREE-SPACES": "54c4283973bb53d9c219c213a142e0b597a556377274c86c67a7b6a7c000bd9b",
  "PM-A-DETACHED-CONTINUATION-FIVE-SPACES": "f19f828444b24ba312ca047ac3901b5d1ca3e5232c013f3edd0c681e2f3b6638",
  "PM-U-CRLF": "5db8b336285b1f9396082e93c74d3cadfb06f93613c3a2cf864cefb034730fb9",
  "PM-A-CRLF": "eef1fb53d3e494eed90e595b86eeb3c573de1c1d2d42264e9680633d2e58581b",
  "PM-U-UNINDENTED-DEPENDENCY": "be993ec2f79846bcab5cedc4c76cdee1dd9b38a80aee0b857b9c5be403c2a445",
  "PM-U-WRAPPED-FINAL-NOTE": "a87a922ef96dd4bad7d4f8c26350c47cab1974475f7b8a52e5be08bed07abd0b",
  "PM-U-WITH-SOURCE-SUFFIX": "f631d6fc376764964b63b8bd954fe7af73c932c757f5ed1aab2728fc375ceb93",
  "PM-A-WITH-SOURCE-SUFFIX": "90a92abde44cbd0835ad64e4aa3c60a1d1f12fd1b1dfb3bf61221397505fbaa8",
  "WF-U-WITH-SOURCE-SUFFIX": "4da7a5362b32d7b0138c5597939e562ff0af7345dd758907dd8de26b8f3715aa",
  "WF-A-WITH-SOURCE-SUFFIX": "f298597768710c03516b238bf95d9b21460598d5e8d26a78ab64b8c672f8b1d2",
  "HEADING-WITH-ONE-RAIL": "394394efedeb53daad7c03a4bca19fef5f18a23d268242de63ec6025c64d81ba",
  "LONG-PM-U": "3094e254728d4e95bd926b4a25baa1abeed9caeb21002ea23152e66261f1dd80",
  "LONG-PM-A": "e4d1d4c79d24dcdec091efbca6b84651d6e8d3ab38241221214323e945faa6b7",
};
```

Create `graphFixtures.test.ts` with these exact assertions. Assert the 25 generic IDs in `CORE_GRAPH_FIXTURES` and six IDs in `PM_MINIMAL_FIXTURES` appear exactly once. Assert all 83 fixture IDs are unique and the sorted hash-map keys equal the sorted fixture IDs. Assert the eight `PM_GROUP_ROW_FIXTURES` IDs and literal statuses match the exact inventory below. For every fixture, hash `new TextEncoder().encode(text)` with `createHash("sha256")` and compare to `PINNED_FIXTURE_HASHES[id]`. Assert PM-U is 1,906 bytes with hash `10e3cbbe07b3a43df2be15e6786705a3a4b0686811701b93e17261db1ca98ca2`, PM-A is 1,213 bytes with hash `d9e30a3bb133d1599a23ebd64f421cc0b5d1fed6c5ffc647cb555ad01f161143`, PM-SDD-U is 3,162 bytes with hash `c00b587e631c9b8ee0e98bc7813d1344ac4b29d18c3da54eb6cdbb37a4d3e613`, and PM-SDD-A is 2,436 bytes with hash `5bbb5bdd19bbb558315011a39d8f036a8a5c00f8644cd7f840a2070e9d4fdc63`. Assert the four workflow line-length arrays equal `[70,78,79,3,78,3,78,3,85,3,78,3,78,3,78,27,0]`, `[70,78,78,5,78,5,78,5,81,5,78,5,78,5,78,27,0]`, `[70,78,79,3,78,3,78,3,83,3,78,3,78,3,78,27,0]`, and `[70,78,78,5,78,5,78,5,82,5,78,5,78,5,78,27,0]`. Assert the named zero-over-zero collection has exactly the two `WF-*-ZERO-OVER-ZERO` IDs and both expected statuses are `empty`. Assert all six valid unknown-status fixtures are `ready`, and all nine negative continuation/suffix fixtures are `empty`. Assert both detached positives are `ready`, all four wrong indentation cases and the unindented continuation are `empty`, the wrapped note is `ready`, all four source suffixes are `empty`, and the one-rail fixture is `empty`. Assert CRLF fixtures contain `\r\n`, both long fixtures exceed 8,192 UTF-8 bytes, and their exact hashes pin the complete note text. This test must not import or classify with `graphResolver.ts`.

Use this complete test body for the integrity gate in `graphFixtures.test.ts`. It imports only test data and the standard hash implementation.

```ts
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ALL_GRAPH_FIXTURES, CORE_GRAPH_FIXTURES, PM_MINIMAL_FIXTURES,
  PM_RENDERER_FIXTURES, PM_GROUP_ROW_FIXTURES, PM_SDD_FIXTURES, WORKFLOW_ONLY_FIXTURES,
  ZERO_OVER_ZERO_FIXTURES, UNKNOWN_STATUS_FIXTURES, UNKNOWN_STATUS_NEGATIVE_FIXTURES,
  DETACHED_DEPENDENCY_FIXTURES, ADDITIONAL_VARIANT_FIXTURES, LONG_READ_FIXTURES,
  PINNED_FIXTURE_HASHES, BUILD_U, BUILD_A, SOURCE_STRING, PIPES,
} from "./graphFixtures.testSupport.js";

const CORE_IDS = [
  "BARE", "HEADING", "BUILD-U", "LOWERCASE-SUMMARY", "LEGACY-FRACTION", "BOM-BUILD-U",
  "DOUBLE-BOM-BUILD-U", "BOM-PAYLOAD-BUILD-U", "BUILD-A",
  "SUMMARY", "METER", "NO-EVIDENCE", "ONE-ROW", "PATH", "URL", "PROSE", "PIPES", "SOURCE-STRING",
  "SOURCE-PREFIX", "SOURCE-SUFFIX", "SOURCE-COMMENTS", "DOCUMENT", "FENCED", "SOURCE-FENCE", "DISTANT",
];
const PM_MINIMAL_IDS = ["ONE-MILESTONE", "TWO-MILESTONES", "CONNECTORS", "CITATION", "ORPHAN-DEPENDENCY", "ORPHAN-NOTE"];
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("literal graph fixture integrity", () => {
  it("has exactly the pinned inventory with independent expected outcomes", () => {
    expect(CORE_GRAPH_FIXTURES.map(({ id }) => id)).toEqual(CORE_IDS);
    expect(PM_MINIMAL_FIXTURES.map(({ id }) => id)).toEqual(PM_MINIMAL_IDS);
    expect(PM_GROUP_ROW_FIXTURES.map(({ id, expected }) => [id, expected])).toEqual([
      ["PM-U-GROUP-METER", "ready"],
      ["PM-A-GROUP-METER", "ready"],
      ["PM-U-GROUP-PERCENTAGE-NA", "ready"],
      ["PM-A-GROUP-PERCENTAGE-NA", "ready"],
      ["PM-U-GROUP-ASCII-METER", "empty"],
      ["PM-A-GROUP-UNICODE-METER", "empty"],
      ["PM-U-GROUP-NA-FRACTION", "empty"],
      ["PM-A-GROUP-NA-FRACTION", "empty"],
    ]);
    const ids = ALL_GRAPH_FIXTURES.map(({ id }) => id);
    expect(ids).toHaveLength(83);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(PINNED_FIXTURE_HASHES).sort()).toEqual([...ids].sort());
    expect(ZERO_OVER_ZERO_FIXTURES.map(({ id, expected }) => [id, expected])).toEqual([
      ["WF-U-ZERO-OVER-ZERO", "empty"], ["WF-A-ZERO-OVER-ZERO", "empty"],
    ]);
    expect(UNKNOWN_STATUS_FIXTURES.map(({ expected }) => expected)).toEqual(["ready", "ready", "ready", "ready", "ready", "ready"]);
    expect(UNKNOWN_STATUS_NEGATIVE_FIXTURES.map(({ expected }) => expected)).toEqual([
      "empty", "empty", "empty", "empty", "empty", "empty", "empty", "empty", "empty",
    ]);
    expect(DETACHED_DEPENDENCY_FIXTURES.map(({ expected }) => expected)).toEqual([
      "ready", "ready", "empty", "empty", "empty", "empty",
    ]);
    expect(ADDITIONAL_VARIANT_FIXTURES.map(({ expected }) => expected)).toEqual([
      "ready", "ready", "empty", "ready", "empty", "empty", "empty", "empty", "empty",
    ]);
  });

  it("pins the named generic aliases to the same complete bytes", () => {
    for (const [id, text] of [["BUILD-U", BUILD_U], ["BUILD-A", BUILD_A], ["SOURCE-STRING", SOURCE_STRING], ["PIPES", PIPES]] as const) {
      expect(ALL_GRAPH_FIXTURES.find((item) => item.id === id)?.text).toBe(text);
      expect(createHash("sha256").update(bytes(text)).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
    }
  });

  it.each(ALL_GRAPH_FIXTURES)("pins all UTF-8 bytes for $id", ({ id, text }) => {
    expect(createHash("sha256").update(bytes(text)).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
  });

  it("pins both BOM code points and their literal expected outcomes", () => {
    const negative = CORE_GRAPH_FIXTURES.find(({ id }) => id === "DOUBLE-BOM-BUILD-U");
    const positive = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-PAYLOAD-BUILD-U");
    expect(negative?.expected).toBe("empty");
    expect(negative?.text).toBe("\uFEFF\uFEFFBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n");
    expect(positive?.expected).toBe("ready");
    expect(positive?.text).toBe("\uFEFFBuild progress\n├─ contracts \uFEFFdone\n└─ tests pending\nPROGRESS done: 3/4\n");
    expect(negative?.text.match(/\uFEFF/gu)).toHaveLength(2);
    expect(positive?.text.match(/\uFEFF/gu)).toHaveLength(2);
  });

  it("keeps the signed-off renderer lengths and workflow alignments", () => {
    expect(PM_RENDERER_FIXTURES.map(({ text }) => bytes(text).byteLength)).toEqual([1906, 1213]);
    expect(PM_SDD_FIXTURES.map(({ text }) => bytes(text).byteLength)).toEqual([3162, 2436]);
    expect(WORKFLOW_ONLY_FIXTURES.map(({ text }) => text.split("\n").map((line) => line.length))).toEqual([
      [70,78,79,3,78,3,78,3,85,3,78,3,78,3,78,27,0],
      [70,78,78,5,78,5,78,5,81,5,78,5,78,5,78,27,0],
      [70,78,79,3,78,3,78,3,83,3,78,3,78,3,78,27,0],
      [70,78,78,5,78,5,78,5,82,5,78,5,78,5,78,27,0],
    ]);
    expect(ADDITIONAL_VARIANT_FIXTURES[0].text).toContain("\r\n");
    expect(ADDITIONAL_VARIANT_FIXTURES[1].text).toContain("\r\n");
    expect(LONG_READ_FIXTURES.map(({ text }) => bytes(text).byteLength)).toEqual([14306, 13613]);
    for (const item of LONG_READ_FIXTURES) {
      expect(bytes(item.text).byteLength).toBeGreaterThan(8192);
      expect(item.expected).toBe("ready");
    }
  });
});
```

Run `npm test -- --run pi-webui-plugins/session-graph/graphFixtures.test.ts` and `npm run typecheck`. Both must pass before Task 1 commits.

- [ ] **Step 9: Commit the fixture corpus**

```bash
git add pi-webui-plugins/session-graph/graphFixtures.testSupport.ts pi-webui-plugins/session-graph/graphFixtures.test.ts
git commit -m "test(session-graph): materialize complete graph fixtures"
```

## Task 2: Replace regex signals with the complete generic tree classifier

**Implementer tier:** Capable

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 2 implementer exclusively owns `pi-webui-plugins/session-graph/graphResolver.ts`, `pi-webui-plugins/session-graph/linkedGraph.test.ts`, `src/client/src/controllers/sessionGraphAvailabilityController.test.ts`, and `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 1.

**Files:**

- Modify: `pi-webui-plugins/session-graph/graphResolver.ts:1-162`
- Modify: `pi-webui-plugins/session-graph/linkedGraph.test.ts:1-750`
- Modify: `src/client/src/controllers/sessionGraphAvailabilityController.test.ts:1-570`
- Modify: `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts:1-373`

**Interfaces:**

- Consumes: `GraphFixtureStatus = "ready" | "empty"`, `GraphFixture = { readonly id: string; readonly expected: GraphFixtureStatus; readonly text: string }`, `CORE_GRAPH_FIXTURES: readonly GraphFixture[]`, and named constants `BUILD_U: string`, `BUILD_A: string`, `SOURCE_STRING: string`, and `PIPES: string` from `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts`.
- Consumes: `PluginSessionLinkSnapshot` with `links: readonly PluginSessionLink[]`, `PluginSessionLinks["probe"]`, `PluginSessionLinks["read"]`, `PluginSessionArtifactResult & { ok: true }`, `GraphResolution = PluginSessionGraphResolution`, and `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>`.
- Consumes and preserves through Task 3: `interface ClassificationOptions { cache: Map<string, { text: string; signals: number }>; isCurrent: () => boolean; bypassCache?: boolean }` and `createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph`. These exact intermediate signatures remain compatible with the controller's map and every existing test cache.
- Produces: module-private `classifyCompleteArtifact(text: string): boolean`, which accepts only one decoded artifact string and returns a boolean content decision.
- Produces: the temporary module-private compatibility wrapper `graphSignals(text: string): number`, implemented exactly as `return classifyCompleteArtifact(text) ? 2 : 0`. The existing resolver continues to test `signals >= 2` and to cache `{ text: string; signals: number }` through Task 3, so both task gates compile before Task 4 migrates the cache.
- Produces: module-private generic helpers that return booleans or private parser values. They do not return PM records, renderer objects, file paths, protocol values, session state, or public types.

### Establish RED evidence before production changes

- [ ] **Step 1: Add independent core-vector resolver regressions**

Add `import { CORE_GRAPH_FIXTURES, BUILD_U, BUILD_A, SOURCE_STRING, PIPES, type GraphFixture } from "./graphFixtures.testSupport.js";` and `import type { GraphResolution } from "./graphResolver.js";` to `linkedGraph.test.ts`, retaining its current `resolveLatestGraph` and helper imports. Also import `BUILD_U` from `./graphFixtures.testSupport.js` in `pi-webui-plugin.test.ts` and `sessionGraphAvailabilityController.test.ts`. Replace the one-branch controller fixture and its hand-counted sizes with `BUILD_U`, and replace the source-wrapped plugin fixture with the complete generic `BUILD_U` artifact. These edits happen before the focused test run and are included in this task's commit.

```ts
// src/client/src/controllers/sessionGraphAvailabilityController.test.ts
import { BUILD_U } from "../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport.js";
import type {
  PluginSessionArtifactResult,
  PluginSessionLink,
  PluginSessionProbeResult,
} from "@hyperdreamer/pi-webui/plugin-api";

function completeBuildArtifact(candidate: PluginSessionLink): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return {
    ok: true,
    link: candidate,
    text: BUILD_U,
    size: new TextEncoder().encode(BUILD_U).byteLength,
    sha256: "a".repeat(64),
    fetchedAt: "now",
  };
}

function completeBuildProbe(candidate: PluginSessionLink): PluginSessionProbeResult {
  return {
    ok: true,
    link: candidate,
    text: BUILD_U,
    bytes: new TextEncoder().encode(BUILD_U).byteLength,
    truncated: false,
  };
}
```

Use `completeBuildArtifact(candidate)` for the controller's full-read result and `completeBuildProbe(candidate)` for its probe result. In `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`, import `BUILD_U` from `./graphFixtures.testSupport.js`, make `BUILD_U` the module's generic positive text, and use the typed `graphArtifact` and `readyResolution` factories below. Update the existing fake probe to return `graphText` and its UTF-8 byte length. Replace all three presentation assertions that currently search for `PROGRESS done: 3/4` with concrete `BUILD_U` expectations: assert the rendered `<pre>` text equals `BUILD_U`, use a distinct ready-state assertion that compares the full rendered text to `BUILD_U`, and assert the ready graph remains exactly `BUILD_U` when diagnostic metadata is present. Keep these assertions in the plugin test module, where the generic fixture is owned by Task 2.

```ts
// pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
import { BUILD_U } from "./graphFixtures.testSupport.js";

const graphText: string = BUILD_U;
function graphArtifact(candidate: PluginSessionLink, text: string = graphText): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return {
    ok: true,
    link: candidate,
    text,
    size: new TextEncoder().encode(text).byteLength,
    sha256: D,
    fetchedAt: "2026-11-22T00:00:00.000Z",
  };
}
function readyResolution(candidate: PluginSessionLink = graphLink, text: string = graphText): PluginSessionGraphResolution {
  return { status: "ready", link: candidate, text, artifact: graphArtifact(candidate, text), title: "latest graph" };
}

it("uses the complete generic artifact for the plugin positive fixture", () => {
  const graphBytes = new TextEncoder().encode(graphText).byteLength;
  expect(graphArtifact(graphLink, graphText).text).toBe(BUILD_U);
  expect(graphArtifact(graphLink, graphText).size).toBe(graphBytes);
  const resolution = readyResolution(graphLink, graphText);
  expect(resolution.status).toBe("ready");
  expect(resolution.text).toBe(BUILD_U);
});
```

```

In the same owned plugin test file, replace the three existing presentation assertions that search only for `PROGRESS done: 3/4` with these exact checks in their existing tests.

```ts
// In the ordinary host-graph test.
expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);

// In the shared-state presentation test.
const cases: readonly [PluginSessionGraphAvailability, string][] = [
  [{ status: "idle" }, "Select a session"],
  [{ status: "loading" }, "Loading progress graph"],
  [{ status: "empty", resolution: { status: "empty" } }, "No progress graph found"],
  [{ status: "error", resolution: { status: "error", error: { code: "unavailable", message: "unavailable" } } }, "Progress graph unavailable"],
  [{ status: "incomplete", resolution: { status: "incomplete", incompleteReason: "read-budget" } }, "Graph search incomplete"],
  [{ status: "ready", resolution: readyResolution(graphLink, BUILD_U) }, BUILD_U],
];
for (const [projection, expected] of cases) {
  const rendered = mountGraph(projection);
  if (projection.status === "ready") expect(rendered.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
  else expect(rendered.shadowRoot?.textContent).toContain(expected);
  rendered.remove();
}

// In the ready graph with diagnostic metadata test.
expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
```

The three `BUILD_U` checks cover ordinary rendering, ready-state presentation, and a ready graph with diagnostic metadata. Keep all three in Task 2 so the generic fixture's tests are valid at its commit boundary.

The controller fixture must no longer contain the one-branch text `progress\n├─ item\nPROGRESS done: 1/1`. The plugin fixture must no longer contain the `Render: #12 ... SESSION SOURCE` wrapper. Do not use `PM_U` in a Task 2 positive fixture because PM parsing is added in Task 3. Do not derive expected status from either production classifier.

Retire the old test that copies `GRAPH_HEADER`, `GRAPH_BRANCH`, `GRAPH_METER`, and `GRAPH_SUMMARY` expressions into the test. Replace the old synthetic `pmFullRenderText` constant at `linkedGraph.test.ts:24` and every helper use at lines 91, 111, 433, 450, 564, 595, and 747 with the imported `BUILD_U` complete artifact. Keep the target and verification fields only where a traversal test needs them. Replace the `SESSION SOURCE` assertion at `linkedGraph.test.ts:311` from `toContain("\n│ SESSION SOURCE\n")` to `expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U)`. Add explicit literal cases with `expect(result.status).toBe("empty")` for `BARE`, `PATH`, `URL`, `PROSE`, `PIPES`, `SOURCE_STRING`, `SOURCE-PREFIX`, `SOURCE-SUFFIX`, `SOURCE-COMMENTS`, `DOCUMENT`, `SOURCE-FENCE`, and `DISTANT`, and `expect(result.status).toBe("ready")` for `HEADING`, `BUILD_U`, `BUILD_A`, `SUMMARY`, `METER`, and `FENCED`. Do not use a production helper to compute any expected status.

Replace the existing `reads truncated graph prefixes and classifies the full artifact` case, whose text appends arbitrary repeated prose, with this source-context regression. The complete admitted long PM cases are added in Task 3 after the PM grammar exists. Task 2 has no positive test that depends on that later grammar.

```ts
it("rejects a graph-like probe when the full read is SOURCE-STRING", async () => {
  const link = linkFor("/tmp/graph-like-source", 4);
  const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, BUILD_U, true));
  const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, SOURCE_STRING));
  const result = await resolveLatestGraph(snapshotWith([link]), probe, read);
  expect(result).toEqual({ status: "empty" });
  expect(read).toHaveBeenCalledExactlyOnceWith(link);
});
```

Add the following public-resolver assertions alongside the core table. Together the single-leading-BOM positive and double-leading-BOM negative prove that the classification view removes exactly one leading U+FEFF. The second ready artifact has one leading BOM and one BOM inside a branch label. Its ready result must preserve both original code points. A second BOM before the heading remains unrecognized content and produces `empty`.

```ts
async function resolveFixture(fixture: GraphFixture): Promise<GraphResolution> {
  const candidate = linkFor(`/tmp/fixture-${fixture.id}`, 1);
  return resolveLatestGraph(
    snapshotWith([candidate]),
    async (link) => graphProbe(link, fixture.text),
    async (link) => graphArtifact(link, fixture.text),
  );
}

it("removes exactly one leading BOM for classification and preserves both BOM code points in ready text", async () => {
  const single = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-BUILD-U");
  const doubled = CORE_GRAPH_FIXTURES.find(({ id }) => id === "DOUBLE-BOM-BUILD-U");
  const payload = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-PAYLOAD-BUILD-U");
  if (single === undefined || doubled === undefined || payload === undefined) throw new Error("Missing pinned BOM fixture");
  expect((await resolveFixture(single)).text).toBe(single.text);
  expect(doubled.text.startsWith("\uFEFF\uFEFFBuild progress")).toBe(true);
  expect(await resolveFixture(doubled)).toEqual({ status: "empty" });
  const ready = await resolveFixture(payload);
  expect(ready.status).toBe("ready");
  expect(ready.text).toBe("\uFEFFBuild progress\n├─ contracts \uFEFFdone\n└─ tests pending\nPROGRESS done: 3/4\n");
  expect(ready.artifact?.text).toBe(payload.text);
  expect(ready.text?.match(/\uFEFF/gu)).toHaveLength(2);
});
```

- [ ] **Step 2: Run the new regressions against the unchanged classifier and record the RED result**

Run the hook-selected resolver and consumer tests before editing `graphResolver.ts`. The unchanged four-signal classifier must fail at least one source-wrapper or embedded-graph assertion. Record the exact failure output in the implementer report, then continue even when a preservation case already passes.

```bash
set -o pipefail
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts 2>&1 | tee /tmp/pi-webui-progress-graph-content-detection-task-2-red.log
status=${PIPESTATUS[0]}
printf 'Task 2 focused pre-change exit code: %s\n' "$status"
true
```

- [ ] **Step 3: Implement exact classification-view normalization**

Replace the four signal constants with `classifyCompleteArtifact(text: string): boolean`. Keep the exact temporary adapter `function graphSignals(text: string): number { return classifyCompleteArtifact(text) ? 2 : 0; }` so the unchanged resolver comparison `signals >= 2`, `ClassificationOptions`, and signal-count cache continue to typecheck through Task 3. Split LF and CRLF before rejecting controls. This lets supported line separators through while a lone CR remains in a line and is rejected as a C0 control. Remove exactly one leading U+FEFF from a local classification view, validate raw membership dependency spacing before trimming, trim only trailing U+0020 spaces per line, strip leading and trailing blank lines, and preserve the original text for ready results.

```ts
function inlineDependencySpacingIsValid(line: string): boolean {
  const membership = /^(?:  │    [✓●◐○✗?·◈] |    \|    (?:\[(?:x|>|~| |!|\?|r)\]|\.) )(.+)$/u.exec(line);
  const body = membership?.[1];
  if (body === undefined) return true;
  const token = /( +)needs(?= |$)/u.exec(body);
  if (token === null) return true;
  if (token[1] !== "   ") return false;
  const afterNeeds = body.slice(token.index + token[0].length);
  return afterNeeds.startsWith(" ") && /[^ ]/u.test(afterNeeds);
}

function normalizeClassificationLines(text: string): string[] | undefined {
  const view = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const rawLines = view.split(/\r\n|\n/u);
  // Validate physical membership rows before trailing-space normalization can hide an empty clause.
  if (!rawLines.every(inlineDependencySpacingIsValid)) return undefined;
  const lines = rawLines.map((line) => line.replace(/ +$/u, ""));
  for (const line of lines) {
    for (const character of line) {
      const codePoint = character.codePointAt(0);
      if (codePoint === undefined || codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return undefined;
    }
  }
  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();
  return lines.length === 0 ? undefined : lines;
}

function classifyCompleteArtifact(text: string): boolean {
  const lines = normalizeClassificationLines(text);
  if (lines === undefined) return false;
  const block = unwrapOuterFence(lines);
  return block !== undefined && parseGenericTree(block);
}
```


- [ ] **Step 4: Implement the outer fence contract**

Accept at most one outer fence. Its opening line must be exactly three backticks followed by nothing, `text`, or `plaintext`. Its closing line must be exactly three backticks, and the fence must enclose the entire normalized block. Reject unsupported language tags, embedded fences, a second fence, and content before or after the fence. Never extract a graph substring.

```ts
function unwrapOuterFence(lines: readonly string[]): readonly string[] | undefined {
  const first = lines[0];
  if (first === undefined) return undefined;
  if (!first.startsWith("```")) return lines.some((line) => line.startsWith("```")) ? undefined : lines;
  if (!/^```(?:text|plaintext)?$/u.test(first) || lines.at(-1) !== "```") return undefined;
  const body = lines.slice(1, -1);
  return body.length > 0 && body.every((line) => !line.startsWith("```")) ? body : undefined;
}
```


- [ ] **Step 5: Implement the generic tree block**

Implement a private tree parser with these exact rules.

- A block has an optional first-line heading, an optional opening rule, at least two labeled branch rows, an optional closing rule, and summary or meter evidence after all branch rows.
- Unicode rows use a prefix containing only spaces and `│`, then `├─` or `└─`, one space, and a nonempty printable label. ASCII rows use spaces and `|`, then `+-`, one space, and a nonempty printable label. Additional consecutive marker dashes are allowed. Unicode and ASCII rows cannot mix.
- A line containing only the selected rail and spaces is permitted one or more consecutive times between branch rows and supplies no row. A horizontal rule is at least three `─` or three `-` characters with no other content. Rails and rules never establish layout by themselves.
- A heading is the first line after normalization, optionally prefixed by one to six `#` characters and one space, and is case-insensitively exactly `Progress`, `Progress graph`, `Build progress`, `Graph`, or `Graph #N` with a positive ASCII decimal `N`. No other words are allowed.
- A summary is a complete line of numeric fields, optionally prefixed by case-insensitive `PROGRESS ` using only U+0020 spacing. A bare fraction is `N/D`. A named field uses one of the listed names, `:` or `=` with optional U+0020 spaces or at least one U+0020 space, and a nonnegative ASCII decimal count with an optional numeric `/D` or named-field `/total` suffix. Thus `PROGRESS done: 3/4` and `PROGRESS done: 3/total` are admitted, while bare `PROGRESS 3/total` is rejected. Admit comma-separated fields, fields separated by at least two U+0020 spaces, and fields separated by a spaced `·` or `|`. A bare keyword or prose percentage is insufficient.
- A meter is a complete optional `Progress ` prefix, a bracketed run of at least two cells from exactly one of `█▓░` or `#+-`, and an optional integer percentage from 0% through 100%. Mixed meter families are rejected.

Require at least two labeled branch rows. Require a valid heading or a separate summary or meter line for progress evidence. Count evidence by semantic role so a repeated `progress`, a pipe in a label, a percentage in prose, or one repeated keyword cannot satisfy independent roles. Return `true` only after every line is consumed by the selected tree grammar.

```ts
const TREE_FIELD_NAMES = "done|complete|total|pending|running|waiting|blocked|failed|unknown";
const TREE_FIELD_SOURCE = String.raw`(?:[0-9]+/[0-9]+|(?:${TREE_FIELD_NAMES})(?:[ ]*(?::|=)[ ]*|[ ]+)[0-9]+(?:/(?:[0-9]+|total))?)`;
const TREE_SEPARATOR_SOURCE = String.raw`(?:,[ ]*|[ ]{2,}| · | \| )`;
const TREE_SUMMARY = new RegExp(String.raw`^(?:PROGRESS )?${TREE_FIELD_SOURCE}(?:${TREE_SEPARATOR_SOURCE}${TREE_FIELD_SOURCE})*$`, "iu");
const TREE_METER = /^(?:Progress )?\[(?:[█▓░]{2,}|[#+-]{2,})\](?: (?:100|[0-9]{1,2})%)?$/u;
const TREE_HEADING = /^(?:#{1,6} )?(?:progress|progress graph|build progress|graph(?: #(?=[0-9]*[1-9])[0-9]+)?)$/iu;
const TREE_RULE = /^(?:─{3,}|-{3,})$/u;

type TreeFamily = "unicode" | "ascii";
interface TreeBranch { readonly family: TreeFamily; readonly label: string }

function printablePayload(value: string): boolean {
  if (value.length === 0 || !/[^ ]/u.test(value)) return false;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return false;
  }
  return true;
}

function parseTreeBranch(line: string): TreeBranch | undefined {
  const unicode = /^[ \u2502]*(?:├─+|└─+) (.+)$/u.exec(line);
  if (unicode !== null) {
    const label = unicode[1];
    return label !== undefined && printablePayload(label) ? { family: "unicode", label } : undefined;
  }
  const ascii = /^[ |]*\+-+ (.+)$/u.exec(line);
  if (ascii === null) return undefined;
  const label = ascii[1];
  return label !== undefined && printablePayload(label) ? { family: "ascii", label } : undefined;
}

function isTreeEvidenceLine(line: string): boolean {
  return TREE_SUMMARY.test(line) || TREE_METER.test(line);
}

function treeRuleMatchesFamily(line: string, family: TreeFamily): boolean {
  return family === "unicode" ? /^─{3,}$/u.test(line) : /^-{3,}$/u.test(line);
}

function parseGenericTree(lines: readonly string[]): boolean {
  let index = 0;
  const hasHeading = TREE_HEADING.test(lines[0] ?? "");
  if (hasHeading) index += 1;
  const openingRule = TREE_RULE.test(lines[index] ?? "") ? lines[index] : undefined;
  if (openingRule !== undefined) index += 1;
  const first = parseTreeBranch(lines[index] ?? "");
  if (first === undefined) return false;

  const family = first.family;
  if (openingRule !== undefined && !treeRuleMatchesFamily(openingRule, family)) return false;
  let rowCount = 0;
  let evidenceSeen = false;
  let closingRuleSeen = false;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const branch = parseTreeBranch(line);
    if (branch !== undefined) {
      if (evidenceSeen || closingRuleSeen || branch.family !== family) return false;
      rowCount += 1;
      index += 1;
      continue;
    }
    const rail = family === "unicode" ? /^ *│ *$/u : /^ *\| *$/u;
    if (!evidenceSeen && rowCount > 0 && rail.test(line)) {
      let nextBranchIndex = index;
      while (rail.test(lines[nextBranchIndex] ?? "")) nextBranchIndex += 1;
      if (parseTreeBranch(lines[nextBranchIndex] ?? "")?.family !== family) return false;
      index = nextBranchIndex;
      continue;
    }
    if (!evidenceSeen && rowCount >= 2 && !closingRuleSeen && TREE_RULE.test(line)) {
      if (!treeRuleMatchesFamily(line, family)) return false;
      closingRuleSeen = true;
      index += 1;
      continue;
    }
    if (rowCount >= 2 && isTreeEvidenceLine(line)) {
      evidenceSeen = true;
      index += 1;
      continue;
    }
    return false;
  }
  return rowCount >= 2 && (hasHeading || evidenceSeen);
}

async function resolveText(text: string): Promise<GraphResolution> {
  const candidate = linkFor("/tmp/generic-order-case", 1);
  return resolveLatestGraph(
    snapshotWith([candidate]),
    async (link) => graphProbe(link, text),
    async (link) => graphArtifact(link, text),
  );
}

it.each([
  ["named numeric fraction", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n", "ready"],
  ["named total suffix", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/total\n", "ready"],
  ["equals named field", "├─ contracts done\n└─ tests pending\nPROGRESS done = 3/4\n", "ready"],
  ["multiple numeric fields", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4 | pending: 1/4\n", "ready"],
  ["case-insensitive heading", "pRoGrEsS graph\n├─ contracts done\n└─ tests pending\n", "ready"],
  ["exact-case meter prefix", "├─ contracts done\n└─ tests pending\nProgress [██] 100%\n", "ready"],
  ["lowercase meter prefix is rejected", "├─ contracts done\n└─ tests pending\nprogress [██] 100%\n", "empty"],
  ["meter prefix requires its literal space", "├─ contracts done\n└─ tests pending\nProgress[██] 100%\n", "empty"],
  ["one selected rail between rows", "Build progress\n├─ contracts done\n│\n└─ tests pending\n", "ready"],
  ["multiple selected rails between rows", "Build progress\n├─ contracts done\n│\n│\n└─ tests pending\n", "ready"],
  ["selected rail run after the final row is rejected", "Build progress\n├─ contracts done\n└─ tests pending\n│\n│\n", "empty"],
  ["rail from the other family is rejected", "Build progress\n+- contracts done\n│\n+- tests pending\n", "empty"],
  ["additional Unicode branch-marker dashes are allowed", "Build progress\n├── contracts done\n└── tests pending\n", "ready"],
  ["wrong Unicode branch-marker dash is rejected", "Build progress\n├- contracts done\n└─ tests pending\n", "empty"],
  ["evidence after all rows", "Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n", "ready"],
  ["evidence before final row", "Build progress\n├─ contracts done\nPROGRESS done: 3/4\n└─ tests pending\n", "empty"],
  ["mixed tree row families", "Build progress\n├─ contracts done\n+- tests pending\n", "empty"],
  ["mixed meter cell families", "├─ contracts done\n└─ tests pending\n[##██]\n", "empty"],
  ["bare total suffix", "├─ contracts done\n└─ tests pending\nPROGRESS 3/total\n", "empty"],
  ["ASCII rule with Unicode rows", "Build progress\n---\n├─ contracts done\n└─ tests pending\n", "empty"],
  ["Unicode closing rule with ASCII rows", "Build progress\n+- contracts done\n+- tests pending\n───\n", "empty"],
  ["LF separators remain valid", "Build progress\n├─ contracts done\n└─ tests pending\n", "ready"],
  ["CRLF separators remain valid", "Build progress\r\n├─ contracts done\r\n└─ tests pending\r\n", "ready"],
  ["lone CR is rejected as a control", "Build progress\r├─ contracts done\n└─ tests pending\n", "empty"],
  ["positive zero-padded graph number", "Graph #0007\n├─ contracts done\n└─ tests pending\n", "ready"],
  ["zero graph number", "Graph #0000\n├─ contracts done\n└─ tests pending\n", "empty"],
] as const)("pins generic summary order and syntax for %s", async (_name, text, expected) => {
  expect((await resolveText(text)).status).toBe(expected);
});
```

- [ ] **Step 6: Run generic focused tests and the compile gate with the compatibility cache shape**

Run the generic resolver table, corrected controller and plugin consumer fixtures, compile gate, and targeted lint after the classifier edit. Task 2 owns both consumer fixture corrections because its commit-boundary hook-selected tests depend on complete artifacts. Stage all four owned paths together and let the repository pre-commit hook validate the staged set.

```bash
set -euo pipefail
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
npm run typecheck
npx eslint pi-webui-plugins/session-graph/graphResolver.ts pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
```

Expected result is PASS for all literal generic fixture, ordering, rail-run, meter-prefix case, and mixing cases. Task 2 commits the `BUILD_U` controller fixture and `BUILD_U` plugin fixture with the classifier so the repository hook-selected tests see complete artifacts.

- [ ] **Step 7: Commit the generic classifier**

```bash
git add pi-webui-plugins/session-graph/graphResolver.ts pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
npm run verify:staged
git commit -m "fix(session-graph): require complete generic graph artifacts"
```

## Task 3: Add PM, PM-SDD, and workflow-only compatibility grammar

**Implementer tier:** Capable

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 3 implementer exclusively owns `pi-webui-plugins/session-graph/graphResolver.ts` and `pi-webui-plugins/session-graph/linkedGraph.test.ts`. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 2.

**Files:**

- Modify: `pi-webui-plugins/session-graph/graphResolver.ts:20-150`
- Modify: `pi-webui-plugins/session-graph/linkedGraph.test.ts:350-750`

**Interfaces:**

- Consumes: literal exports `PM_U: string`, `PM_A: string`, `PM_SDD_U: string`, `PM_SDD_A: string`, `LONG_PM_U: string`, and `LONG_PM_A: string`, plus `BUILD_U: string`, `SOURCE_STRING: string`, and `PIPES: string` from Task 1 for complete read and probe/full-read cases.
- Consumes: module-private `classifyCompleteArtifact(text: string): boolean`, module-private generic normalization helpers, and the outer-fence parser from Task 2.
- Consumes: `PM_MINIMAL_FIXTURES: readonly GraphFixture[]`, `PM_RENDERER_FIXTURES: readonly GraphFixture[]`, `PM_SDD_FIXTURES: readonly GraphFixture[]`, `WORKFLOW_ONLY_FIXTURES: readonly GraphFixture[]`, `N_OVER_N_FIXTURES: readonly GraphFixture[]`, `ZERO_OVER_ZERO_FIXTURES: readonly GraphFixture[]`, `UNKNOWN_STATUS_FIXTURES: readonly GraphFixture[]`, `UNKNOWN_STATUS_NEGATIVE_FIXTURES: readonly GraphFixture[]`, `DETACHED_DEPENDENCY_FIXTURES: readonly GraphFixture[]`, `ADDITIONAL_VARIANT_FIXTURES: readonly GraphFixture[]`, `LONG_READ_FIXTURES: readonly GraphFixture[]`, and `ALL_GRAPH_FIXTURES: readonly GraphFixture[]` from `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts`.
- Consumes: `PM_GROUP_ROW_FIXTURES: readonly GraphFixture[]` and `PINNED_FIXTURE_HASHES: Readonly<Record<string, string>>` from Task 1, where `GraphFixture = { readonly id: string; readonly expected: "ready" | "empty"; readonly text: string }`. Preserve the exact complete literal bytes and the following ID, expected-status, and SHA-256 inventory.

| Fixture ID | Expected status | Complete UTF-8 SHA-256 |
| --- | --- | --- |
| `PM-U-GROUP-METER` | `ready` | `9b8cb438eaba87f830920fdb37168e42f05bd37775346c0abda7f6c0888e9c21` |
| `PM-A-GROUP-METER` | `ready` | `ae5b5b5816ceef52ff46d340d1e18f605629ab4a0ac472491c39a1c9b4a5ab3f` |
| `PM-U-GROUP-PERCENTAGE-NA` | `ready` | `760ad8fdb19ddbd5ccee1d2c5fe931194af2ee7d31303a51ecad9b05a695f484` |
| `PM-A-GROUP-PERCENTAGE-NA` | `ready` | `8c692ae53ec22fe5df18a103d5fafb25495505406ed9fec79f03ab9f826b33e7` |
| `PM-U-GROUP-ASCII-METER` | `empty` | `3d86cb891904ba865237cfefbc4eb697d6b40aa0000c07a7dfc55cd1f0f6406d` |
| `PM-A-GROUP-UNICODE-METER` | `empty` | `d863fe02d72ac2db8c2650cac0fc15aa5944258d444a29b285f82dedc112d167` |
| `PM-U-GROUP-NA-FRACTION` | `empty` | `b9e4bb10be9d8720a9d1104311512dd4c7b24cd1b828c6f21b878b8b6bfdf150` |
| `PM-A-GROUP-NA-FRACTION` | `empty` | `e3a7be53de7c0c055a7988dda461aa7add7d979f8bd0979681491f5d72e17218` |

- Consumes: the Task 2 compatibility signatures `function graphSignals(text: string): number`, `interface ClassificationOptions { cache: Map<string, { text: string; signals: number }>; isCurrent: () => boolean; bypassCache?: boolean }`, and `createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph`. Keep those exact cache types through this task.
- Consumes: `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>`, where `GraphResolution = PluginSessionGraphResolution`.
- Produces: module-private `classifyPmBlock(lines: readonly string[]): boolean` and private PM lexical helpers used only by `classifyCompleteArtifact(text: string): boolean`.
- Produces: the same temporary `graphSignals(text: string): number` adapter and unchanged `{ text: string; signals: number }` cache entry shape, so Task 3 compiles before Task 4 performs the final cache migration.
- Produces: no PM-specific public export, import, dependency, state read, renderer call, protocol validation, or result type.

### Establish observed baselines and falsifiable complete-artifact coverage

- [ ] **Step 1: Add literal PM resolver cases before changing PM parsing**

Add table-driven resolver cases for `PM_MINIMAL_FIXTURES`, `PM_RENDERER_FIXTURES`, `PM_GROUP_ROW_FIXTURES`, `PM_SDD_FIXTURES`, `WORKFLOW_ONLY_FIXTURES`, `N_OVER_N_FIXTURES`, `ZERO_OVER_ZERO_FIXTURES`, `UNKNOWN_STATUS_FIXTURES`, `UNKNOWN_STATUS_NEGATIVE_FIXTURES`, `DETACHED_DEPENDENCY_FIXTURES`, `ADDITIONAL_VARIANT_FIXTURES`, and `LONG_READ_FIXTURES`. Assert each fixture's literal `expected` field and never derive an expected status from parser code. Add named tests with these exact expectations before changing PM production parsing.

- `it("selects Unicode from the unnumbered TWO-MILESTONES heading")` must return `ready` for the existing `TWO-MILESTONES` fixture with its exact `PM WORKFLOW\n ✓ Design done\n  │\n ● Spec running\n  │\n` text.
- `it("selects a PM character set from structural lines when heading metadata is absent")` must return `ready` for these test-local complete artifacts, while leaving the Task 1 fixture corpus and every `PINNED_FIXTURE_HASHES` value unchanged:

```ts
const noMetadataPmCases = [
  ["unnumbered ASCII", "PM WORKFLOW\n [x] Design done\n    |\n [>] Spec running\n    |\n", "ready"],
  ["numbered Unicode", "PM WORKFLOW   graph #8\n ✓ Design done\n  │\n ● Spec running\n  │\n", "ready"],
  ["numbered ASCII", "PM WORKFLOW   graph #8\n [x] Design done\n    |\n [>] Spec running\n    |\n", "ready"],
  ["zero-padded positive graph number", "PM WORKFLOW   graph #0008\n ✓ Design done\n  │\n ● Spec running\n  │\n", "ready"],
  ["zero graph number", "PM WORKFLOW   graph #0000\n ✓ Design done\n  │\n ● Spec running\n  │\n", "empty"],
] satisfies readonly (readonly [string, string, "ready" | "empty"])[];
```

- `it("rejects mixed or ambiguous PM structural character sets")` must return `empty` for each complete test-local artifact in this table:

```ts
const mixedOrAmbiguousPmCases = [
  ["later ASCII status", "PM WORKFLOW\n ✓ Design done\n  │\n [>] Spec running\n  │\n", "empty"],
  ["later ASCII rail", "PM WORKFLOW\n ✓ Design done\n  |\n ● Spec running\n  │\n", "empty"],
  ["ambiguous first structural line", "PM WORKFLOW\n  │|\n ✓ Design done\n  │\n ● Spec running\n  │\n", "empty"],
] satisfies readonly (readonly [string, string, "ready" | "empty"])[];
```

it.each(noMetadataPmCases)("selects the absent-metadata character set for %s", async (_name, text, expected) => {
  expect((await resolveText(text)).status).toBe(expected);
});

it.each(mixedOrAmbiguousPmCases)("rejects mixed or ambiguous character sets for %s", async (_name, text, expected) => {
  expect((await resolveText(text)).status).toBe(expected);
});

it.each([
  ...PM_MINIMAL_FIXTURES,
  ...PM_RENDERER_FIXTURES,
  ...PM_GROUP_ROW_FIXTURES,
  ...PM_SDD_FIXTURES,
  ...WORKFLOW_ONLY_FIXTURES,
  ...N_OVER_N_FIXTURES,
  ...ZERO_OVER_ZERO_FIXTURES,
  ...UNKNOWN_STATUS_FIXTURES,
  ...UNKNOWN_STATUS_NEGATIVE_FIXTURES,
  ...DETACHED_DEPENDENCY_FIXTURES,
  ...ADDITIONAL_VARIANT_FIXTURES,
  ...LONG_READ_FIXTURES,
])("classifies complete PM fixture $id with its pinned expected status", async ({ text, expected }) => {
  expect((await resolveText(text)).status).toBe(expected);
});

Merge the following imports with existing imports in `linkedGraph.test.ts`. Add this focused resolver matrix before changing PM parsing. Both cross-character-set meters and both `n/a` fraction artifacts must resolve to exactly `{ status: "empty" }`. The selected Unicode and ASCII meters, including all three permitted cells in each family, and the percentage `n/a` artifacts must remain `ready` with their original complete text. Recheck their Task 1 hash pins independently of the classifier.

```ts
import { createHash } from "node:crypto";
import { PM_GROUP_ROW_FIXTURES, PINNED_FIXTURE_HASHES } from "./graphFixtures.testSupport.js";

it.each(PM_GROUP_ROW_FIXTURES)("enforces the PM group-row grammar for $id", async ({ id, text, expected }) => {
  expect(createHash("sha256").update(new TextEncoder().encode(text)).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
  const result = await resolveText(text);
  if (expected === "empty") {
    expect(result).toEqual({ status: "empty" });
  } else {
    expect(result.status).toBe("ready");
    expect(result.text).toBe(text);
  }
});
```

- `it("uses the header separator when PM metadata is present")` must keep the existing PM-U Unicode and PM-A ASCII expectations.

- `it("accepts the literal n/n workflow summaries")` must return `ready` for `WF-U-N-TASKS` and `WF-A-N-TASKS`.
- `it("rejects numeric 0/0 where the signed-off n/n summary is required")` must return `empty` for every member of `ZERO_OVER_ZERO_FIXTURES`.
- `it("rejects three- and four-space unknown-status continuations")` must return `empty` for the corresponding literal `UNKNOWN_STATUS_NEGATIVE_FIXTURES`.
- `it("rejects an unknown-status continuation after an unrelated line")` must return `empty` for `WF-U-UNKNOWN-AFTER-UNRELATED-LINE`.
- `it("rejects detached dependency continuations with wrong indentation")` must return `empty` for both wrong-clause and wrong-continuation fixtures in `DETACHED_DEPENDENCY_FIXTURES`.
- `it("keeps the wrapped final diagnostic note owned by the note")` must return `ready` for `PM-U-WRAPPED-FINAL-NOTE`.
- `it("rejects a workflow suffix moved from Lanes to Design")` must return `empty` for both character sets.
- `it("rejects unrecognized Lanes suffixes")` must return `empty` for both character sets.
- `it("rejects an appended source statement")` must return `empty` for each of the four source-suffix fixtures.

Add this named full-read authority regression before PM parser edits. It defines the exact 8,192-byte graph-like prefix and completely read source artifact independently. If it already passes after Task 2, record that passing baseline. Retain it for the mechanism control in Step 6 after the PM implementation.

```ts
it("rejects a graph-like 8192-byte PM probe when the complete read is SOURCE-STRING", async () => {
  const link = linkFor("/tmp/complete-pm-authority", 1);
  const encoded = new TextEncoder().encode(LONG_PM_U);
  const prefix = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(encoded.subarray(0, 8192));
  expect(new TextEncoder().encode(prefix).byteLength).toBe(8192);
  const probe = vi.fn<PluginSessionLinks["probe"]>(async () => ({ ok: true, link, text: prefix, bytes: 8193, truncated: true, mediaType: "text/plain" }));
  const read = vi.fn<PluginSessionLinks["read"]>(async () => graphArtifact(link, SOURCE_STRING));
  expect(await resolveLatestGraph(snapshotWith([link]), probe, read)).toEqual({ status: "empty" });
  expect(probe).toHaveBeenCalledExactlyOnceWith(link, { maxBytes: 8192 });
  expect(read).toHaveBeenCalledExactlyOnceWith(link);
});
```

Before changing PM parsing, run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts` against the inherited Task 2 implementation and record its exact passing and failing cases. Keep the expected statuses literal. Record RED evidence only for an independently observed false positive or complete-artifact rejection case that actually fails in that run. A case already passing at this task boundary remains a preservation regression. Do not require a PM positive to fail.

The original regex resolver at integration base `e42ca305026ab85639fbce6092fa6e225cb83b93` was independently exercised during this plan repair. It returned `ready` for PM-U, PM-A, both PM-SDD artifacts, all four workflow-only suffix artifacts, both n/n artifacts, and all six valid unknown-status artifacts. Those are passing compatibility baselines. It also incorrectly returned `ready` for both numeric 0/0 artifacts, all nine invalid continuation/suffix artifacts, all four detached-indentation negatives, the unindented dependency, all four source-suffix artifacts, and SOURCE-STRING. Those observed false positives support pre-fix RED evidence. Task 2 can already repair some of these rejection cases, so repeat the inherited run and report its actual result without manufacturing another failure.

Run this additional read-only command to reproduce the original baseline from the commit saved by Task 1. It loads the pinned base file and literal fixture module in memory and prints each actual result with its independent expected value. A `false-positive` row records an observed expected-empty/actual-ready mismatch. It does not change the checkout or redefine a positive expectation.

```bash
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
const base = readFileSync("/tmp/pi-webui-progress-graph-content-detection.base", "utf8").trim();
assert.match(base, /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);
execFileSync("git", ["cat-file", "-e", `${base}^{commit}`]);
const load = (text) => import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(text)).toString("base64"));
const { resolveLatestGraph } = await load(execFileSync("git", ["show", `${base}:pi-webui-plugins/session-graph/graphResolver.ts`], { encoding: "utf8" }));
const fixtures = await load(readFileSync("pi-webui-plugins/session-graph/graphFixtures.testSupport.ts", "utf8"));
const link = { id: "file\u0000/tmp/base-graph", target: "/tmp/base-graph", kind: "file", occurrences: 1, firstOrdinal: { message: 1, part: 0, match: 0 }, lastOrdinal: { message: 1, part: 0, match: 0 }, sessionId: "session-1", branchEpoch: 1, source: { kind: "assistant" } };
const snapshot = { status: "ready", machineId: "local", sessionId: "session-1", sessionCwd: "/repo", messageCount: 1, branchEpoch: 1, revision: 1, links: [link], truncated: false };
for (const { id, text, expected } of fixtures.ALL_GRAPH_FIXTURES) {
  const result = await resolveLatestGraph(snapshot,
    async () => ({ ok: true, link, text, bytes: Buffer.byteLength(text), truncated: false }),
    async () => ({ ok: true, link, text, size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), fetchedAt: "2026-12-27T00:00:00.000Z" }));
  console.log(JSON.stringify({ base, id, expected, actual: result.status, evidence: expected === "empty" && result.status === "ready" ? "false-positive" : result.status === expected ? "passing-baseline" : "compatibility-gap" }));
}
NODE
```

### Implement the private PM grammar

- [ ] **Step 2: Implement PM character-set and header validation**

Add a private PM parser that recognizes `PM WORKFLOW`, or `PM WORKFLOW   graph #N` with positive decimal `N`, followed by optional metadata separated by exactly `  ·  ` for Unicode or `  |  ` for ASCII. After introducing `classifyPmBlock`, update `classifyCompleteArtifact` to return `parseGenericTree(block) || classifyPmBlock(block)`. Require nonempty printable metadata fields and reject arbitrary words immediately after the graph number. If the heading has a metadata separator, select Unicode or ASCII from that exact separator. If the heading has no metadata separator, including exact `PM WORKFLOW` and `PM WORKFLOW   graph #N`, defer selection until the first subsequent structural line. Select from its set-specific structural tokens, such as a milestone or group marker, rail, horizontal rule, leader, meter cell, or grammar separator. Reject a first structural line that contains tokens from both sets or cannot select one set unambiguously. Once selected, require every later structural glyph and status or group marker, rail, rule, leader, meter cell, header/footer separator, SDD field separator, and live-record dash separator to use that same set. Do not select from unrelated payload or prose, and reject any later mixed structural set. The unnumbered Unicode `TWO-MILESTONES` fixture must therefore parse as `ready`, while ASCII PM headings without metadata select ASCII from their first structural line. Preserve the full PM and PM-SDD grammar in the following steps.

```ts
type PmCharset = "unicode" | "ascii";
interface PmHeader {
  readonly graphNumber: string | undefined;
  readonly charset: PmCharset | undefined;
  readonly metadata: readonly string[];
}

function parsePmHeader(line: string): PmHeader | undefined {
  if (line === "PM WORKFLOW") return { graphNumber: undefined, charset: undefined, metadata: [] };
  const match = /^PM WORKFLOW   graph #([0-9]+)(?:(  ·  |  \|  )(.+))?$/u.exec(line);
  if (match === null) return undefined;
  const graphNumberText = match[1];
  if (graphNumberText === undefined || !/[1-9]/u.test(graphNumberText)) return undefined;
  const separator = match[2];
  const metadataText = match[3];
  if (separator === undefined) return { graphNumber: graphNumberText, charset: undefined, metadata: [] };
  if (metadataText === undefined) return undefined;
  const metadata = metadataText.split(separator);
  if (!metadata.every(printablePayload)) return undefined;
  return {
    graphNumber: graphNumberText,
    charset: separator.includes("·") ? "unicode" : "ascii",
    metadata,
  };
}

function inferPmCharset(lines: readonly string[], header: PmHeader): PmCharset | undefined {
  if (header.charset !== undefined) return header.charset;
  for (const line of lines.slice(1)) {
    const unicode = /^ [✓●◐○✗?] (?:Design|Spec|Plan \+ manifest|Lanes|Audit|Delivery)(?: |$)/u.test(line)
      || /^  [├└]─/u.test(line)
      || /^  │(?: |$)/u.test(line)
      || /^─{3,}$/u.test(line);
    const ascii = /^ \[(?:x|>|~| |!|\?)\] (?:Design|Spec|Plan \+ manifest|Lanes|Audit|Delivery)(?: |$)/u.test(line)
      || /^    \+-/u.test(line)
      || /^    \|(?: |$)/u.test(line)
      || /^-{3,}$/u.test(line);
    if (unicode && ascii) return undefined;
    if (unicode) return "unicode";
    if (ascii) return "ascii";
  }
  return undefined;
}
```

- [ ] **Step 3: Implement milestone and spine layout**

Consume at least two distinct status-marked milestone rows in the renderer subsequence `Design`, `Spec`, `Plan + manifest`, `Lanes`, `Audit`, `Delivery`. Recognize the exact Unicode glyphs `✓`, `●`, `◐`, `○`, `✗`, `?` and ASCII equivalents `[x]`, `[>]`, `[~]`, `[ ]`, `[!]`, `[?]`. Require each milestone's selected spine rail and the connecting rail sequence. Allow `Lanes` to omit a terminal status only when group rows follow. Allow `topology unavailable` and `no lanes derived yet` only as complete `Lanes` suffixes when no lane groups exist. Reject either suffix on every other milestone.

```ts
type PmMilestone = "Design" | "Spec" | "Plan + manifest" | "Lanes" | "Audit" | "Delivery";
const PM_MILESTONES: readonly PmMilestone[] = ["Design", "Spec", "Plan + manifest", "Lanes", "Audit", "Delivery"];
function isPmMilestone(value: string): value is PmMilestone {
  return PM_MILESTONES.some((milestone) => milestone === value);
}
interface PmMilestoneRow { readonly label: PmMilestone; readonly suffix: string | undefined }
interface PmMilestoneLayout { readonly next: number; readonly lanesIndex: number | undefined; readonly milestoneCount: number }

function parsePmMilestoneRow(line: string, charset: PmCharset): PmMilestoneRow | undefined {
  const glyph = charset === "unicode" ? "[✓●◐○✗?]" : "(?:\\[x\\]|\\[>\\]|\\[~\\]|\\[ \\]|\\[!\\]|\\[\\?\\])";
  const labels = "Design|Spec|Plan \\+ manifest|Lanes|Audit|Delivery";
  const status = "done|running|waiting|pending|blocked|unknown(?: \\(.*\\))?|topology unavailable|no lanes derived yet";
  const leader = charset === "unicode" ? "·+" : "\\.+";
  const row = new RegExp(`^ ${glyph} (${labels})(?: (?:${leader} )?(${status}))?$`, "u");
  const match = row.exec(line);
  if (match === null) return undefined;
  const labelText = match[1];
  const suffix = match[2];
  if (labelText === undefined || !isPmMilestone(labelText)) return undefined;
  if (suffix !== undefined && (suffix.startsWith("topology unavailable") || suffix.startsWith("no lanes derived yet")) && labelText !== "Lanes") return undefined;
  if (labelText !== "Lanes" && suffix === undefined) return undefined;
  if (suffix?.startsWith("unknown (") === true && !printablePayload(suffix.slice("unknown (".length, -1))) return undefined;
  return { label: labelText, suffix };
}

function consumeMilestoneLayout(lines: readonly string[], charset: PmCharset): PmMilestoneLayout | undefined {
  const rail = charset === "unicode" ? /^  │$/u : /^    \|$/u;
  let index = 1;
  const openingRule = charset === "unicode" ? /^─{3,}$/u : /^-{3,}$/u;
  if (openingRule.test(lines[index] ?? "")) index += 1;
  let milestoneCount = 0;
  let previous = -1;
  let lanesIndex: number | undefined;
  while (index < lines.length) {
    const row = parsePmMilestoneRow(lines[index] ?? "", charset);
    if (row === undefined) break;
    const position = PM_MILESTONES.indexOf(row.label);
    if (position <= previous) return undefined;
    previous = position;
    milestoneCount += 1;
    if (row.label === "Lanes") {
      lanesIndex = index;
      const noLaneSuffix = row.suffix === "topology unavailable" || row.suffix === "no lanes derived yet";
      if (!noLaneSuffix) {
        const lanesEnd = consumePmLanesSection(lines, index + 1, charset, row.suffix !== undefined);
        if (lanesEnd === undefined) return undefined;
        index = lanesEnd;
        continue;
      }
    }
    index += 1;
    if (!rail.test(lines[index] ?? "")) return undefined;
    index += 1;
  }
  const closingRule = charset === "unicode" ? /^─{3,}$/u : /^-{3,}$/u;
  if (closingRule.test(lines[index] ?? "")) index += 1;
  return milestoneCount >= 2 ? { next: index, lanesIndex, milestoneCount } : undefined;
}
```

- [ ] **Step 4: Implement lane annotations, groups, tasks, and dependency ownership**

Recognize the `Lanes` topology line, optional `PM integration / dependencies`, SDD task-state fields, Unicode and ASCII group rows, numeric ASCII `N/D` group fractions, optional meters from the selected character set, percentages or `n/a`, statuses, evidence suffixes, finite JSON-number cursors, and membership task rows. A group fraction contains only nonnegative ASCII decimal integers separated by `/`. The token `n/a` is valid only in the percentage field after the fraction. Select the meter family from `charset`. Unicode group rows accept only `█▓░` cells, and ASCII group rows accept only `#+-` cells, with at least two cells when a meter is present. Reject a meter from the other character set even when its cells are internally consistent and the rest of the row matches the selected character set. Enforce the group-row delimiter order from the specification. Parse a terminal cursor first, then the evidence suffix, status, percentage or `n/a`, optional meter, fraction, and label. Parse the label and fraction with a complete-row grammar. A candidate fraction must be an unsigned ASCII `N/D` token at the complete label/fraction boundary, followed only by the selected optional meter and required percentage. Reject malformed fraction-like tokens such as `1.5/1`, `1/2.5`, `1/`, `1.5`, and `n/a` in that position. Match the complete label, fraction, optional meter, and percentage with one start-and-end-anchored expression. Reject a malformed numeric or fraction-like token in the label before accepting the fraction field, including `1/2.5 2/3`. Do not scan forward to another fraction. Preserve delimiter-looking text in labels and evidence payloads when it does not form a malformed fraction-like token. Require exact spaces around a present meter and reject a malformed required suffix. A raw milestone status is either one of the six status words or `unknown (TOKEN)` with a nonempty printable token.

Inspect each raw physical membership line with `inlineDependencySpacingIsValid` before normalization. A standalone `needs` token must have exactly three preceding U+0020 spaces, at least one following U+0020 space, and a nonempty list. Four preceding spaces and exact-but-empty clauses, including `   needs` with no final space, reject the complete artifact immediately. Trailing-space normalization must never turn these clauses into task-ID payload. `parseMembershipTask` and `parseInlineDependencyList` repeat the raw-line check for direct callers. Keep detached-clause ownership and exact comma-space parsing unchanged.

The cursor grammar is separate from the count grammar. A cursor is exactly two spaces, `cursor `, and one complete finite JSON-number token. The permitted token is `-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?`. It permits a sign, a decimal point, and an exponent, has no internal whitespace, and must convert to a finite JavaScript number. Counts, revisions, graph numbers, and percentages remain unsigned ASCII decimal forms with no sign, decimal point, or exponent. Do not apply the count restriction to cursor tokens.

Use exact dependency delimiter precedence. An inline clause begins at the first exact `   needs ` after the task glyph. Inline physical continuations use the selected renderer's task-ID column. The signed Unicode PM-U continuation is exactly nine leading spaces before `T-018`, and the signed ASCII PM-A continuation is exactly thirteen leading spaces before `T-018`. A detached clause begins at column zero with exactly four U+0020 spaces followed by `needs `, and every detached comma-owned continuation also begins at column zero with exactly four U+0020 spaces. A detached clause belongs only to the immediately preceding task without an inline clause. Join only comma-owned continuations at the applicable indentation, reject empty list items and trailing commas, and reject bare indented IDs as orphans. A three-space, five-space, or unrelated-line continuation is invalid. Mixed character-set separators, tabs, and empty fields are invalid.

```ts
const CURSOR_TOKEN = String.raw`-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?`;
const GROUP_STATUS = "done|running|waiting|pending|blocked|unknown";
interface ParsedGroupCore { readonly label: string; readonly percentage: string }
interface ParsedGroupRow { readonly label: string; readonly cursor: number | undefined }

function parsePmGroupCore(value: string, charset: PmCharset): ParsedGroupCore | undefined {
  const meterPattern = charset === "unicode" ? String.raw`[█▓░]{2,}` : String.raw`[#+-]{2,}`;
  const complete = new RegExp(String.raw`^(.+?)([0-9]+/[0-9]+)(?: \[${meterPattern}\])?[ ]+(n/a|[0-9]+%)$`, "u");
  const match = complete.exec(value);
  if (match === null) return undefined;
  const labelWithAlignment = match[1];
  const fraction = match[2];
  const percentage = match[3];
  if (labelWithAlignment === undefined || fraction === undefined || percentage === undefined) return undefined;
  // An attached numeric punctuation prefix belongs to the fraction token and cannot become label text.
  if (/[0-9.+\/-]$/u.test(labelWithAlignment)) return undefined;
  const label = labelWithAlignment.replace(/ +$/u, "");
  if (!printablePayload(label)) return undefined;
  const unsignedFraction = /^[0-9]+\/[0-9]+$/u;
  for (const token of label.split(/ +/u)) {
    const numericLike = /^[+\-]?(?:[0-9][0-9.eE+\/-]*|\.[0-9][0-9.eE+\/-]*)$/u.test(token);
    const fractionLike = token === "n/a" || (numericLike && /[.eE+\/-]/u.test(token));
    if (fractionLike && !unsignedFraction.test(token)) return undefined;
  }
  if (percentage !== "n/a" && Number(percentage.slice(0, -1)) > 100) return undefined;
  return { label, percentage };
}

function parsePmGroupRow(line: string, charset: PmCharset): ParsedGroupRow | undefined {
  const prefix = charset === "unicode" ? /^  (?:├|└)─+ /u : /^    \+-+ /u;
  const prefixMatch = prefix.exec(line);
  if (prefixMatch === null) return undefined;
  const matchedPrefix = prefixMatch[0];
  if (matchedPrefix === undefined) return undefined;
  let body = line.slice(matchedPrefix.length);
  const cursorMatch = new RegExp(String.raw`  cursor (${CURSOR_TOKEN})$`, "u").exec(body);
  let cursor: number | undefined;
  if (cursorMatch !== null) {
    const cursorToken = cursorMatch[1];
    if (cursorToken === undefined || !Number.isFinite(Number(cursorToken))) return undefined;
    cursor = Number(cursorToken);
    body = body.slice(0, cursorMatch.index);
  }
  const statusMatch = new RegExp(String.raw` (${GROUP_STATUS})(?:  \[(.*)\])?$`, "u").exec(body);
  if (statusMatch === null) return undefined;
  const evidence = statusMatch[2];
  if (evidence !== undefined && !printablePayload(evidence)) return undefined;
  const beforeStatus = body.slice(0, statusMatch.index);
  const groupGlyph = charset === "unicode" ? /^[✓●◐○✗?] /u : /^\[(?:x|>|~| |!|\?)\] /u;
  const glyphMatch = groupGlyph.exec(beforeStatus);
  if (glyphMatch === null) return undefined;
  const bodyAfterGlyph = beforeStatus.slice(glyphMatch[0].length);
  const core = parsePmGroupCore(bodyAfterGlyph, charset);
  if (core === undefined) return undefined;
  const validGroupLabel = core.label === "unassigned" || core.label === "merge gate"
    || (core.label.startsWith("lane ") && printablePayload(core.label.slice("lane ".length)));
  if (!validGroupLabel) return undefined;
  return { label: core.label, cursor };
}

function parseExactCommaList(value: string): readonly string[] | undefined {
  if (value.length === 0) return undefined;
  const items: string[] = [];
  let start = 0;
  while (start <= value.length) {
    const comma = value.indexOf(",", start);
    const end = comma < 0 ? value.length : comma;
    const item = value.slice(start, end);
    if (item.length === 0 || item.startsWith(" ") || item.endsWith(" ") || !printablePayload(item)) return undefined;
    items.push(item);
    if (comma < 0) break;
    if (value[comma + 1] !== " " || value[comma + 2] === undefined || value[comma + 2] === " ") return undefined;
    start = comma + 2;
  }
  return items;
}

function parseDependencyIds(value: string): readonly string[] | undefined {
  return parseExactCommaList(value);
}

function exactInlineNeedsIndex(value: string): number {
  const delimiter = "   needs ";
  let index = value.indexOf(delimiter);
  while (index >= 0) {
    if (index === 0 || value[index - 1] !== " ") return index;
    index = value.indexOf(delimiter, index + 1);
  }
  return -1;
}

function parseInlineDependencyList(
  lines: readonly string[],
  index: number,
  taskIdColumn: number,
): { readonly ids: readonly string[]; readonly nextIndex: number } | undefined {
  const row = lines[index];
  if (row === undefined || !inlineDependencySpacingIsValid(row)) return undefined;
  const delimiter = exactInlineNeedsIndex(row);
  if (delimiter < 0) return { ids: [], nextIndex: index + 1 };
  let value = row.slice(delimiter + "   needs ".length);
  let nextIndex = index + 1;
  while (value.endsWith(",")) {
    const continuation = lines[nextIndex];
    if (continuation === undefined) return undefined;
    let spaces = 0;
    while (continuation[spaces] === " ") spaces += 1;
    if (spaces !== taskIdColumn || continuation[spaces] === undefined || continuation[spaces] === " ") return undefined;
    value += ` ${continuation.slice(spaces)}`;
    nextIndex += 1;
  }
  const ids = parseDependencyIds(value);
  return ids === undefined ? undefined : { ids, nextIndex };
}
```

Pin group delimiters, cursor numbers, dependency ownership, and the strict comma-list grammar through complete PM-U artifacts. These are test-local variants and do not change the literal fixture corpus or its hashes. Group rows admit zero or more alignment spaces between a nonempty label and the selected fraction. Parse status and its optional evidence suffix from the row end before selecting a fraction, so bracket-looking label payload remains untouched. The group status is one of the six bare status words. Parenthesized raw status is permitted only on a milestone's `unknown` status. Marker dashes may repeat only as the selected charset's own dash code point.

```ts
const unicodeLaneRow = "  ├─ ◐ lane review           1/1 [██████████] 100% waiting";
function replacePmURow(replacement: string): string {
  const changed = PM_U.replace(unicodeLaneRow, replacement);
  if (changed === PM_U) throw new Error("The exact PM-U lane row was not found");
  return changed;
}

it.each([
  ["finite signed exponent cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor -0.25e+2`), "ready"],
  ["finite integer cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor 0`), "ready"],
  ["finite decimal cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor 12.5`), "ready"],
  ["zero-space label and fraction", replacePmURow("  ├─ ◐ lane compact1/1 [██████████] 100% waiting"), "ready"],
  ["bracket-looking label payload", replacePmURow("  ├─ ◐ lane [source] review1/1 [██████████] 100% waiting"), "ready"],
  ["evidence suffix preserves interior brackets", replacePmURow(`${unicodeLaneRow}  [evidence [inner] value]`), "ready"],
  ["permitted additional marker dashes", replacePmURow("  ├── ◐ lane review           1/1 [██████████] 100% waiting"), "ready"],
  ["wrong marker dash code point", replacePmURow("  ├- ◐ lane review           1/1 [██████████] 100% waiting"), "empty"],
  ["raw parenthesized group status is rejected", replacePmURow("  ├─ ◐ lane review           1/1 [██████████] 100% unknown (legacy)"), "empty"],
  ["cursor without evidence suffix", replacePmURow(`${unicodeLaneRow}  cursor 12.5`), "ready"],
  ["infinite cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor 1e999`), "empty"],
  ["fractional group count", replacePmURow("  ├─ ◐ lane review           1.5/1 [██████████] 100% waiting"), "empty"],
  ["malformed decimal fraction token", replacePmURow("  ├─ ◐ lane review 1.5/1 [██████████] 100% waiting"), "empty"],
  ["decimal denominator fraction token", replacePmURow("  ├─ ◐ lane review 1/2.5 [██████████] 100% waiting"), "empty"],
  ["decimal denominator cannot skip to a later fraction", replacePmURow("  ├─ ◐ lane review 1/2.5 2/3 [██████████] 100% waiting"), "empty"],
  ["signed fraction token", replacePmURow("  ├─ ◐ lane review -1/2 [██████████] 100% waiting"), "empty"],
  ["signed fraction cannot skip to a later fraction", replacePmURow("  ├─ ◐ lane review -1/2 2/3 [██████████] 100% waiting"), "empty"],
  ["fraction token with empty denominator", replacePmURow("  ├─ ◐ lane review 1/ [██████████] 100% waiting"), "empty"],
  ["decimal token in fraction position", replacePmURow("  ├─ ◐ lane review 1.5 [██████████] 100% waiting"), "empty"],
  ["n/a in fraction position", replacePmURow("  ├─ ◐ lane review n/a [██████████] 33% waiting"), "empty"],
  ["malformed fraction-like label before a valid fraction", replacePmURow("  ├─ ◐ lane review 1.5 2/3 [██████████] 100% waiting"), "empty"],
  ["mixed meter families", replacePmURow("  ├─ ◐ lane review           1/1 [██##] 100% waiting"), "empty"],
  ["empty evidence suffix", replacePmURow(`${unicodeLaneRow}  []`), "empty"],
  ["empty lane label", replacePmURow("  ├─ ◐ lane 1/1 [██████████] 100% waiting"), "empty"],
] satisfies readonly (readonly [string, string, "ready" | "empty"])[])("parses PM group row delimiters for %s", async (_name, text, expected) => {
  expect((await resolveText(text)).status).toBe(expected);
});

function replaceUniquePmText(text: string, from: string, to: string): string {
  const index = text.indexOf(from);
  if (index < 0 || text.indexOf(from, index + from.length) >= 0) throw new Error("Expected exactly one fixture replacement target");
  return text.slice(0, index) + to + text.slice(index + from.length);
}

const malformedCommaLists: readonly string[] = [
  "T-018,T-019",
  "T-018,  T-019",
  "T-018, , T-019",
  "T-018,",
  ", T-018",
  "",
];
const pmUnicodeInlineDependencyBlock = "  │    ○ T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018, T-018,\n         T-018";
const pmSddTaskStateLine = "SDD task state  1 reviewed · SHORT-TASK current · 1 pending · 1 under final review";
const pmUnknownCounterLine = "          1 active  ·  1 waiting  ·  0 pending  ·  0 failed  ·  0 unknown";

it("accepts exact comma-space list syntax in dependency, SDD-current, and unknown-token records", async () => {
  const dependencyText = replaceUniquePmText(PM_U, pmUnicodeInlineDependencyBlock, "  │    ○ T-019   needs T-018, T-019");
  const currentText = replaceUniquePmText(PM_SDD_U, pmSddTaskStateLine, "SDD task state  1 reviewed · SHORT-TASK, OTHER-TASK current · 1 pending · 1 under final review");
  const unknownText = replaceUniquePmText(PM_U, pmUnknownCounterLine, `${pmUnknownCounterLine}\n          ? unrecognized status token(s): stale, legacy`);
  expect((await resolveText(dependencyText)).status).toBe("ready");
  expect((await resolveText(currentText)).status).toBe("ready");
  expect((await resolveText(unknownText)).status).toBe("ready");
});

it.each(malformedCommaLists)("rejects malformed dependency list %s", async (list) => {
  const text = replaceUniquePmText(PM_U, pmUnicodeInlineDependencyBlock, `  │    ○ T-019   needs ${list}`);
  expect((await resolveText(text)).status).toBe("empty");
});

it.each([
  ["Unicode four-space delimiter", "  │    ○ T-019    needs T-018"],
  ["Unicode empty clause without final space", "  │    ○ T-019   needs"],
  ["Unicode empty clause with final space", "  │    ○ T-019   needs "],
  ["Unicode whitespace-only clause", "  │    ○ T-019   needs    "],
] as const)("rejects malformed raw inline dependency syntax for %s", async (_name, row) => {
  const text = replaceUniquePmText(PM_U, pmUnicodeInlineDependencyBlock, row);
  expect(text).toContain(`${row}\n`);
  expect(await resolveText(text)).toEqual({ status: "empty" });
});

it.each([
  ["ASCII four-space delimiter", "    |    [ ] T-019    needs T-018"],
  ["ASCII empty clause without final space", "    |    [ ] T-019   needs"],
  ["ASCII empty clause with final space", "    |    [ ] T-019   needs "],
] as const)("rejects malformed raw inline dependency syntax for %s", async (_name, row) => {
  const original = "    |    [ ] T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018,\n             T-018, T-018";
  const text = replaceUniquePmText(PM_A, original, row);
  expect(text).toContain(`${row}\n`);
  expect(await resolveText(text)).toEqual({ status: "empty" });
});

it.each(malformedCommaLists)("rejects malformed SDD-current list %s", async (list) => {
  const text = replaceUniquePmText(PM_SDD_U, pmSddTaskStateLine, `SDD task state  1 reviewed · ${list} current · 1 pending · 1 under final review`);
  expect((await resolveText(text)).status).toBe("empty");
});

it.each(malformedCommaLists)("rejects malformed unknown-token list %s", async (list) => {
  const text = replaceUniquePmText(PM_U, pmUnknownCounterLine, `${pmUnknownCounterLine}\n          ? unrecognized status token(s): ${list}`);
  expect((await resolveText(text)).status).toBe("empty");
});

interface ParsedMembershipTask { readonly taskIdColumn: number; readonly hasInlineDependency: boolean }

function parseMembershipTask(line: string, charset: PmCharset): ParsedMembershipTask | undefined {
  if (!inlineDependencySpacingIsValid(line)) return undefined;
  const glyph = charset === "unicode" ? "[✓●◐○✗?·◈]" : "(?:\\[x\\]|\\[>\\]|\\[~\\]|\\[ \\]|\\[!\\]|\\[\\?\\]|\\[r\\]|\\.)";
  const prefix = charset === "unicode" ? new RegExp(`^  │    ${glyph} `, "u") : new RegExp(`^    \\|    ${glyph} `, "u");
  const matched = prefix.exec(line);
  if (matched === null) return undefined;
  const body = line.slice(matched[0].length);
  const delimiter = exactInlineNeedsIndex(body);
  const taskId = delimiter < 0 ? body : body.slice(0, delimiter);
  if (!printablePayload(taskId)) return undefined;
  return { taskIdColumn: matched[0].length, hasInlineDependency: delimiter >= 0 };
}

function parseDetachedDependencyList(
  lines: readonly string[],
  index: number,
): { readonly ids: readonly string[]; readonly nextIndex: number } | undefined {
  const row = lines[index];
  if (row === undefined || !row.startsWith("    needs ") || row[4] === " ") return undefined;
  let value = row.slice("    needs ".length);
  let nextIndex = index + 1;
  while (value.endsWith(",")) {
    const continuation = lines[nextIndex];
    if (continuation === undefined || !continuation.startsWith("    ") || continuation[4] === undefined || continuation[4] === " ") return undefined;
    value += ` ${continuation.slice(4)}`;
    nextIndex += 1;
  }
  const ids = parseDependencyIds(value);
  return ids === undefined ? undefined : { ids, nextIndex };
}

function sddTaskStateFieldRank(field: string): number {
  if (/^[0-9]+ reviewed$/u.test(field)) return 0;
  if (/^.+ current$/u.test(field)) {
    const value = field.slice(0, field.length - " current".length);
    const taskIds = parseExactCommaList(value);
    return taskIds === undefined ? -1 : 1;
  }
  if (/^[0-9]+ pending$/u.test(field)) return 2;
  if (/^[0-9]+ awaiting owner decision$/u.test(field)) return 3;
  if (/^[0-9]+ under final review$/u.test(field)) return 4;
  if (/^[0-9]+ blocked$/u.test(field)) return 5;
  return -1;
}

function sddTaskStateTextIsValid(text: string, charset: PmCharset, allowPartial: boolean): boolean {
  const prefix = "SDD task state  ";
  if (!text.startsWith(prefix)) return false;
  let value = text.slice(prefix.length);
  if (value === "all tasks reviewed") return true;
  if (allowPartial && "all tasks reviewed".startsWith(value)) return true;
  const separator = charset === "unicode" ? " · " : " | ";
  const separatorWithoutFinalSpace = separator.slice(0, -1);
  const pendingSeparator = allowPartial && value.endsWith(separatorWithoutFinalSpace);
  if (pendingSeparator) value = value.slice(0, -separatorWithoutFinalSpace.length);
  const fields = value.split(separator);
  let previousRank = -1;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? "";
    const rank = sddTaskStateFieldRank(field);
    if (rank >= 0) {
      if (rank <= previousRank) return false;
      previousRank = rank;
      continue;
    }
    if (!allowPartial || pendingSeparator || index !== fields.length - 1) return false;
    // Before the current field, printable text can still be an unfinished task ID.
    if (previousRank < 1 && printablePayload(field)) return true;
    const count = /^([0-9]+)(.*)$/u.exec(field);
    if (count === null) return false;
    const suffix = count[2] ?? "";
    const suffixes = [" reviewed", "", " pending", " awaiting owner decision", " under final review", " blocked"];
    return suffixes.some((candidate, candidateRank) => candidateRank > previousRank && candidateRank !== 1 && candidate.startsWith(suffix));
  }
  return previousRank >= 0 && (!pendingSeparator || previousRank < 5);
}

function consumeSddTaskState(lines: readonly string[], index: number, charset: PmCharset): number | undefined {
  return readPmLogicalLine(lines, index, charset, { kind: "task-state" })?.nextIndex;
}

function consumePmLanesSection(lines: readonly string[], start: number, charset: PmCharset, allowEmptyGroups: boolean): number | undefined {
  const rail = charset === "unicode" ? "  │" : "    |";
  const topologyPrefix = `${rail} topology: `;
  let index = start;
  let hasTopology = false;
  let hasIntegration = false;
  let hasGroups = false;
  let hasCurrentTask = false;
  let lastTaskHadInlineDependency = false;
  if ((lines[index] ?? "").startsWith(topologyPrefix)) {
    const topology = (lines[index] ?? "").slice(topologyPrefix.length);
    if (!printablePayload(topology)) return undefined;
    hasTopology = true;
    index += 1;
  }
  if (lines[index] === " PM integration / dependencies") {
    if (!hasTopology) return undefined;
    hasIntegration = true;
    index += 1;
  }
  if ((lines[index] ?? "").startsWith("SDD task state  ")) {
    if (!hasIntegration) return undefined;
    const next = consumeSddTaskState(lines, index, charset);
    if (next === undefined) return undefined;
    index = next;
  }
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line === rail) return allowEmptyGroups || hasGroups ? index + 1 : undefined;
    const group = parsePmGroupRow(line, charset);
    if (group !== undefined) {
      hasGroups = true;
      hasCurrentTask = false;
      lastTaskHadInlineDependency = false;
      index += 1;
      continue;
    }
    const task = parseMembershipTask(line, charset);
    if (task !== undefined) {
      if (!hasGroups) return undefined;
      const dependencies = parseInlineDependencyList(lines, index, task.taskIdColumn);
      if (dependencies === undefined) return undefined;
      lastTaskHadInlineDependency = task.hasInlineDependency;
      hasCurrentTask = true;
      index = dependencies.nextIndex;
      continue;
    }
    if (line.startsWith("    needs ")) {
      if (!hasCurrentTask || lastTaskHadInlineDependency) return undefined;
      const detached = parseDetachedDependencyList(lines, index);
      if (detached === undefined) return undefined;
      lastTaskHadInlineDependency = true;
      index = detached.nextIndex;
      continue;
    }
    if (/^(?:  [├└]─|    \+-)/u.test(line)) return undefined;
    return undefined;
  }
  return undefined;
}
```

- [ ] **Step 5: Implement SDD state, summaries, live records, notes, and continuation ownership**

Consume SDD task-state fields in declared order with the selected ` · ` or ` | ` separators. Allow `all tasks reviewed` only by itself. Use the continuation ownership state machine below for two-space physical continuations. Admit `INTEGRATION  N/D integrated`, `PROGRESS  no work items yet`, literal `PROGRESS  lanes n/n (n/a)` summaries, numeric lane summaries, ten-space counter continuations, ten-space `? unrecognized status token(s): stale` continuations, column-zero diagnostic notes, and four-space note continuations in their owned positions. Keep summary continuations attached to their immediately preceding summary and diagnostic-note continuations attached to their note.

Every logical-line read starts closed. Only the corresponding parser may open an owner after recognizing its column-zero entry grammar. The owner is local to that one read and cannot leak into another record. Apply the transitions in this order.

| Current state and input | Transition and consumption |
| --- | --- |
| Closed and a recognized SDD task-state annotation, available/unavailable live logical record, or unavailable-reason paragraph | Open the explicitly supplied owner only if its prefix grammar matches. A reason may open only immediately after a valid unavailable header. |
| Open and a PM group row, membership row, milestone, rail, rule, summary, diagnostic note, or next reserved live-record marker | Close without advancing over that line. Return control to the PM/layout or live-record parser at that same index. Check both structural character sets so a mixed or misplaced row reaches rejection. Malformed structural prefixes also close the owner. |
| Open and exactly two U+0020 spaces followed by non-space printable payload matching the owner's continuation grammar | Join with one inserted space and remain open. Task-state text must remain a prefix of the ordered field grammar, including a wrapped field or separator. A live hash permits only its declared label and up to 64 hexadecimal digits. Headers, revisions, runs, and tasks retain their own record grammar. A reason permits printable paragraph text with no structural or reserved-record prefix. |
| Open and end of input, different indentation, an unrelated line, or a payload outside the owner's grammar | Close without consuming that line. Require the accumulated text to satisfy the complete owner grammar. The caller must parse every remaining line or reject the complete artifact. |

A completed record never grants ownership to a later orphan. A new owner requires a fresh recognized entry at the caller's current index. Keep the two-space SDD rules separate from four-space dependencies/notes and ten-space summary continuations.

Parse available `LIVE SDD` records before task IDs. Require the accepted evidence literal, revision, phase, run, task records, state hash, progress hash, optional previous-state and typed-event hashes, and final snapshot marker with exactly 64 hexadecimal characters. Join wrapped hash lines before validating length. Permit the available header to continue on an owned two-space line, including a split immediately after the exact `LIVE SDD lane` prefix, and permit the revision record `SDD revision 27 —` to continue with its phase on the owned two-space line. Parse unavailable records with one reason paragraph that remains open across owned two-space continuation text until the next valid live record or snapshot marker. Close before that reserved record and leave it unconsumed for its own parser. Use the rightmost valid task-id/status boundary, and permit terminal ` pending` only when no status-plus-dash form exists. Reject malformed reserved records instead of consuming them as task IDs or details. A malformed continuation, isolated hash, orphan note, or free text outside an explicitly owned record rejects the complete artifact.

```ts
const HASH = /^[0-9a-f]{64}$/iu;
type PmSummaryKind = "no-work" | "n-over-n" | "numeric";
interface PmLogicalLine { readonly text: string; readonly nextIndex: number }

type PmContinuationOwner =
  | { readonly kind: "task-state" }
  | { readonly kind: "unavailable-reason" }
  | { readonly kind: "live-record"; readonly record: "available-header" | "unavailable-header" | "revision" | "run" | "task" | "snapshot" }
  | { readonly kind: "live-record"; readonly record: "hash"; readonly prefix: string };
type PmContinuationState =
  | { readonly kind: "open"; readonly owner: PmContinuationOwner; readonly text: string }
  | { readonly kind: "closed"; readonly text: string };

function isPmLogicalBoundary(line: string): boolean {
  const charsets: readonly PmCharset[] = ["unicode", "ascii"];
  for (const charset of charsets) {
    if (parsePmGroupRow(line, charset) !== undefined || parsePmMilestoneRow(line, charset) !== undefined || parseMembershipTask(line, charset) !== undefined || parsePmSummary(line, charset) !== undefined) return true;
  }
  if (/^(?:  [├└]─|    \+-|  │|    \|| [✓●◐○✗?] | \[(?:x|>|~| |!|\?)\] |─{3,}|-{3,})/u.test(line)) return true;
  const payload = line.replace(/^ +/u, "");
  return /^(?:PM WORKFLOW(?: |$)|PM integration \/ dependencies$|INTEGRATION(?: |$)|PROGRESS(?: |$)|LIVE SDD(?: |$)|SDD (?:task state|revision|run)(?: |$)|(?:State|Progress|Previous state|Typed event) SHA-256(?: |$)|! )/u.test(payload);
}

function pmLogicalTextIsValid(text: string, charset: PmCharset, owner: PmContinuationOwner, allowPartial: boolean): boolean {
  if (text.startsWith(" ") || !printablePayload(text)) return false;
  if (owner.kind === "task-state") return sddTaskStateTextIsValid(text, charset, allowPartial);
  if (owner.kind === "unavailable-reason") return !isPmLogicalBoundary(text);
  const dash = charset === "unicode" ? " — " : " - ";
  if (owner.record === "hash") {
    if (allowPartial && text === owner.prefix) return true;
    if (!text.startsWith(`${owner.prefix} `)) return false;
    const value = text.slice(owner.prefix.length + 1);
    return allowPartial ? /^[0-9a-f]{1,64}$/iu.test(value) : HASH.test(value);
  }
  if (owner.record === "snapshot") return allowPartial ? /^[0-9a-f]{1,64}$/iu.test(text) : HASH.test(text);
  if (owner.record === "available-header") {
    const prefix = "LIVE SDD lane";
    if (allowPartial && (text === prefix || text === `${prefix} `)) return true;
    if (!text.startsWith(`${prefix} `)) return false;
    const laneStart = prefix.length + 1;
    const at = text.lastIndexOf(dash);
    if (at < laneStart) return allowPartial && printablePayload(text.slice(laneStart));
    const laneName = text.slice(laneStart, at);
    if (!printablePayload(laneName)) return false;
    const capture = text.slice(at + dash.length);
    return ["ACCEPTED PM EVIDENCE", "LIVE / UNCAPTURED"].some((literal) => allowPartial ? literal.startsWith(capture) : literal === capture);
  }
  if (owner.record === "unavailable-header") {
    const prefix = ["LIVE SDD UNAVAILABLE", "LIVE SDD STALE"].find((literal) => text.startsWith(literal));
    if (prefix === undefined) return false;
    const suffix = text.slice(prefix.length);
    const lanePrefix = `${dash}lane `;
    if (allowPartial && lanePrefix.startsWith(suffix)) return true;
    return suffix.startsWith(lanePrefix) && printablePayload(suffix.slice(lanePrefix.length));
  }
  if (owner.record === "revision") {
    const prefix = "SDD revision ";
    if (!text.startsWith(prefix)) return false;
    const at = text.indexOf(dash, prefix.length);
    if (at < 0) {
      const openDash = dash.slice(0, -1);
      if (allowPartial && text.endsWith(openDash)) {
        return /^[0-9]+$/u.test(text.slice(prefix.length, text.length - openDash.length));
      }
      return allowPartial && /^[0-9]+$/u.test(text.slice(prefix.length));
    }
    const revision = text.slice(prefix.length, at);
    if (!/^[0-9]+$/u.test(revision)) return false;
    const phase = text.slice(at + dash.length);
    return phase.length === 0 ? allowPartial : printablePayload(phase);
  }
  if (owner.record === "run") return (allowPartial && text === "SDD run") || (text.startsWith("SDD run ") && printablePayload(text.slice("SDD run ".length)));
  return !isPmLogicalBoundary(text) && (allowPartial || liveTaskRecordIsValid(text, dash));
}

function readPmLogicalLine(lines: readonly string[], index: number, charset: PmCharset, owner: PmContinuationOwner): PmLogicalLine | undefined {
  const first = lines[index];
  if (first === undefined || !pmLogicalTextIsValid(first, charset, owner, true)) return undefined;
  let state: PmContinuationState = { kind: "open", owner, text: first };
  let nextIndex = index + 1;
  while (state.kind === "open") {
    const continuation = lines[nextIndex];
    if (continuation === undefined || isPmLogicalBoundary(continuation)) {
      state = { kind: "closed", text: state.text };
      continue;
    }
    const payload = /^ {2}([^ ].*)$/u.exec(continuation)?.[1];
    const candidate = payload === undefined ? undefined : `${state.text} ${payload}`;
    if (candidate === undefined || !printablePayload(payload ?? "") || !pmLogicalTextIsValid(candidate, charset, state.owner, true)) {
      state = { kind: "closed", text: state.text };
      continue;
    }
    const continuedState: PmContinuationState = { kind: "open", owner: state.owner, text: candidate };
    state = continuedState;
    nextIndex += 1;
  }
  return pmLogicalTextIsValid(state.text, charset, owner, false) ? { text: state.text, nextIndex } : undefined;
}

function parsePmSummary(line: string, charset: PmCharset): PmSummaryKind | undefined {
  if (line === "PROGRESS  no work items yet") return "no-work";
  const separator = charset === "unicode" ? "  ·  " : "  |  ";
  const noTaskPrefix = `PROGRESS  lanes n/n (n/a)${separator}`;
  if (line.startsWith(noTaskPrefix) && /^[0-9]+ lane\(s\)$/u.test(line.slice(noTaskPrefix.length))) return "n-over-n";
  const numeric = /^PROGRESS  lanes ([0-9]+)\/([0-9]+) tasks \(([0-9]+)%\)(.*)$/u.exec(line);
  if (numeric === null) return undefined;
  const percentText = numeric[3];
  if (percentText === undefined || Number(percentText) > 100) return undefined;
  const tail = numeric[4];
  if (tail === undefined || !tail.startsWith(separator)) return undefined;
  const counts = tail.slice(separator.length);
  return /^[0-9]+ of [0-9]+ lane\(s\) complete$/u.test(counts) ? "numeric" : undefined;
}

function isPmCounterLine(line: string, charset: PmCharset): boolean {
  if (!line.startsWith("          ")) return false;
  const separator = charset === "unicode" ? "  ·  " : "  |  ";
  const fields = line.slice(10).split(separator);
  const names: readonly string[] = ["active", "waiting", "pending", "failed", "unknown"];
  return fields.length === names.length && fields.every((field, index) => {
    const name = names[index];
    return name !== undefined && new RegExp(`^[0-9]+ ${name}$`, "u").test(field);
  });
}

function isUnknownStatusContinuation(line: string): boolean {
  const prefix = "          ? unrecognized status token(s): ";
  if (!line.startsWith(prefix)) return false;
  const tokens = parseDependencyIds(line.slice(prefix.length));
  return tokens !== undefined;
}

function consumePmNotes(lines: readonly string[], start: number): number | undefined {
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.startsWith("! ") || !printablePayload(line.slice(2))) break;
    index += 1;
    while (index < lines.length) {
      const continuation = lines[index] ?? "";
      if (!continuation.startsWith("    ") || continuation[4] === undefined || continuation[4] === " " || !printablePayload(continuation.slice(4))) break;
      index += 1;
    }
    if (index < lines.length && (lines[index] ?? "").startsWith("   ") && !(lines[index] ?? "").startsWith("    ")) return undefined;
  }
  return index;
}

function liveTaskRecordIsValid(line: string, dash: string): boolean {
  type LiveTaskStatus = "awaiting owner decision" | "under final review" | "reviewed" | "blocked" | "current";
  const statuses: readonly LiveTaskStatus[] = ["awaiting owner decision", "under final review", "reviewed", "blocked", "current"];
  const candidates: { readonly at: number; readonly status: LiveTaskStatus; readonly delimiter: string }[] = [];
  for (const status of statuses) {
    const delimiter = ` ${status}${dash}`;
    const at = line.lastIndexOf(delimiter);
    if (at > 0) candidates.push({ at, status, delimiter });
  }
  candidates.sort((left, right) => right.at - left.at);
  for (const candidate of candidates) {
    const id = line.slice(0, candidate.at);
    const detail = line.slice(candidate.at + candidate.delimiter.length);
    if (!printablePayload(id) || !printablePayload(detail)) continue;
    if (candidate.status === "reviewed" && detail !== "integrated" && detail !== "not integrated") continue;
    return true;
  }
  return line.endsWith(" pending") && printablePayload(line.slice(0, line.length - " pending".length));
}

function consumeHashRecord(lines: readonly string[], index: number, prefix: string, charset: PmCharset): number | undefined {
  const logical = readPmLogicalLine(lines, index, charset, { kind: "live-record", record: "hash", prefix });
  if (logical === undefined || !logical.text.startsWith(`${prefix} `)) return undefined;
  return HASH.test(logical.text.slice(prefix.length + 1)) ? logical.nextIndex : undefined;
}

function consumeAvailableLiveRecord(lines: readonly string[], start: number, charset: PmCharset): number | undefined {
  const dash = charset === "unicode" ? " — " : " - ";
  const header = readPmLogicalLine(lines, start, charset, { kind: "live-record", record: "available-header" });
  if (header === undefined || !header.text.startsWith("LIVE SDD lane ")) return undefined;
  const headerDash = header.text.lastIndexOf(dash);
  if (headerDash <= "LIVE SDD lane ".length) return undefined;
  const laneName = header.text.slice("LIVE SDD lane ".length, headerDash);
  const capture = header.text.slice(headerDash + dash.length);
  if (!printablePayload(laneName) || (capture !== "ACCEPTED PM EVIDENCE" && capture !== "LIVE / UNCAPTURED")) return undefined;

  const revision = readPmLogicalLine(lines, header.nextIndex, charset, { kind: "live-record", record: "revision" });
  if (revision === undefined || !revision.text.startsWith("SDD revision ")) return undefined;
  const revisionDash = revision.text.indexOf(dash, "SDD revision ".length);
  if (revisionDash < 0 || !/^[0-9]+$/u.test(revision.text.slice("SDD revision ".length, revisionDash)) || !printablePayload(revision.text.slice(revisionDash + dash.length))) return undefined;
  const run = readPmLogicalLine(lines, revision.nextIndex, charset, { kind: "live-record", record: "run" });
  if (run === undefined || !run.text.startsWith("SDD run ") || !printablePayload(run.text.slice("SDD run ".length))) return undefined;

  let index = run.nextIndex;
  while (index < lines.length) {
    if ((lines[index] ?? "").startsWith("State SHA-256")) break;
    const task = readPmLogicalLine(lines, index, charset, { kind: "live-record", record: "task" });
    if (task === undefined) return undefined;
    if (task.text.startsWith("Progress SHA-256") || task.text.startsWith("Previous state SHA-256") || task.text.startsWith("Typed event SHA-256") || task.text.startsWith("LIVE SDD ") || task.text.startsWith("! ") || !liveTaskRecordIsValid(task.text, dash)) return undefined;
    index = task.nextIndex;
  }
  const stateNext = consumeHashRecord(lines, index, "State SHA-256", charset);
  if (stateNext === undefined) return undefined;
  const progressNext = consumeHashRecord(lines, stateNext, "Progress SHA-256", charset);
  if (progressNext === undefined) return undefined;
  index = progressNext;
  if ((lines[index] ?? "").startsWith("Previous state SHA-256")) {
    const previousNext = consumeHashRecord(lines, index, "Previous state SHA-256", charset);
    if (previousNext === undefined) return undefined;
    index = previousNext;
  }
  if ((lines[index] ?? "").startsWith("Typed event SHA-256")) {
    const typedNext = consumeHashRecord(lines, index, "Typed event SHA-256", charset);
    if (typedNext === undefined) return undefined;
    index = typedNext;
  }
  return index;
}

function consumeUnavailableLiveRecord(lines: readonly string[], start: number, charset: PmCharset): number | undefined {
  const dash = charset === "unicode" ? " — " : " - ";
  const header = readPmLogicalLine(lines, start, charset, { kind: "live-record", record: "unavailable-header" });
  if (header === undefined) return undefined;
  const unavailablePrefix = "LIVE SDD UNAVAILABLE";
  const stalePrefix = "LIVE SDD STALE";
  const prefix = header.text.startsWith(unavailablePrefix) ? unavailablePrefix : header.text.startsWith(stalePrefix) ? stalePrefix : "";
  if (prefix === "") return undefined;
  const separator = header.text.slice(prefix.length, prefix.length + dash.length);
  if (separator !== dash || !header.text.startsWith(`${dash}lane `, prefix.length)) return undefined;
  const lane = header.text.slice(prefix.length + dash.length + "lane ".length);
  if (!printablePayload(lane)) return undefined;
  let index = header.nextIndex;
  if (index < lines.length && !isPmLogicalBoundary(lines[index] ?? "")) {
    const reason = readPmLogicalLine(lines, index, charset, { kind: "unavailable-reason" });
    if (reason === undefined) return undefined;
    index = reason.nextIndex;
  }
  return index;
}

function consumeLiveSection(lines: readonly string[], start: number, charset: PmCharset): number | undefined {
  let index = start;
  let recordCount = 0;
  while ((lines[index] ?? "").startsWith("LIVE SDD ") && (lines[index] ?? "") !== "LIVE SDD SNAPSHOT SHA-256") {
    const liveRecord = lines[index] ?? "";
    const next = liveRecord === "LIVE SDD lane" || liveRecord.startsWith("LIVE SDD lane ")
      ? consumeAvailableLiveRecord(lines, index, charset)
      : consumeUnavailableLiveRecord(lines, index, charset);
    if (next === undefined) return undefined;
    index = next;
    recordCount += 1;
  }
  if (recordCount === 0 || lines[index] !== "LIVE SDD SNAPSHOT SHA-256") return undefined;
  const snapshot = readPmLogicalLine(lines, index + 1, charset, { kind: "live-record", record: "snapshot" });
  if (snapshot === undefined || !HASH.test(snapshot.text)) return undefined;
  return snapshot.nextIndex;
}

function consumePmTail(lines: readonly string[], start: number, charset: PmCharset): boolean {
  let index = start;
  if (/^INTEGRATION  [0-9]+\/[0-9]+ integrated$/u.test(lines[index] ?? "")) index += 1;
  const summary = parsePmSummary(lines[index] ?? "", charset);
  if (summary !== undefined) index += 1;
  if ((lines[index] ?? "").startsWith("          ?")) {
    if (summary === undefined || !isUnknownStatusContinuation(lines[index] ?? "")) return false;
    index += 1;
  } else if ((lines[index] ?? "").startsWith("          ")) {
    if (summary !== "numeric" || !isPmCounterLine(lines[index] ?? "", charset)) return false;
    index += 1;
    if ((lines[index] ?? "").startsWith("          ?")) {
      if (!isUnknownStatusContinuation(lines[index] ?? "")) return false;
      index += 1;
    }
  }
  if (index < lines.length && (lines[index] ?? "").startsWith("! ")) {
    if (summary === undefined) return false;
    const notesEnd = consumePmNotes(lines, index);
    if (notesEnd === undefined) return false;
    index = notesEnd;
  }
  if (index < lines.length && (lines[index] ?? "").startsWith("LIVE SDD ")) {
    const liveEnd = consumeLiveSection(lines, index, charset);
    if (liveEnd === undefined) return false;
    index = liveEnd;
    if (index < lines.length && (lines[index] ?? "").startsWith("! ")) {
      const notesEnd = consumePmNotes(lines, index);
      if (notesEnd === undefined) return false;
      index = notesEnd;
    }
  }
  return index === lines.length;
}

function classifyPmBlock(lines: readonly string[]): boolean {
  const first = lines[0];
  if (first === undefined) return false;
  const header = parsePmHeader(first);
  if (header === undefined) return false;
  if (lines.includes(" PM integration / dependencies") && !lines.some((line) => line.startsWith("LIVE SDD "))) return false;
  const charset = inferPmCharset(lines, header);
  if (charset === undefined) return false;
  const layout = consumeMilestoneLayout(lines, charset);
  return layout !== undefined && consumePmTail(lines, layout.next, charset);
}
```

Add these exact summary and live-record execution cases. They require literal lowercase `n/n`, reject `0/0` in the no-task position, accept all six immediate unknown-status continuations, reject every pinned indentation/ownership negative, validate wrapped hashes and unavailable reasons, and keep the complete PM-SDD snapshots ready.

```ts
it.each(N_OVER_N_FIXTURES)("accepts the exact n/n no-task summary in $id", async ({ text, expected }) => {
  expect(expected).toBe("ready");
  expect((await resolveText(text)).status).toBe("ready");
});

it.each(ZERO_OVER_ZERO_FIXTURES)("rejects numeric zero-over-zero in the no-task position for $id", async ({ text, expected }) => {
  expect(expected).toBe("empty");
  expect((await resolveText(text)).status).toBe("empty");
});

it.each(UNKNOWN_STATUS_FIXTURES)("accepts an immediately owned unknown-status continuation in $id", async ({ text, expected }) => {
  expect(expected).toBe("ready");
  expect((await resolveText(text)).status).toBe("ready");
});

it.each(UNKNOWN_STATUS_NEGATIVE_FIXTURES)("rejects a wrongly indented or orphaned unknown-status continuation in $id", async ({ text, expected }) => {
  expect(expected).toBe("empty");
  expect((await resolveText(text)).status).toBe("empty");
});

it.each(PM_SDD_FIXTURES)("accepts complete live records, wrapped hashes, and unavailable reasons in $id", async ({ text, expected }) => {
  expect(expected).toBe("ready");
  expect((await resolveText(text)).status).toBe("ready");
});

it.each([
  ["PM-SDD-U", PM_SDD_U],
  ["PM-SDD-A", PM_SDD_A],
] satisfies readonly (readonly [string, string])[])("keeps the SDD annotation separate from subsequent PM group rows in %s", async (_id, text) => {
  const result = await resolveText(text);
  expect(result.status).toBe("ready");
  expect(result.text).toBe(text);
});

it.each([
  ["short wrapped hash", PM_SDD_U.replace(`  ${"2".repeat(64)}`, `  ${"2".repeat(63)}`)],
  ["three-space hash continuation", PM_SDD_U.replace(`\n  ${"2".repeat(64)}`, `\n   ${"2".repeat(64)}`)],
  ["three-space unavailable-reason continuation", PM_SDD_U.replace("\n  changed during the authoritative snapshot check.", "\n   changed during the authoritative snapshot check.")],
] satisfies readonly (readonly [string, string])[])("rejects malformed live-record ownership for %s", async (_name, text) => {
  expect((await resolveText(text)).status).toBe("empty");
});
```

Keep these variants local to `linkedGraph.test.ts`. They leave all 83 pinned fixture strings and hashes unchanged. The group-row negative inserts a two-space task-state fragment after a valid group row. That row closes the annotation owner, so the fragment is an orphan. The other group negatives place a valid group inside a hash or unavailable reason, where the PM tail cannot admit it.

```ts
interface PmSddContinuationCase { readonly name: string; readonly text: string; readonly expected: "ready" | "empty" }
const pmSddContinuationCases: PmSddContinuationCase[] = PM_SDD_FIXTURES.flatMap(({ id, text }): PmSddContinuationCase[] => {
  const charset = id === "PM-SDD-U" ? "unicode" : "ascii";
  const separator = charset === "unicode" ? " · " : " | ";
  const dash = charset === "unicode" ? " — " : " - ";
  const annotation = text.split("\n").find((line) => line.startsWith("SDD task state  "));
  const group = text.split("\n").find((line) => line.includes("lane review-lane 0/3"));
  const reason = charset === "unicode" ? "  changed during the authoritative snapshot check." : "  files changed during the authoritative snapshot check.";
  const liveHeader = charset === "unicode"
    ? "LIVE SDD lane review-lane — ACCEPTED PM EVIDENCE"
    : "LIVE SDD lane review-lane - ACCEPTED PM EVIDENCE";
  const revisionRecord = charset === "unicode"
    ? "SDD revision 27 — FINAL_REVIEW_PENDING"
    : "SDD revision 27 - FINAL_REVIEW_PENDING";
  if (annotation === undefined || group === undefined || !text.includes(reason)) throw new Error(`Missing complete ${id} ownership fixture`);
  const replaceExact: (from: string, to: string) => string = (from, to) => {
    const at = text.indexOf(from);
    if (at < 0 || text.indexOf(from, at + from.length) >= 0) throw new Error(`Expected one ${id} replacement target`);
    return text.slice(0, at) + to + text.slice(at + from.length);
  };
  const hash = "2".repeat(64);
  const wrappedAnnotation = `SDD task state  1 reviewed${separator.slice(0, -1)}\n  SHORT-TASK current${separator.slice(0, -1)}\n  1 pending${separator}1 under\n  final review`;
  const wrappedHeader = `LIVE SDD lane\n  review-lane${dash}ACCEPTED PM EVIDENCE`;
  const wrappedRevision = charset === "unicode"
    ? "SDD revision 27 —\n  FINAL_REVIEW_PENDING"
    : "SDD revision 27 -\n  FINAL_REVIEW_PENDING";
  const staleRecord = charset === "unicode"
    ? "LIVE SDD STALE — lane stale-lane\n  state changed during revalidation\nLIVE SDD SNAPSHOT SHA-256"
    : "LIVE SDD STALE - lane stale-lane\n  state changed during revalidation\nLIVE SDD SNAPSHOT SHA-256";
  return [
    { name: `${id} wrapped task-state fields and separators`, text: replaceExact(annotation, wrappedAnnotation), expected: "ready" },
    { name: `${id} wrapped available evidence literal`, text: replaceExact("ACCEPTED PM EVIDENCE", "ACCEPTED PM\n  EVIDENCE"), expected: "ready" },
    { name: `${id} wrapped LIVE SDD lane header`, text: replaceExact(liveHeader, wrappedHeader), expected: "ready" },
    { name: `${id} wrapped SDD revision phase`, text: replaceExact(revisionRecord, wrappedRevision), expected: "ready" },
    { name: `${id} unavailable reason keeps owned continuation text`, text: replaceExact(reason, `${reason}\n  while the second pinned file was being checked.`), expected: "ready" },
    { name: `${id} unavailable reason stops before the next reserved record`, text: replaceExact("LIVE SDD SNAPSHOT SHA-256", staleRecord), expected: "ready" },
    { name: `${id} orphan two-space LIVE SDD header continuation`, text: replaceExact(liveHeader, `  review-lane${dash}ACCEPTED PM EVIDENCE\n${liveHeader}`), expected: "empty" },
    { name: `${id} orphan task-state continuation after group row`, text: replaceExact(group, `${group}\n  1 pending`), expected: "empty" },
    { name: `${id} group row interrupts required hash continuation`, text: replaceExact(`Progress SHA-256\n  ${hash}`, `Progress SHA-256\n${group}\n  ${hash}`), expected: "empty" },
    { name: `${id} group row interrupts unavailable reason`, text: replaceExact(reason, group), expected: "empty" },
    { name: `${id} malformed group cannot continue task-state annotation`, text: replaceExact(group, group.replace("0/3", "n/a")), expected: "empty" },
    { name: `${id} unrelated two-space annotation payload`, text: replaceExact(annotation, `${annotation}\n  arbitrary unrelated payload`), expected: "empty" },
    { name: `${id} three-space task-state continuation`, text: replaceExact(annotation, wrappedAnnotation.replace("\n  SHORT-TASK", "\n   SHORT-TASK")), expected: "empty" },
    { name: `${id} hash-shaped orphan after snapshot`, text: replaceExact("514bd8c79dd506858244ddbb2294ef7fe3c114bc80cd2d0ac1fa8c5402c29ecf", `514bd8c79dd506858244ddbb2294ef7fe3c114bc80cd2d0ac1fa8c5402c29ecf\n  ${hash}`), expected: "empty" },
    { name: `${id} complete-artifact source suffix`, text: `${text}print("progress")\n`, expected: "empty" },
  ];
});

it.each(pmSddContinuationCases)("enforces continuation ownership for $name", async ({ text, expected }) => {
  const result = await resolveText(text);
  expect(result.status).toBe(expected);
  if (expected === "ready") expect(result.text).toBe(text);
  else expect(result).toEqual({ status: "empty" });
});
```

- [ ] **Step 6: Verify PM scope and the complete fixture matrix**

Run the PM resolver and compile checks after the PM parser edit. Do not remove or change the temporary `graphSignals(text: string): number` adapter or signal-count cache declaration in this task. The focused resolver matrix exercises every PM and negative fixture through uncached resolution, a cold cache, and a warm cache. It also asserts complete original text for every ready fixture. Typecheck the edited production resolver and owned test module, then lint both paths.

```bash
set -euo pipefail
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm run typecheck
npx eslint pi-webui-plugins/session-graph/graphResolver.ts pi-webui-plugins/session-graph/linkedGraph.test.ts
```

For `LONG-PM-A`, encode the complete literal with `new TextEncoder().encode(LONG_PM_A)`, set `prefixBytes = encoded.subarray(0, 8192)`, and assert `new TextDecoder("utf-8", { fatal: true }).decode(prefixBytes) === LONG_PM_A.slice(0, 8192)`. The fake probe returns exactly `{ ok: true, link, text: LONG_PM_A.slice(0, 8192), bytes: 8193, truncated: true, mediaType: "text/plain" }`. The full read returns the complete `LONG_PM_A` artifact with UTF-8 size greater than 8,192. Assert the literal result status is `ready` and `result.text === LONG_PM_A`.

For `LONG-PM-U`, encode the complete literal and decode exactly `encoded.subarray(0, 8192)` with fatal UTF-8 and `ignoreBOM: true`. Its first 1,906 bytes are the pinned PM-U snapshot and all remaining prefix bytes are the literal ASCII diagnostic notes. Return the exact decoded prefix from a successful probe with `bytes: 8193`, `truncated: true`, and `mediaType: "text/plain"`. Return the entire `LONG_PM_U` from the full read, assert its UTF-8 size is 14,306, and assert literal `status: "ready"` with `result.text === LONG_PM_U`.

Repeat the full-read authority regression added in Step 1 after the PM parser passes. Its literal result remains `{ status: "empty" }`.

Also assert an ordinary probe prefix `PIPES` followed by a complete `BUILD_U` read returns the literal status `ready` and exact `BUILD_U` text.

Run this mechanism-falsifying control after the PM parser passes. It tests the same public-resolver rejection assertion against the current module and an in-memory mutation of its one classification input. First it proves the exact 8,192-byte prefix itself is admitted when supplied as a complete read. The mutation classifies `probeResult.text` in place of `artifact.text` and must make the rejection assertion fail specifically with an actual `ready` result. The protected assertion passes again afterward. No source or test file is rewritten by this control, and a collection or import failure cannot count as the required assertion failure.

```bash
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import ts from "typescript";
const load = (text) => import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(text)).toString("base64"));
const source = readFileSync("pi-webui-plugins/session-graph/graphResolver.ts", "utf8");
const fixtures = await load(readFileSync("pi-webui-plugins/session-graph/graphFixtures.testSupport.ts", "utf8"));
const prefix = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(new TextEncoder().encode(fixtures.LONG_PM_U).subarray(0, 8192));
assert.equal(Buffer.byteLength(prefix), 8192);
const link = { id: "file\u0000/tmp/complete-pm-authority", target: "/tmp/complete-pm-authority", kind: "file", occurrences: 1, firstOrdinal: { message: 1, part: 0, match: 0 }, lastOrdinal: { message: 1, part: 0, match: 0 }, sessionId: "session-1", branchEpoch: 1, source: { kind: "assistant" } };
const snapshot = { status: "ready", machineId: "local", sessionId: "session-1", sessionCwd: "/repo", messageCount: 1, branchEpoch: 1, revision: 1, links: [link], truncated: false };
async function run(resolve, text) {
  let reads = 0;
  const result = await resolve(snapshot,
    async () => ({ ok: true, link, text: prefix, bytes: 8193, truncated: true, mediaType: "text/plain" }),
    async () => { reads += 1; return { ok: true, link, text, size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), fetchedAt: "2026-12-27T00:00:00.000Z" }; });
  assert.equal(reads, 1);
  return result;
}
async function rejection(resolve) {
  assert.deepEqual(await run(resolve, fixtures.SOURCE_STRING), { status: "empty" }, "complete-read rejection");
}
const current = await load(source);
assert.equal((await run(current.resolveLatestGraph, prefix)).status, "ready");
await rejection(current.resolveLatestGraph);
const parsed = ts.createSourceFile("graphResolver.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const signalCalls = [];
const visit = (node) => {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "graphSignals") signalCalls.push(node);
  ts.forEachChild(node, visit);
};
visit(parsed);
assert.equal(signalCalls.length, 1);
const signalCall = signalCalls[0];
assert.ok(signalCall !== undefined);
const signalArgument = signalCall.arguments[0];
assert.ok(signalArgument !== undefined && ts.isPropertyAccessExpression(signalArgument));
assert.ok(ts.isIdentifier(signalArgument.expression) && signalArgument.expression.text === "artifact");
assert.equal(signalArgument.name.text, "text");
const callStart = signalCall.getStart(parsed);
const mutatedSource = source.slice(0, callStart) + "graphSignals(probeResult.text)" + source.slice(signalCall.end);
const mutated = await load(mutatedSource);
await assert.rejects(() => rejection(mutated.resolveLatestGraph), (error) => error.code === "ERR_ASSERTION" && error.actual?.status === "ready" && error.expected?.status === "empty");
await rejection(current.resolveLatestGraph);
console.log("Complete-read control PASS, probe-only mutation failed the rejection assertion, protected replay PASS");
NODE
```

Add this fail-fast AST helper and its two test forms to `linkedGraph.test.ts`, with `import assert from "node:assert/strict"`, `import { readFileSync } from "node:fs"`, and `import ts from "typescript"` at the top of that test file. It walks every nested call, construction, property access, element access, import, and public declaration. Its in-memory TypeScript binding check rejects undeclared runtime bridges and aliases of forbidden roots. The sole admitted module reference is the exact existing type-only plugin API inventory. Each negative control is parsed and inspected without execution, fails the same gate as production, and is bracketed by passing baseline checks. No production export is added for inspection. Preserve native `RegExp.exec` calls only when the receiver is proven to originate from a regex literal or `new RegExp`; child-process `exec` remains forbidden.

```ts
function assertResolverScope(sourceText: string, decisionName: "graphSignals" | "classifyCompleteArtifact" = "graphSignals"): void {
  const fileName = "/graphResolver.ts";
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => name === fileName ? source : undefined,
    getDefaultLibFileName: () => "",
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    fileExists: (name) => name === fileName,
    readFile: (name) => name === fileName ? sourceText : undefined,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram([fileName], { noLib: true, noResolve: true }, host);
  const checker = program.getTypeChecker();
  assert.equal(program.getSyntacticDiagnostics(source).length, 0, "Scope input must parse");
  const imports: ts.ImportDeclaration[] = [];
  const publicExports: string[] = [];
  const decisionCalls: ts.CallExpression[] = [];
  const forbiddenRoots = new Set([
    "process", "Deno", "Bun", "global", "globalThis", "window", "document", "navigator", "Reflect",
    "self", "location", "top", "parent", "frames", "opener", "localStorage", "sessionStorage", "indexedDB",
    "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "Function", "eval",
    "require", "module", "exports",
  ]);
  const forbiddenMembers = new Set([
    ...forbiddenRoots,
    "constructor", "__proto__", "prototype", "getPrototypeOf", "setPrototypeOf", "getOwnPropertyDescriptor",
    "getOwnPropertyDescriptors", "defineProperty", "defineProperties",
    "readFile", "readFileSync", "writeFile", "writeFileSync", "appendFile", "appendFileSync",
    "open", "openSync", "readdir", "readdirSync", "stat", "statSync", "lstat", "lstatSync",
    "access", "accessSync", "mkdir", "mkdirSync", "rm", "rmSync", "unlink", "unlinkSync",
    "createReadStream", "createWriteStream", "watch", "watchFile",
    "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork",
    "getSession", "lookupSession", "loadSession", "readSession", "getEnvironment", "loadEnvironment",
    "readPmState", "loadPmState", "validateProtocol", "validatePmProtocol", "render", "renderGraph", "renderPmGraph",
  ]);
  const safeGlobals = new Set([
    "undefined", "Infinity", "NaN", "Array", "Boolean", "Error", "JSON", "Map", "Math", "Number",
    "Object", "Promise", "RegExp", "Set", "String",
  ]);
  const orchestration = new Set(["resolveLatestGraph", "createCachedGraphResolver", "resolveGraph"]);
  function inTypePosition(node: ts.Node): boolean {
    for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
      if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) return true;
      if (ts.isExpression(current) || ts.isStatement(current)) return false;
    }
    return false;
  }
  function isValueReference(node: ts.Identifier): boolean {
    if (inTypePosition(node)) return false;
    const owner = node.parent;
    if ((ts.isPropertyAccessExpression(owner) && owner.name === node)
      || (ts.isPropertyAssignment(owner) && owner.name === node)
      || (ts.isBindingElement(owner) && (owner.name === node || owner.propertyName === node))
      || ((ts.isVariableDeclaration(owner) || ts.isParameter(owner) || ts.isFunctionDeclaration(owner)
        || ts.isFunctionExpression(owner) || ts.isClassDeclaration(owner) || ts.isMethodDeclaration(owner)) && owner.name === node)
      || ((ts.isBreakStatement(owner) || ts.isContinueStatement(owner) || ts.isLabeledStatement(owner)) && owner.label === node)) return false;
    return true;
  }
  function topLevelFunction(node: ts.Node): string | undefined {
    for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
      if (ts.isFunctionDeclaration(current) && ts.isSourceFile(current.parent)) return current.name?.text;
    }
    return undefined;
  }
  function staticString(node: ts.Expression): string | undefined {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return staticString(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = staticString(node.left);
      const right = staticString(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    return undefined;
  }
  function memberName(node: ts.Expression): string | undefined {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node) && node.argumentExpression !== undefined) return staticString(node.argumentExpression);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return memberName(node.expression);
    return undefined;
  }
  function isRegExpReceiver(node: ts.Expression, depth = 0): boolean {
    if (depth > 8) return false;
    if (ts.isRegularExpressionLiteral(node)) return true;
    if (ts.isNewExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === "RegExp";
    if (ts.isConditionalExpression(node)) return isRegExpReceiver(node.whenTrue, depth + 1) && isRegExpReceiver(node.whenFalse, depth + 1);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return isRegExpReceiver(node.expression, depth + 1);
    if (!ts.isIdentifier(node)) return false;
    const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
    return declarations.some((declaration) => ts.isVariableDeclaration(declaration)
      && ts.isVariableDeclarationList(declaration.parent)
      && (declaration.parent.flags & ts.NodeFlags.Const) !== 0
      && declaration.initializer !== undefined
      && isRegExpReceiver(declaration.initializer, depth + 1));
  }
  function permittedRegexExec(node: ts.Expression): boolean {
    return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && memberName(node) === "exec" && isRegExpReceiver(node.expression);
  }
  const visit = (node: ts.Node): void => {
    assert.equal(ts.isImportEqualsDeclaration(node), false, "Forbidden import-equals");
    assert.equal(ts.isImportTypeNode(node), false, "Forbidden import-type module access");
    assert.equal(ts.isExportDeclaration(node), false, "Forbidden re-export");
    assert.equal(ts.isExportAssignment(node), false, "Forbidden export assignment");
    assert.equal(ts.isModuleDeclaration(node), false, "Forbidden namespace or ambient module");
    assert.notEqual(node.kind, ts.SyntaxKind.ThisKeyword, "Forbidden reflective this access");
    assert.equal(ts.isMetaProperty(node), false, "Forbidden runtime meta-property");
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    assert.equal(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) ?? false, false, "Forbidden ambient declaration");
    assert.equal(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) ?? false, false, "Forbidden default export");
    if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true) {
      assert.ok(ts.isTypeAliasDeclaration(node) || ts.isFunctionDeclaration(node), "Unexpected public declaration kind");
      assert.ok(node.name !== undefined && ts.isSourceFile(node.parent), "Forbidden anonymous or nested public declaration");
      if (ts.isTypeAliasDeclaration(node)) assert.equal(node.type.getText(source), "PluginSessionGraphResolution", "Public alias changed");
      publicExports.push(`${ts.isTypeAliasDeclaration(node) ? "type" : "function"}:${node.name.text}`);
    }
    if (ts.isImportDeclaration(node)) {
      imports.push(node);
      return;
    }
    if (ts.isIdentifier(node) && !inTypePosition(node)) {
      const regexExecName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && permittedRegexExec(node.parent);
      assert.equal(forbiddenMembers.has(node.text) && !regexExecName, false, `Forbidden runtime identifier ${node.text}`);
      if (isValueReference(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
        assert.ok(safeGlobals.has(node.text) || (symbol?.declarations?.length ?? 0) > 0, `Forbidden ambient runtime reference ${node.text}`);
        if (orchestration.has(node.text)) {
          assert.ok(orchestration.has(topLevelFunction(node) ?? ""), `Forbidden classifier access to resolver orchestration ${node.text}`);
        }
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = memberName(node);
      if (name !== undefined) assert.equal(forbiddenMembers.has(name) && !permittedRegexExec(node), false, `Forbidden runtime member ${name}`);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      assert.notEqual(node.expression.kind, ts.SyntaxKind.ImportKeyword, "Forbidden dynamic import");
      const name = memberName(node.expression);
      if (name !== undefined) assert.equal(forbiddenMembers.has(name) && !permittedRegexExec(node.expression), false, `Forbidden integration call or construction ${name} in ${node.expression.getText(source)}`);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === decisionName) decisionCalls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.equal(imports.length, 1, "Only the existing type import is admitted");
  const declaration = imports[0];
  assert.ok(declaration !== undefined && ts.isStringLiteral(declaration.moduleSpecifier));
  assert.equal(declaration.moduleSpecifier.text, "@hyperdreamer/pi-webui/plugin-api", "Forbidden runtime module import");
  const clause = declaration.importClause;
  assert.ok(clause !== undefined && clause.isTypeOnly && clause.name === undefined, "Forbidden value import");
  assert.ok(clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings));
  for (const item of clause.namedBindings.elements) assert.equal(item.propertyName, undefined, "Import aliases are forbidden");
  assert.deepEqual(clause.namedBindings.elements.map((item) => item.name.text).sort(), [
    "PluginSessionArtifactErrorCode", "PluginSessionArtifactResult", "PluginSessionGraphResolution",
    "PluginSessionLink", "PluginSessionLinkSnapshot", "PluginSessionLinks", "PluginSessionProbeOptions", "PluginSessionProbeResult",
  ].sort());
  assert.deepEqual(publicExports.sort(), ["function:createCachedGraphResolver", "function:resolveLatestGraph", "type:GraphResolution"]);
  assert.equal(decisionCalls.length, 1);
  const argument = decisionCalls[0]?.arguments[0];
  assert.ok(argument !== undefined && ts.isPropertyAccessExpression(argument));
  assert.equal(argument.name.text, "text");
  assert.ok(ts.isIdentifier(argument.expression) && argument.expression.text === "artifact");
  const classifier = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "classifyCompleteArtifact");
  assert.ok(classifier !== undefined && ts.isFunctionDeclaration(classifier));
  assert.equal(classifier.parameters.length, 1);
  assert.equal(classifier.parameters[0]?.name.getText(source), "text");
  assert.equal(classifier.parameters[0]?.type?.kind, ts.SyntaxKind.StringKeyword);
  assert.equal(classifier.type?.kind, ts.SyntaxKind.BooleanKeyword);
}

const RUNTIME_INTEGRATION_CONTROLS: readonly (readonly [string, string])[] = [
  ["static runtime module import", 'import { readFileSync as load } from "node:fs"; void load;'],
  ["runtime plugin API import", 'import * as pluginRuntime from "@hyperdreamer/pi-webui/plugin-api"; void pluginRuntime;'],
  ["import-equals require", 'import fs = require("node:fs"); void fs;'],
  ["import-type module access", 'type Runtime = typeof import("node:fs");'],
  ["require runtime module", 'require("node:fs");'],
  ["aliased require", 'const loadRuntime = require; loadRuntime("node:child_process");'],
  ["dynamic runtime import", 'void import("node:fs/promises");'],
  ["nested dynamic import", 'async function hiddenImport() { return await import("node:child_process"); }'],
  ["WebSocket call", 'WebSocket("ws://example.test");'],
  ["WebSocket construction", 'new WebSocket("ws://example.test");'],
  ["aliased WebSocket construction", 'const Socket = WebSocket; new Socket("ws://example.test");'],
  ["XMLHttpRequest call", 'XMLHttpRequest();'],
  ["XMLHttpRequest construction", 'new XMLHttpRequest();'],
  ["EventSource call", 'EventSource("https://example.test");'],
  ["EventSource construction", 'new EventSource("https://example.test");'],
  ["Function call", 'Function("return 1")();'],
  ["Function construction", 'new Function("return 1")();'],
  ["aliased Function", 'const execute = Function; execute("return 1")();'],
  ["eval call", 'eval("1");'],
  ["indirect eval", '(0, eval)("1");'],
  ["aliased eval", 'const execute = eval; execute("1");'],
  ["fetch call", 'void fetch("https://example.test");'],
  ["fetch construction", 'new fetch("https://example.test");'],
  ["aliased fetch", 'const request = fetch; void request("https://example.test");'],
  ["filesystem API call", 'readFileSync("/tmp/pm-state");'],
  ["filesystem member call", 'fs.promises.readFile("/tmp/pm-state");'],
  ["aliased filesystem member", 'const load = fs["readFileSync"]; load("/tmp/pm-state");'],
  ["filesystem stream construction", 'new filesystem.ReadStream("/tmp/pm-state");'],
  ["child-process API call", 'execFile("pm", []);'],
  ["child-process exec call", 'exec("pm");'],
  ["child-process computed exec call", 'const shell = { exec: () => 0 }; shell["exec"]("pm");'],
  ["child-process member call", 'childProcess.spawn("pm", []);'],
  ["aliased child-process member", 'const launch = childProcess["fork"]; launch("pm");'],
  ["environment access", 'void process.env;'],
  ["aliased environment access", 'const environment = process; void environment["env"];'],
  ["environment API call", 'getEnvironment();'],
  ["session API call", 'lookupSession("session-1");'],
  ["session member call", 'sessionApi.getSession("session-1");'],
  ["aliased session API", 'const lookup = sessionApi["loadSession"]; lookup("session-1");'],
  ["PM package import", 'import * as pm from "@pi/project-manager"; void pm;'],
  ["PM package require", 'require("@pi/project-manager");'],
  ["PM package dynamic import", 'void import("@pi/project-manager");'],
  ["PM protocol call", 'validatePmProtocol({});'],
  ["PM protocol construction", 'new PmProtocol();'],
  ["PM renderer member call", 'pmRenderer.renderPmGraph({});'],
  ["PM state call", 'loadPmState();'],
  ["globalThis member access", 'globalThis.fetch("https://example.test");'],
  ["aliased globalThis", 'const root = globalThis; root["fetch"]("https://example.test");'],
  ["globalThis computed access", 'new globalThis["WebSocket"]("ws://example.test");'],
  ["window member access", 'window.fetch("https://example.test");'],
  ["aliased window", 'const root = window; new root["XMLHttpRequest"]();'],
  ["document member access", 'document.createElement("script");'],
  ["aliased document", 'const root = document; root["write"]("<script></script>");'],
  ["navigator member access", 'navigator.sendBeacon("https://example.test");'],
  ["aliased navigator", 'const root = navigator; root["sendBeacon"]("https://example.test");'],
  ["Reflect member access", 'Reflect.get({}, "fetch");'],
  ["aliased Reflect", 'const reflection = Reflect; reflection["get"]({}, "fetch");'],
  ["reflective global this", '(function () { return this; })();'],
  ["constructor escape", '({}).constructor.constructor("return globalThis")();'],
  ["computed constructor escape", '({})["con" + "structor"]("return globalThis")();'],
  ["runtime import meta", 'void import.meta.env;'],
  ["undeclared runtime bridge", 'runtimeBridge.connect();'],
  ["ambient runtime bridge", 'declare const runtimeBridge: { connect(): void }; runtimeBridge.connect();'],
  ["classifier orchestration reference", 'function hiddenClassifier() { return resolveLatestGraph; }'],
  ["extra public function", 'export function classifyPublic(text: string): boolean { return text.length > 0; }'],
  ["extra public value", 'export const runtimeIntegration = 1;'],
  ["extra public class", 'export class RuntimeIntegration {}'],
  ["extra public type", 'export type RuntimeIntegration = string;'],
  ["re-export", 'export { resolveLatestGraph as exposedResolver };'],
  ["default export", 'export default function exposedResolver() {}'],
];

it("keeps the resolver private and free of runtime integrations", () => {
  assertResolverScope(readFileSync(new URL("./graphResolver.ts", import.meta.url), "utf8"));
});

it.each(RUNTIME_INTEGRATION_CONTROLS)("rejects the classifier scope negative control for %s", (_name, addition) => {
  const source = readFileSync(new URL("./graphResolver.ts", import.meta.url), "utf8");
  assertResolverScope(source);
  const mutated = `${source}\n${addition}\n`;
  const parsed = ts.createSourceFile("scope-negative.ts", mutated, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(ts.transpileModule(mutated, { compilerOptions: { target: ts.ScriptTarget.ESNext }, reportDiagnostics: true }).diagnostics?.length ?? 0, 0);
  assert.ok(parsed.statements.length > 0);
  assert.throws(() => assertResolverScope(mutated), { code: "ERR_ASSERTION" });
  assertResolverScope(source);
});
```

Run the baseline and all 70 negative controls explicitly with `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts -t "keeps the resolver private and free of runtime integrations|rejects the classifier scope negative control"`. An assertion failure is a gate failure. It cannot be reported as a skipped check. Compare `src/plugin-api.ts`, `src/client/src/plugins/types.ts`, and `plugin-api.d.ts` to the commit in the Task 1 base stamp with this exact command before the task commit. Retain the final base comparison in Task 8.

```bash
set -euo pipefail
IFS= read -r BASE_SHA < /tmp/pi-webui-progress-graph-content-detection.base
test -n "$BASE_SHA"
git cat-file -e "$BASE_SHA^{commit}"
git diff --exit-code "$BASE_SHA" -- src/plugin-api.ts src/client/src/plugins/types.ts plugin-api.d.ts
```

Run `npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts` and `npm run typecheck` again. Both must pass before committing the PM grammar.

- [ ] **Step 7: Commit the PM compatibility grammar**

```bash
git add pi-webui-plugins/session-graph/graphResolver.ts pi-webui-plugins/session-graph/linkedGraph.test.ts
git commit -m "fix(session-graph): recognize complete PM graph snapshots"
```

## Task 4: Preserve resolver traversal, budgets, verification, cache, and bypass semantics

**Implementer tier:** Advanced

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 4 implementer exclusively owns `pi-webui-plugins/session-graph/graphResolver.ts`, `pi-webui-plugins/session-graph/linkedGraph.test.ts`, `src/client/src/controllers/sessionGraphAvailabilityController.ts`, `src/client/src/controllers/sessionGraphAvailabilityController.test.ts`, and `src/client/src/controllers/sessionLinksController.test.ts`. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 3.

**Files:**

- Modify: `pi-webui-plugins/session-graph/graphResolver.ts:24-177`
- Modify: `pi-webui-plugins/session-graph/linkedGraph.test.ts:361-749`
- Modify: `src/client/src/controllers/sessionGraphAvailabilityController.ts:98-276,397`
- Modify: `src/client/src/controllers/sessionGraphAvailabilityController.test.ts:1-570`
- Modify: `src/client/src/controllers/sessionLinksController.test.ts:240-291`

**Interfaces:**

- Consumes: module-private `classifyCompleteArtifact(text: string): boolean` from Task 2, module-private `classifyPmBlock(lines: readonly string[]): boolean` from Task 3, and `GraphResolution = PluginSessionGraphResolution`.
- Consumes: `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>`.
- Consumes: `createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph`, with the incoming private Task 3 declaration `interface ClassificationOptions { cache: Map<string, { text: string; signals: number }>; isCurrent: () => boolean; bypassCache?: boolean }` and `graphSignals(text: string): number` compatibility wrapper.
- Consumes: `GraphFixture = { readonly id: string; readonly expected: "ready" | "empty"; readonly text: string }`, `ALL_GRAPH_FIXTURES: readonly GraphFixture[]`, `BUILD_U: string`, `SOURCE_STRING: string`, and `PIPES: string` from `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts`.
- Produces: private `interface ClassificationCacheEntry { readonly text: string; readonly ready: boolean }` and `interface ClassificationOptions { readonly cache: Map<string, ClassificationCacheEntry>; readonly isCurrent: () => boolean; readonly bypassCache?: boolean }`, with `createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph` unchanged at the public function boundary.
- Consumes: `createSessionGraphAvailabilityController(dependencies?: SessionGraphAvailabilityControllerDependencies): SessionGraphAvailabilityController` with `SessionGraphAvailabilityControllerDependencies` fields `resolveLatestGraph?: typeof resolveLatestGraph`, `createResolver?: typeof createCachedGraphResolver`, `now?: () => number`, `setTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof globalThis.setTimeout>`, `clearTimeout?: (timer: ReturnType<typeof globalThis.setTimeout>) => void`, and `onChange?: (value: PluginSessionGraphAvailability) => void`.
- Produces: the private cache representation `{ readonly text: string; readonly ready: boolean }` in every listed declaration and test, with no remaining `signals` property or `Map<string, { text: string; signals: number }>`.
- Produces: unchanged `GraphResolution` results with `status: "empty" | "ready" | "error" | "incomplete"`, optional `link`, `text`, `artifact`, `verified`, `title`, `newerUnreadable`, `error`, and `incompleteReason` fields.

### Pin resolver behavior with focused tests

- [ ] **Step 1: Pin the fixed-key cache behavior before the final migration**

Add the fixed metadata helper and revalidation cases described in Step 6 while retaining the incoming `{ text: string; signals: number }` declarations for the RED run. The full-read text changes while the target, digest, size, and modification time stay fixed. Assert ordinary results transition from the literal `ready` to `empty`, and bypass returns the literal `ready` while the map is unchanged. Add an explicit cache-entry replacement assertion for the final boolean shape in Step 5 during the atomic migration. Preserve a passing legacy compile gate before that migration.

Add cache bounds and ownership assertions using the public resolver seam. A matching text reuses the stored decision. Changing text under the same exact key replaces that decision. After 401 distinct insertions, `cache.size === 400` and the first inserted key is absent. A stale `isCurrent()` leaves existing entries unchanged. In Step 5 the final assertions use `{ readonly text: string; readonly ready: boolean }` in all five owner/test files.

Capture the controller's `options.cache` in `sessionGraphAvailabilityController.test.ts` using its incoming signal-count shape for the RED run, then migrate that capture with the other four files in Step 5. Test stale resolver completion after retirement against the actual captured map.

```ts
const legacyCache = new Map<string, { text: string; signals: number }>();
const legacyResolver = createCachedGraphResolver({ cache: legacyCache, isCurrent: () => true });
const stableLink = linkFor("/tmp/progress-graph-same-key", 1);
const stableArtifact = (text: string): Extract<PluginSessionArtifactResult, { readonly ok: true }> => ({
  ok: true, link: stableLink, text, size: 4096,
  sha256: "a".repeat(64), modifiedAt: "2026-12-27T00:00:00.000Z", fetchedAt: "2026-12-27T00:00:01.000Z",
});

it("reclassifies complete text when the exact metadata key is reused", async () => {
  const probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => graphProbe(candidate, BUILD_U));
  const read = vi.fn<PluginSessionLinks["read"]>()
    .mockResolvedValueOnce(stableArtifact(BUILD_U))
    .mockResolvedValueOnce(stableArtifact(SOURCE_STRING));
  expect((await legacyResolver(snapshotWith([stableLink]), probe, read)).status).toBe("ready");
  expect((await legacyResolver(snapshotWith([stableLink]), probe, read)).status).toBe("empty");
  expect([...legacyCache.values()]).toEqual([{ text: SOURCE_STRING, signals: 0 }]);
});

it("evicts the oldest key through 401 real resolver insertions", async () => {
  const resolverCache = new Map<string, { text: string; signals: number }>();
  const resolver = createCachedGraphResolver({ cache: resolverCache, isCurrent: () => true });
  for (let index = 0; index < 401; index += 1) {
    const candidate = linkFor(`/tmp/graph-cache-entry-${String(index)}.txt`, index + 1);
    const probe: PluginSessionLinks["probe"] = async (link) => graphProbe(link, PIPES);
    const read: PluginSessionLinks["read"] = async (link) => ({
      ok: true,
      link,
      text: PIPES,
      size: new TextEncoder().encode(PIPES).byteLength,
      sha256: String(index).padStart(64, "0"),
      fetchedAt: "now",
    });
    expect((await resolver(snapshotWith([candidate]), probe, read)).status).toBe("empty");
  }
  expect(resolverCache.size).toBe(400);
  expect([...resolverCache.keys()].some((key) => key.includes("/tmp/graph-cache-entry-0.txt"))).toBe(false);
});
```

- [ ] **Step 2: Add exact traversal and arbitration assertions**

Assert sequential newest-first probing using descending `lastOrdinal.message`, then `lastOrdinal.part`, then `lastOrdinal.match`, and assert that the input snapshot and its `links` array are not mutated. Assert `{ maxBytes: 8192 }` on ordinary probes, `{ maxBytes: 8192, bypassCache: true }` on bypass probes, full reads after every successful probe, ordinary graphless candidates continuing to older candidates, probe failures continuing to older candidates, a newer probe failure producing `title: "latest readable graph"` and the newest `{ target, code }`, and graphless candidates never creating `newerUnreadable`.

Assert a full-read failure is terminal and no older candidate is read, probe budget exhaustion returns `incomplete` with `probe-budget`, read budget exhaustion returns `incomplete` with `read-budget`, and an exhausted budget wins over accumulated probe failures. Assert the final permitted read can still publish a ready graph. Assert empty results have no title or link, error results carry the selected failure without a title, and incomplete results have no selected graph.

```ts
it("probes newest-first and keeps graphless candidates ordinary", async () => {
  const newest = linkFor("/tmp/newest", 30);
  const older = linkFor("/tmp/older", 20);
  const original = snapshotWith([older, newest]);
  const order: string[] = [];
  const probe = vi.fn<PluginSessionLinks["probe"]>(async (link, options) => {
    order.push(link.target);
    expect(options).toEqual({ maxBytes: 8192 });
    return graphProbe(link, link === newest ? PIPES : BUILD_U);
  });
  const read = vi.fn<PluginSessionLinks["read"]>(async (link) => graphArtifact(link, link === newest ? PIPES : BUILD_U));
  const result = await resolveLatestGraph(original, probe, read);
  expect(order).toEqual([newest.target, older.target]);
  expect(result.status).toBe("ready");
  expect(result.link?.target).toBe(older.target);
  expect(original.links.map(({ target }) => target)).toEqual([older.target, newest.target]);
  expect(result.newerUnreadable).toBeUndefined();
});

it("arbitrates a newer probe failure and makes full-read failure terminal", async () => {
  const newest = linkFor("/tmp/newest", 2);
  const older = linkFor("/tmp/older", 1);
  const probe = vi.fn<PluginSessionLinks["probe"]>()
    .mockResolvedValueOnce(errorProbe(newest, "denied"))
    .mockResolvedValueOnce(graphProbe(older, BUILD_U));
  const read = vi.fn<PluginSessionLinks["read"]>().mockResolvedValueOnce(errorRead(older, "malformed"));
  const result = await resolveLatestGraph(snapshotWith([newest, older]), probe, read);
  expect(result.status).toBe("error");
  expect(result.error?.code).toBe("malformed");
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalledWith(newest);
});
```

- [ ] **Step 3: Add exact verification regressions**

Keep verification based on the exact complete artifact bytes. Test digest mismatch, digest match without fingerprint, adjacent filename fingerprint and digest tokens, escaped `\#` and `\?` pathname markers, query and fragment removal, non-adjacent and malformed filename tokens, and case-insensitive comparisons. Assert the classifier never uses link labels, filenames, MIME types, or verification metadata as graph evidence.

```ts
it.each([
  ["digest mismatch", "b".repeat(64), false],
  ["matching digest without fingerprint", "a".repeat(64), true],
  ["uppercase digest", "A".repeat(64), true],
] as const)("reports verification for %s", async (_name, digest, expected) => {
  const candidate = linkFor(`/tmp/graph-${"a".repeat(64)}-${"a".repeat(64)}.txt`, 1);
  const result = await resolveLatestGraph(
    snapshotWith([{ ...candidate, verification: { digest, fingerprint: "a".repeat(64), ordinal: { message: 1, part: 0, match: 0 } } }]),
    async (link) => graphProbe(link, BUILD_U),
    async (link) => graphArtifact(link, BUILD_U, "a".repeat(64)),
  );
  expect(result.status).toBe("ready");
  expect(result.verified).toBe(expected);
});

it("does not classify a filename, label, MIME type, or verification token", async () => {
  const link = { ...linkFor("/tmp/progress-12.txt", 1), label: "Build progress", verification: { digest: "a".repeat(64), ordinal: { message: 1, part: 0, match: 0 } } };
  const result = await resolveLatestGraph(snapshotWith([link]), async (candidate) => ({ ...graphProbe(candidate, PIPES), mediaType: "text/plain" }), async (candidate) => ({ ...graphArtifact(candidate, PIPES), mediaType: "text/plain" }));
  expect(result).toEqual({ status: "empty" });
});
```

- [ ] **Step 4: Run the focused resolver tests before resolver edits**

Run the focused tests and compile gate with the still-compatible signal-count representation before changing resolver internals. Record any behaviorally relevant RED failure. If a preservation case already passes, record that passing baseline and retain the regression. Do not create a type error to manufacture RED evidence.

```bash
set -euo pipefail
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm test -- --run src/client/src/controllers/sessionLinksController.test.ts
npm run typecheck
```

### Implement the private cache and resolver contract

- [ ] **Step 5: Replace `signals` with `ready` and enforce cache freshness**

In one edit wave, remove the temporary `graphSignals(text: string): number` adapter and replace every `signals` use in the resolver, controller, and three owner/test files with the final boolean cache shape. Declare `interface ClassificationCacheEntry { readonly text: string; readonly ready: boolean }` and `interface ClassificationOptions { readonly cache: Map<string, ClassificationCacheEntry>; readonly isCurrent: () => boolean; readonly bypassCache?: boolean }` privately in `graphResolver.ts`. Change the controller map to `new Map<string, { readonly text: string; readonly ready: boolean }>()`. Migrate every test declaration and seeded value in `linkedGraph.test.ts`, `sessionGraphAvailabilityController.test.ts`, and `sessionLinksController.test.ts`, including `initialCacheValues: [{ text: "ordinary prose", ready: false }]`. Replace mutation of a readonly entry such as `stored.signals = 0` with `cache.set(key, { text: stored.text, ready: false })`. After Task 4 removes `graphSignals`, change `assertResolverScope`'s default `decisionName` from `"graphSignals"` to `"classifyCompleteArtifact"`. Keep its `decisionCalls` collection restricted to the exact selected callee and the argument's `CallExpression` and `PropertyAccessExpression` checks for `artifact.text`. Preserve all 70 runtime-integration negative controls and their passing baseline checks. Do not replace AST checks with substring searches. No stale `signals` declaration or property remains in any of these five files.

The controller and plugin fixture corrections were completed and committed by Task 2. Do not defer those corrections to this task. Task 4 may add only its controller cache assertions and resolver behavior around the already-valid `BUILD_U` and `PM_U` fixtures.

Store `{ text: artifact.text, ready: classifyCompleteArtifact(artifact.text) }` under the stable JSON tuple `[link.target, artifact.sha256, artifact.size, artifact.modifiedAt ?? ""]`. Reuse only when cached text equals the complete full-read text. Reclassify and replace on text changes when `isCurrent()` is true. Do not insert or replace after a stale operation. Evict the oldest insertion when the map grows above 400 entries. Replace `if (signals >= 2)` with `if (ready)`, then run `npm run typecheck` before proceeding to the final tests.

Keep the private `ClassificationCacheEntry` and `ClassificationOptions` declarations at module scope, immediately before `resolveGraph`, as specified in the task Interfaces contract. At the beginning of `resolveGraph`, insert only the two typed option-normalization declarations below. This block must not reference the candidate-loop `link` or the successfully read `artifact`.

```ts
const hasClassificationOptions = options !== undefined;
const resolvedOptions: ClassificationOptions = options ?? {
  cache: new Map<string, ClassificationCacheEntry>(),
  isCurrent: () => true,
};
```

Inside the candidate loop, after the full read succeeds and narrows `artifact` to the successful artifact result, insert the second block below. Here `link` is the current loop candidate and `artifact` is that candidate's successful full-read result. Keep the block after the existing full-read failure and budget handling. The ready branch retains the current resolver's complete result construction, including the optional verification field, title, newest unreadable metadata, original artifact object, selected link, and exact decoded text.

```ts
const key = JSON.stringify([link.target, artifact.sha256, artifact.size, artifact.modifiedAt ?? ""]);
const cached = !hasClassificationOptions || resolvedOptions.bypassCache === true
  ? undefined
  : resolvedOptions.cache.get(key);
const ready = cached?.text === artifact.text ? cached.ready : classifyCompleteArtifact(artifact.text);
if (
  hasClassificationOptions
  && cached?.text !== artifact.text
  && resolvedOptions.bypassCache !== true
  && resolvedOptions.isCurrent()
) {
  resolvedOptions.cache.set(key, { text: artifact.text, ready });
  while (resolvedOptions.cache.size > 400) {
    const oldest = resolvedOptions.cache.keys().next();
    if (oldest.done) break;
    resolvedOptions.cache.delete(oldest.value);
  }
}
if (ready) {
  const verified = verificationResult(link, artifact);
  return {
    status: "ready",
    link,
    text: artifact.text,
    artifact,
    ...(verified === undefined ? {} : { verified }),
    title: newerUnreadable === undefined ? "latest graph" : "latest readable graph",
    ...(newerUnreadable === undefined ? {} : { newerUnreadable: { target: newerUnreadable.target, code: newerUnreadable.code } }),
  };
}
```

- [ ] **Step 6: Preserve traversal, failure, budget, and verification behavior while applying the boolean decision**

Use the `hasClassificationOptions` and typed `resolvedOptions` locals from the first insertion block at the beginning of `resolveGraph`. In each candidate-loop iteration, keep probe and read option construction on `resolvedOptions.bypassCache`. Apply the second insertion block only after that candidate's full read succeeds. It computes the cache key from the loop's `link` and successful `artifact`, then reads, classifies, writes, and freshness-fences that result. When `hasClassificationOptions` is false, do not read or populate the temporary default map, so direct `resolveLatestGraph` calls remain uncached. Pass bypass through probe and read options while omitting the optional property only for an uncached false decision.

Add these exact helpers and final boolean-cache regressions in `linkedGraph.test.ts`. `SAME_CACHE_METADATA` is deliberately fixed even when the full-read bytes differ, so the test exercises the stored-text equality guard under the identical `(target, sha256, size, modifiedAt)` key. This metadata collision is confined to the fake adapter.

```ts
const SAME_CACHE_TARGET = "/tmp/progress-graph-same-key";
const SAME_CACHE_METADATA: Readonly<{
  sha256: string;
  size: number;
  modifiedAt: string;
  fetchedAt: string;
}> = {
  sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  size: 4096,
  modifiedAt: "2026-12-27T00:00:00.000Z",
  fetchedAt: "2026-12-27T00:00:01.000Z",
};
const sameCacheLink = linkFor(SAME_CACHE_TARGET, 1);

function sameCacheKey(): string {
  return JSON.stringify([
    SAME_CACHE_TARGET,
    SAME_CACHE_METADATA.sha256,
    SAME_CACHE_METADATA.size,
    SAME_CACHE_METADATA.modifiedAt,
  ]);
}

function sameKeyArtifact(text: string): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return { ok: true, link: sameCacheLink, text, ...SAME_CACHE_METADATA };
}

it.each([
  ["no verification", undefined, undefined],
  ["matching digest", "a".repeat(64), true],
  ["mismatched digest", "b".repeat(64), false],
] as const)("preserves every ready result field after cache migration for %s", async (_name, digest, verified) => {
  for (const hasNewerUnreadable of [false, true]) {
    const selected: PluginSessionLink = {
      ...linkFor("/tmp/ready-metadata-preservation", 1),
      ...(digest === undefined ? {} : { verification: { digest, ordinal: { message: 1, part: 0, match: 0 } } }),
    };
    const newest = linkFor("/tmp/newest-unreadable-metadata", 3);
    const otherUnreadable = linkFor("/tmp/other-unreadable-metadata", 2);
    const text = `\uFEFF${BUILD_U}`;
    const artifact = graphArtifact(selected, text, "a".repeat(64));
    const snapshot = snapshotWith(hasNewerUnreadable ? [selected, otherUnreadable, newest] : [selected]);
    const probe: PluginSessionLinks["probe"] = async (candidate) => candidate === selected
      ? graphProbe(candidate, BUILD_U)
      : errorProbe(candidate, candidate === newest ? "denied" : "unavailable");
    const read: PluginSessionLinks["read"] = async () => artifact;
    // These fields reproduce the incoming resolver's ready branch independently of the migrated branch.
    const expected: GraphResolution = {
      status: "ready", link: selected, text, artifact,
      ...(verified === undefined ? {} : { verified }),
      title: hasNewerUnreadable ? "latest readable graph" : "latest graph",
      ...(hasNewerUnreadable ? { newerUnreadable: { target: newest.target, code: "denied" } } : {}),
    };
    const uncached = await resolveLatestGraph(snapshot, probe, read);
    expect(uncached).toStrictEqual(expected);
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const cachedResolve = createCachedGraphResolver({ cache, isCurrent: () => true });
    const cold = await cachedResolve(snapshot, probe, read);
    const warm = await cachedResolve(snapshot, probe, read);
    const bypass = await createCachedGraphResolver({ cache, isCurrent: () => true, bypassCache: true })(snapshot, probe, read);
    for (const result of [cold, warm, bypass]) {
      expect(result).toStrictEqual(expected);
      expect(result).toStrictEqual(uncached);
      expect(result.link).toBe(selected);
      expect(result.artifact).toBe(artifact);
      expect(result.text).toBe(text);
    }
  }
});

it.each(ALL_GRAPH_FIXTURES)("keeps literal uncached, warm-cache, replacement, and bypass outcomes for $id", async ({ text, expected }) => {
  const probe: PluginSessionLinks["probe"] = async (candidate) => graphProbe(candidate, BUILD_U);
  const readFixture: PluginSessionLinks["read"] = async () => sameKeyArtifact(text);
  const uncached = await resolveLatestGraph(snapshotWith([sameCacheLink]), probe, readFixture);
  expect(uncached.status).toBe(expected);
  if (expected === "ready") expect(uncached.text).toBe(text);

  const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
  const cachedResolve = createCachedGraphResolver({ cache, isCurrent: () => true });
  const readBuild: PluginSessionLinks["read"] = async () => sameKeyArtifact(BUILD_U);
  expect((await cachedResolve(snapshotWith([sameCacheLink]), probe, readBuild)).status).toBe("ready");
  expect((await cachedResolve(snapshotWith([sameCacheLink]), probe, readFixture)).status).toBe(expected);
  expect(cache.get(sameCacheKey())).toEqual({ text, ready: expected === "ready" });

  const bypassCache = new Map<string, { readonly text: string; readonly ready: boolean }>([
    [sameCacheKey(), { text: BUILD_U, ready: true }],
  ]);
  const before = JSON.stringify([...bypassCache.entries()]);
  const get = vi.spyOn(bypassCache, "get");
  const set = vi.spyOn(bypassCache, "set");
  const deleteEntry = vi.spyOn(bypassCache, "delete");
  const bypassResolve = createCachedGraphResolver({ cache: bypassCache, isCurrent: () => true, bypassCache: true });
  const bypassResult = await bypassResolve(snapshotWith([sameCacheLink]), probe, readFixture);
  expect(bypassResult.status).toBe(expected);
  if (expected === "ready") expect(bypassResult.text).toBe(text);
  expect(get).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(deleteEntry).not.toHaveBeenCalled();
  expect(JSON.stringify([...bypassCache.entries()])).toBe(before);
});

it("keeps direct resolver calls uncached when classification options are omitted", async () => {
  const probe: PluginSessionLinks["probe"] = async (candidate) => graphProbe(candidate, BUILD_U);
  const read = vi.fn<PluginSessionLinks["read"]>()
    .mockResolvedValueOnce(sameKeyArtifact(BUILD_U))
    .mockResolvedValueOnce(sameKeyArtifact(SOURCE_STRING));
  const snapshot = snapshotWith([sameCacheLink]);
  expect((await resolveLatestGraph(snapshot, probe, read)).status).toBe("ready");
  expect((await resolveLatestGraph(snapshot, probe, read)).status).toBe("empty");
  expect(read).toHaveBeenCalledTimes(2);
});

it("reclassifies BUILD-U to SOURCE-STRING during ordinary revalidation", async () => {
  const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
  const resolve = createCachedGraphResolver({ cache, isCurrent: () => true });
  const probe = vi.fn<PluginSessionLinks["probe"]>(async (link) => graphProbe(link, BUILD_U));
  const read = vi.fn<PluginSessionLinks["read"]>()
    .mockResolvedValueOnce(sameKeyArtifact(BUILD_U))
    .mockResolvedValueOnce(sameKeyArtifact(SOURCE_STRING));
  const snapshot = snapshotWith([sameCacheLink]);
  expect((await resolve(snapshot, probe, read)).status).toBe("ready");
  expect([...cache.keys()]).toEqual([sameCacheKey()]);
  expect(cache.get(sameCacheKey())).toEqual({ text: BUILD_U, ready: true });
  expect((await resolve(snapshot, probe, read)).status).toBe("empty");
  expect([...cache.keys()]).toEqual([sameCacheKey()]);
  expect(cache.get(sameCacheKey())).toEqual({ text: SOURCE_STRING, ready: false });
  expect(read).toHaveBeenCalledTimes(2);
});

it("bypass refreshes SOURCE-STRING to BUILD-U without reading or writing the classification cache", async () => {
  const cache = new Map<string, { readonly text: string; readonly ready: boolean }>([
    [sameCacheKey(), { text: SOURCE_STRING, ready: false }],
  ]);
  const before = JSON.stringify([...cache]);
  const get = vi.spyOn(cache, "get");
  const set = vi.spyOn(cache, "set");
  const remove = vi.spyOn(cache, "delete");
  const clear = vi.spyOn(cache, "clear");
  const resolve = createCachedGraphResolver({ cache, isCurrent: () => true, bypassCache: true });
  const probe = vi.fn<PluginSessionLinks["probe"]>(async (link) => graphProbe(link, BUILD_U));
  const read = vi.fn<PluginSessionLinks["read"]>().mockResolvedValue(sameKeyArtifact(BUILD_U));
  const result = await resolve(snapshotWith([sameCacheLink]), probe, read);
  expect(result.status).toBe("ready");
  expect(result.text).toBe(BUILD_U);
  expect(probe).toHaveBeenCalledWith(sameCacheLink, { maxBytes: 8192, bypassCache: true });
  expect(read).toHaveBeenCalledWith(sameCacheLink, { bypassCache: true });
  expect(get).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
  expect(JSON.stringify([...cache])).toBe(before);
});
```

Use the same helpers in `it.each(ALL_GRAPH_FIXTURES)` runs. For each fixture, create a fresh cache, resolve `BUILD_U` first at `sameCacheLink`, then return `sameKeyArtifact(fixture.text)` under the identical metadata. The ordinary pass must produce `fixture.expected` and replace the entry with its complete text and literal readiness. Repeat each case with bypass after the ready seed and assert no map reads or writes occur. Also retain uncached, cold-cache, and warm-cache runs for the entire corpus. Expected statuses always come from the literal fixture data.

- [ ] **Step 7: Run the complete cache-owner verification after the migration**

Run the complete cache-owner test set after the boolean migration. The checks must pass for the boolean cache shape in all five files, the full fixture matrix, ordinary revalidation, bypass refresh, traversal, budgets, failure, verification, and stale-cache fences.

```bash
set -euo pipefail
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts
npm test -- --run src/client/src/controllers/sessionLinksController.test.ts
npm run typecheck
npx eslint pi-webui-plugins/session-graph/graphResolver.ts pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionGraphAvailabilityController.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts src/client/src/controllers/sessionLinksController.test.ts
node --disable-warning=ExperimentalWarning --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
const path = "pi-webui-plugins/session-graph/graphResolver.ts";
const sourceText = readFileSync(path, "utf8");
const declarations = [...sourceText.matchAll(/^async function resolveGraph\([\s\S]*?^\}/gmu)];
assert.equal(declarations.length, 1, "expected the exact assembled resolveGraph function once");
const assembledFunction = declarations[0][0];
const executableFunction = stripTypeScriptTypes(assembledFunction, { mode: "strip" });
new Function(`"use strict";\n${executableFunction}`);
console.log("Exact assembled resolveGraph strict syntax check PASS");
NODE
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const files = [
  "pi-webui-plugins/session-graph/graphResolver.ts",
  "pi-webui-plugins/session-graph/linkedGraph.test.ts",
  "src/client/src/controllers/sessionGraphAvailabilityController.ts",
  "src/client/src/controllers/sessionGraphAvailabilityController.test.ts",
  "src/client/src/controllers/sessionLinksController.test.ts",
];
const staleIdentifiers = [];
for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === "signals") staleIdentifiers.push(`${file}:${node.getStart(source)}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
}
assert.deepEqual(staleIdentifiers, []);
NODE
```

- [ ] **Step 8: Commit resolver semantics**

```bash
git add pi-webui-plugins/session-graph/graphResolver.ts pi-webui-plugins/session-graph/linkedGraph.test.ts src/client/src/controllers/sessionGraphAvailabilityController.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts src/client/src/controllers/sessionLinksController.test.ts
git commit -m "fix(session-graph): preserve resolver cache and budget contracts"
```

## Task 5: Preserve BOM bytes and URL cache policy

**Implementer tier:** Standard

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 5 implementer exclusively owns `src/client/src/controllers/sessionLinksController.ts` and `src/client/src/controllers/sessionLinksController.test.ts`. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 4.

**Files:**

- Modify: `src/client/src/controllers/sessionLinksController.ts:581-747`
- Modify: `src/client/src/controllers/sessionLinksController.test.ts:1-12,205-340,1206-1296`

These ranges refer to the current checkout. Before editing, locate `probeSessionLinkUrl`, `readSessionLinkUrl`, and `decodeBody` in the worker's incoming source and include their actual current lines in its working scope. `decodeBody` currently occupies lines 737-747, with the full-read decoder at line 739 and the streaming decoder at line 740. Both decoder lines are owned by this task and must be included if earlier edits shift them. Locate the existing URL-policy and cached-recovery tests and the cancellation/deadline/invalid-body block by their test names, including the current tests at lines 1206-1296. Include the imports needed by the complete tests below.

**Interfaces:**

- Consumes: `BUILD_U: string` from `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts` for exact transport-byte and resolver assertions.
- Consumes: `PluginSessionProbeOptions = { readonly maxBytes?: number; readonly bypassCache?: boolean; readonly signal?: AbortSignal }`, `PluginSessionProbeResult`, and `PluginSessionArtifactResult` from `src/plugin-api.ts`.
- Consumes: `probeSessionLinkUrl(link: PluginSessionLink, maxBytes: number, options?: Pick<PluginSessionProbeOptions, "bypassCache" | "signal">): Promise<PluginSessionProbeResult>` and `readSessionLinkUrl(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>`.
- Consumes: `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>` for the BOM end-to-end assertion, with `GraphResolution = PluginSessionGraphResolution`.
- Produces: the existing URL adapter signatures with fatal UTF-8 decoding, `ignoreBOM: true`, exact byte hashing and size, and existing HTTP policy.
- Produces: ordinary `fetch` requests with `cache: "default"` and bypass requests with `cache: "no-store"`, while preserving `credentials: "omit"`, `redirect: "follow"`, caller signals, deadlines, media-type checks, and body limits.

### Add transport regressions

- [ ] **Step 1: Add leading-BOM and cache-mode tests before editing decode code**

Add `BUILD_U` from `../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport.js` and the types `PluginSessionLink`, `PluginSessionLinkSnapshot`, and `PluginSessionProbeOptions` from `@hyperdreamer/pi-webui/plugin-api` to the existing test imports. Retain the existing `createHash`, resolver, and URL-adapter imports. Add this complete local fixture and these two independent tests. The transport body is a valid generic graph with a long second branch label. Its first 8,192 bytes contain a leading UTF-8 BOM, a heading, and both branch rows. The body exceeds the probe limit, so the probe must execute the streaming `decodeBody` branch. The expected prefix is constructed from literal text and byte counts without a decoder.

```ts
describe("URL artifact BOM preservation", () => {
  const urlLink: PluginSessionLink = {
    id: "url\u0000https://graphs.example.test/bom",
    target: "https://graphs.example.test/bom",
    kind: "url",
    occurrences: 1,
    firstOrdinal: { message: 1, part: 0, match: 0 },
    lastOrdinal: { message: 1, part: 0, match: 0 },
    sessionId: "session-1",
    branchEpoch: 1,
    source: { kind: "assistant" },
  };
  const graphPrefix = "\uFEFF" + BUILD_U.slice(0, BUILD_U.indexOf("pending"));
  const prefixTextBytes = new TextEncoder().encode(graphPrefix).byteLength;
  const asciiPadding = 8191 - prefixTextBytes;
  if (asciiPadding < 0) throw new Error("Graph prefix exceeds streaming probe boundary");
  const fullText = graphPrefix + "x".repeat(asciiPadding) + "€" + "x".repeat(9000) + "\nPROGRESS done: 3/4\n";
  const bodyBytes = new TextEncoder().encode(fullText);
  const expectedPrefix = graphPrefix + "x".repeat(asciiPadding);
  const glyphBytes = new TextEncoder().encode("├");
  const glyphStart = bodyBytes.findIndex((_, offset) => glyphBytes.every((byte, index) => bodyBytes[offset + index] === byte));
  if (glyphStart < 0) throw new Error("Expected the UTF-8 branch glyph in the real response bytes");
  const snapshot: PluginSessionLinkSnapshot = {
    status: "ready", machineId: "local", sessionId: "session-1", sessionCwd: "/repo",
    messageCount: 1, branchEpoch: 1, revision: 1, links: [urlLink], truncated: false,
  };
  const mockFetch = () => {
    const fetchMock = vi.fn<typeof fetch>(() => {
      const cuts = [glyphStart + 1, glyphStart + 2, 8192, bodyBytes.byteLength];
      const chunks: Uint8Array[] = [];
      let start = 0;
      for (const end of cuts) {
        if (end > start) chunks.push(bodyBytes.slice(start, end));
        start = end;
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      });
      return Promise.resolve(new Response(body, {
        status: 200, headers: { "content-type": "text/plain; charset=utf-8" },
      }));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  afterEach(() => { vi.unstubAllGlobals(); });

  it("preserves a leading BOM in an 8192-byte truncated streaming URL probe", async () => {
    const fetchMock = mockFetch();
    const signal = new AbortController().signal;
    const options = { maxBytes: 8192, signal } satisfies PluginSessionProbeOptions;
    expect(bodyBytes.byteLength).toBeGreaterThan(8192);
    expect([...bodyBytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const probe = await probeSessionLinkUrl(urlLink, options.maxBytes, { signal: options.signal });
    if (!probe.ok) throw new Error("Expected the truncated streaming URL probe");
    expect(probe).toMatchObject({ ok: true, bytes: 8193, truncated: true, mediaType: "text/plain" });
    expect(probe.text).toBe(expectedPrefix);
    expect(probe.text.startsWith("\uFEFFBuild progress")).toBe(true);
    expect(probe.text.charCodeAt(0)).toBe(0xfeff);
    expect(new TextEncoder().encode(probe.text).byteLength).toBeLessThanOrEqual(8192);
    expect(probe.text).toBe(expectedPrefix);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "default", credentials: "omit", redirect: "follow" });
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("preserves the full URL BOM independently and returns the original complete graph text", async () => {
    const fetchMock = mockFetch();
    const signal = new AbortController().signal;
    const artifact = await readSessionLinkUrl(urlLink, false, signal);
    expect(artifact.ok).toBe(true);
    if (!artifact.ok) throw new Error("Expected the complete BOM URL artifact");
    expect(artifact.text).toBe(fullText);
    expect(artifact.text.startsWith("\uFEFFBuild progress")).toBe(true);
    expect(artifact.text.charCodeAt(0)).toBe(0xfeff);
    expect(artifact.size).toBe(bodyBytes.byteLength);
    expect(artifact.sha256).toBe(createHash("sha256").update(bodyBytes).digest("hex"));
    const probe = vi.fn(() => Promise.resolve({ ok: true, link: urlLink, text: expectedPrefix, bytes: 8193, truncated: true, mediaType: "text/plain" }));
    const read = vi.fn(() => Promise.resolve(artifact));
    const result = await resolveLatestGraph(snapshot, probe, read);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(fullText);
    expect(result.artifact?.text).toBe(fullText);
    expect(probe).toHaveBeenCalledExactlyOnceWith(urlLink, { maxBytes: 8192 });
    expect(read).toHaveBeenCalledExactlyOnceWith(urlLink);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "default", credentials: "omit", redirect: "follow" });
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses no-store for both bypass URL operations while retaining BOM bytes", async () => {
    const fetchMock = mockFetch();
    const probe = await probeSessionLinkUrl(urlLink, 8192, { bypassCache: true });
    expect(probe.ok).toBe(true);
    const artifact = await readSessionLinkUrl(urlLink, true);
    expect(artifact.ok).toBe(true);
    if (!artifact.ok) throw new Error("Expected the complete bypass URL artifact");
    expect(artifact.text.startsWith("\uFEFFBuild progress")).toBe(true);
    expect(fetchMock.mock.calls).toHaveLength(2);
    for (const [input, init] of fetchMock.mock.calls) {
      expect(input).toBe(urlLink.target);
      expect(init).toMatchObject({ cache: "no-store", credentials: "omit", redirect: "follow" });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });
});
```

Retain and extend the existing parameterized test `recovers from cached $description with a bypass URL probe and full read`. Its `link`, `controller`, `cache`, `urlProbe`, `urlRead`, `fetchMock`, and `resolve` are already defined inside that test. Change its local `graphText` to the imported `BUILD_U` and retain the final `{ text, ready }` cache shape from Task 4. Assert ordinary probe and read use `cache: "default"`, bypass probe and read use `cache: "no-store"`, every fetch init contains an `AbortSignal`, and the graphless HTTP 200 case at the unchanged `https://graphs.example.test/latest` target transitions from literal `empty` to literal `ready` with exact `BUILD_U` text.

- [ ] **Step 2: Run the focused URL tests and record the current RED result**

Run the URL test file immediately after adding the two independent BOM assertions. Record each observed BOM mismatch separately. The unchanged adapter strips the BOM in both decoder branches, so the truncated streaming-prefix assertion and the separate full-read assertion must each fail for that text mismatch. A small non-truncated probe would exercise only the full-read decoder and cannot satisfy this gate.

```bash
set -o pipefail
npm test -- --run src/client/src/controllers/sessionLinksController.test.ts 2>&1 | tee /tmp/pi-webui-progress-graph-content-detection-url-red.log
status=${PIPESTATUS[0]}
printf 'Task 5 focused pre-change exit code: %s\n' "$status"
true
```

- [ ] **Step 3: Change only the URL decoder configuration**

Configure both full-read and streaming probe decoders as `new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })`. Locate and edit both statements in `decodeBody`, currently lines 739-740 within the mandatory 737-747 decoder range. Keep streaming truncation, body cancellation, invalid UTF-8 mapping, byte counting, SHA-256 input, response deadlines, redirect policy, and media-type policy unchanged. Do not classify URL text in the adapter.

Both paths consume the same real response bytes, whose body is larger than 8,192 bytes and whose `├` UTF-8 sequence is split across `ReadableStream` chunks. A second valid multibyte `€` sequence starts at byte 8,191, so the raw 8,192-byte prefix ends inside that scalar. The streaming decoder must accept the partial prefix in stream mode and continue consuming the remaining bytes without flushing them into the returned text. The probe text therefore equals `expectedPrefix` and its re-encoded size is at most 8,192 bytes. Keep the existing overflow behavior: decode the selected prefix with `{ stream: true }`, feed overflow bytes to the same decoder with `{ stream: true }`, and return only the prefix string. The complete-read assertion includes the intact `€` and fails if its decoder loses `ignoreBOM`. The bypass case asserts `cache: "no-store"` for both operations.

```ts
function decodeBody(bytes: Uint8Array, trimLimit?: number): string {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    if (trimLimit === undefined) return decoder.decode(bytes);
    const text = decoder.decode(bytes.slice(0, trimLimit), { stream: true });
    for (const byte of bytes.slice(trimLimit)) decoder.decode(Uint8Array.of(byte), { stream: true });
    return text;
  } catch {
    throw new Error("invalid utf8");
  }
}
```

- [ ] **Step 4: Run URL, resolver, API, and type checks**

Run the URL transport, resolver API, session-artifact API, type, and lint checks after the decoder change. The inherited URL contract remains intact for unsupported redirect schemes, unsupported media types, non-2xx status results, rejected fetches mapping to `network` rather than `cors`, invalid UTF-8, response-header and total deadlines, probe truncation and body cancellation, and the 2 MiB full-read limit. Keep local file authorization and artifact-reader behavior untouched.

```bash
set -euo pipefail
npm test -- --run src/client/src/controllers/sessionLinksController.test.ts
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm test -- --run src/client/src/api/parsers.sessionArtifact.test.ts
npm run typecheck
npx eslint src/client/src/controllers/sessionLinksController.ts src/client/src/controllers/sessionLinksController.test.ts
```

- [ ] **Step 5: Commit the URL transport fix**

```bash
git add src/client/src/controllers/sessionLinksController.ts src/client/src/controllers/sessionLinksController.test.ts
git commit -m "fix(session-links): preserve URL artifact BOM bytes"
```

## Task 6: Fence controller generations, hydration, refresh, and revalidation

**Implementer tier:** Advanced

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 6 implementer exclusively owns `src/client/src/controllers/sessionGraphAvailabilityController.ts` and `src/client/src/controllers/sessionGraphAvailabilityController.test.ts`. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 5.

**Files:**

- Modify: `src/client/src/controllers/sessionGraphAvailabilityController.ts:1-496`
- Modify: `src/client/src/controllers/sessionGraphAvailabilityController.test.ts:1-580`

**Interfaces:**

- Consumes: `BUILD_U: string`, `HEADING_WITH_ONE_RAIL: string`, and `SOURCE_STRING: string` from `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts`.
- Consumes: the production `createCachedGraphResolver(options)` seam used by the controller and the exact controller-owned `Map<string, { readonly text: string; readonly ready: boolean }>` object passed to it. Hydration cache assertions must exercise this resolver's classification and freshness behavior, not only a fake resolver's return value.
- Consumes: `GraphResolution = PluginSessionGraphResolution`, `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>`, and `createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph`, where the private cache options now have `readonly cache: Map<string, { readonly text: string; readonly ready: boolean }>`, `readonly isCurrent: () => boolean`, and `readonly bypassCache?: boolean`.
- Consumes: `graphLinkSetKey(snapshot: PluginSessionLinkSnapshot): string`, where the key serializes machine ID, session ID, branch epoch, and each link's ID, target, kind, first ordinal, and last ordinal, excluding revision and message count.
- Consumes: `SessionGraphAvailabilityControllerDependencies` with `resolveLatestGraph?: typeof resolveLatestGraph`, `createResolver?: typeof createCachedGraphResolver`, `now?: () => number`, `setTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof globalThis.setTimeout>`, `clearTimeout?: (timer: ReturnType<typeof globalThis.setTimeout>) => void`, and `onChange?: (value: PluginSessionGraphAvailability) => void`.
- Consumes: private `Operation = { readonly token: number; readonly targetKey: string; readonly service: PluginSessionLinks; readonly sourceSnapshot: PluginSessionLinkSnapshot; readonly linkSetKey: string; readonly controller: AbortController; readonly startedAt: number; expired: boolean }`, `Owners = { readonly railVisible: boolean; readonly dialogVisible: boolean; readonly documentVisible: boolean }`, and `SourceProjection = { readonly status: "ready" | "incomplete"; readonly incompleteReason?: "scan-budget" | "journal-overflow" }` using the existing controller names.
- Produces: the unchanged controller interface and current `Operation` fencing over token, target key, service identity, captured source snapshot fields, link-set key, controller abort signal, deadline state, and visible rail/dialog plus document. `revision` and `messageCount` remain excluded from graph-operation replacement when the link-set and source status are unchanged.
- Consumes: `createSessionGraphAvailabilityController(dependencies?: SessionGraphAvailabilityControllerDependencies): SessionGraphAvailabilityController` and `SessionGraphAvailabilityController` with `setTarget(target: SelectedFeatureTarget | undefined, links: PluginSessionLinks | undefined): void`, `setOwners(owners: Owners): void`, `refresh(): Promise<void>`, `snapshot(): PluginSessionGraphAvailability`, and `dispose(): void`.

- Produces: hydration reads that preserve the active operation's `bypassCache` decision and use the existing `Operation`, `Owners`, and `SourceProjection` semantics without introducing a second owner or generation model.

### Pin stale behavior and bypass hydration

- [ ] **Step 1: Add deterministic deferred-promise tests**

Add `import { BUILD_U, HEADING_WITH_ONE_RAIL, SOURCE_STRING } from "../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport.js";`, `import { createCachedGraphResolver } from "../../../../pi-webui-plugins/session-graph/graphResolver.js";`, and include `type SessionGraphAvailabilityControllerDependencies` in the existing import from `./sessionGraphAvailabilityController`. The test already imports `PluginSessionArtifactResult`, `PluginSessionGraphResolution`, `PluginSessionLink`, `PluginSessionLinks`, and `PluginSessionProbeOptions`. Use the existing `FakeClock`, `deferred`, injected `createResolver`, `now`, `setTimeout`, `clearTimeout`, and `onChange` seams. Confirm the default `graphText` positive uses the complete imported `BUILD_U` and both artifact `size` and probe `bytes` equal `new TextEncoder().encode(BUILD_U).byteLength`. Assert the ready projection retains the exact `BUILD_U` string. Add a separate controller test that injects `HEADING_WITH_ONE_RAIL` through a real resolver and expects `controller.snapshot().status` to be exactly `empty`.

Add tests that a resolver completion after target replacement, service replacement, branch-epoch change, link-set change, source-status change, document hiding, owner hiding, or `dispose()` changes neither projection nor classification cache. Capture the exact `options.cache` object passed to the controller's `createResolver` factory and assert a stale completion cannot insert or replace an entry.

For hydration coverage, capture the controller's exact cache map as `controllerCache = options.cache`, construct and capture `cachedResolverInstance = createCachedGraphResolver(options)`, and return a one-shot test adapter that supplies a ready link without an artifact for the primary call, then delegates the hydration revalidation call to that captured production cached resolver instance. Assert the adapter and production resolver use the same `options.cache` object and that the production cached resolver is called for hydration. Do not satisfy this test with only an injected fake resolver.

Use `BUILD_U` as the complete hydrated text and a link whose target is `/tmp/availability-hydration-build-u.txt`. Give the complete artifact UTF-8 size `77`, SHA-256 `98e401e9d400853bc4fe8d71523e9f0c9bed3acbaf5a3cd4c520784f6828b84b`, and `modifiedAt: "2026-12-27T00:00:00.000Z"`. Assert a successful ordinary hydration inserts exactly `{ text: BUILD_U, ready: true }` under this exact key:

```ts
const HYDRATION_TARGET = "/tmp/availability-hydration-build-u.txt";
const HYDRATION_DIGEST = "98e401e9d400853bc4fe8d71523e9f0c9bed3acbaf5a3cd4c520784f6828b84b";
const HYDRATION_MODIFIED_AT = "2026-12-27T00:00:00.000Z";
const HYDRATION_BYTES = 77;
const expectedHydrationCacheKey = JSON.stringify([
  HYDRATION_TARGET,
  HYDRATION_DIGEST,
  HYDRATION_BYTES,
  HYDRATION_MODIFIED_AT,
]);

type SuccessfulHydrationArtifact = Extract<PluginSessionArtifactResult, { readonly ok: true }>;

function hydrationArtifact(candidate: PluginSessionLink): SuccessfulHydrationArtifact {
  return {
    ok: true,
    link: candidate,
    text: BUILD_U,
    size: HYDRATION_BYTES,
    sha256: HYDRATION_DIGEST,
    modifiedAt: HYDRATION_MODIFIED_AT,
    fetchedAt: "now",
  };
}

function hydrationReadFailure(candidate: PluginSessionLink): PluginSessionArtifactResult {
  return { ok: false, link: candidate, error: { code: "unavailable", message: "hydration read failed" } };
}

function primaryWithoutArtifact(hydrationLink: PluginSessionLink): PluginSessionGraphResolution {
  return {
    status: "ready",
    link: hydrationLink,
    title: "latest readable graph",
    newerUnreadable: { target: "/tmp/newer-unreadable.txt", code: "denied" },
  };
}

interface HydrationResolverState {
  primaryCalls: number;
  cachedCalls: number;
  cachedResolverInstance: ReturnType<typeof createCachedGraphResolver> | undefined;
}

function resolverWithHydrationPrimary(
  options: Parameters<NonNullable<SessionGraphAvailabilityControllerDependencies["createResolver"]>>[0],
  hydrationLink: PluginSessionLink,
  state: HydrationResolverState,
): ReturnType<typeof createCachedGraphResolver> {
  const cachedResolverInstance = createCachedGraphResolver(options);
  state.cachedResolverInstance = cachedResolverInstance;
  return async (source, probe, read) => {
    if (state.primaryCalls === 0) {
      state.primaryCalls += 1;
      return primaryWithoutArtifact(hydrationLink);
    }
    state.cachedCalls += 1;
    return cachedResolverInstance(source, probe, read);
  };
}

it("hydrates a ready result through the production cached resolver and controller-owned map", async () => {
  const hydrationLink = link({ target: HYDRATION_TARGET });
  const links = createLinks(snapshot({ links: [hydrationLink] }));
  const resolverState: HydrationResolverState = { primaryCalls: 0, cachedCalls: 0, cachedResolverInstance: undefined };
  const controllerCacheRef: { value: Map<string, { readonly text: string; readonly ready: boolean }> | undefined } = { value: undefined };
  const controller = createSessionGraphAvailabilityController({
    createResolver: (options) => {
      controllerCacheRef.value = options.cache;
      expect(options.bypassCache).toBe(false);
      return resolverWithHydrationPrimary(options, hydrationLink, resolverState);
    },
  });
  links.read = vi.fn<PluginSessionLinks["read"]>(async (candidate, options) => {
    links.readCalls.push({ link: candidate, options });
    expect(candidate).toBe(hydrationLink);
    expect(options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });
    return hydrationArtifact(candidate);
  });
  expect(new TextEncoder().encode(BUILD_U).byteLength).toBe(HYDRATION_BYTES);
  controller.setTarget(target, links);
  controller.setOwners(activeOwners({ dialogVisible: true }));
  await flushMicrotasks();
  const controllerCache = controllerCacheRef.value;
  if (controllerCache === undefined) throw new Error("Controller did not provide its cache map");
  expect(resolverState.primaryCalls).toBe(1);
  expect(resolverState.cachedCalls).toBe(1);
  expect(resolverState.cachedResolverInstance).toBeDefined();
  expect(links.probeCalls[0]?.options).toMatchObject({ maxBytes: 8_192, bypassCache: false, signal: expect.any(AbortSignal) });
  expect(links.readCalls[0]?.options).toMatchObject({ bypassCache: false, signal: expect.any(AbortSignal) });
  expect(controller.snapshot()).toMatchObject({
    status: "ready",
    resolution: {
      status: "ready",
      text: BUILD_U,
      title: "latest readable graph",
      newerUnreadable: { target: "/tmp/newer-unreadable.txt", code: "denied" },
    },
  });
  expect(controllerCache.size).toBe(1);
  expect(controllerCache.get(expectedHydrationCacheKey)).toEqual({ text: BUILD_U, ready: true });
  controller.dispose();
});

it("retires an in-flight hydration without publishing or changing the existing map", async () => {
  const hydrationLink = link({ target: HYDRATION_TARGET });
  const pending = deferred<PluginSessionArtifactResult>();
  const resolverState: HydrationResolverState = { primaryCalls: 0, cachedCalls: 0, cachedResolverInstance: undefined };
  const existingEntry: { readonly text: string; readonly ready: boolean } = { text: SOURCE_STRING, ready: false };
  const controllerCacheRef: { value: Map<string, { readonly text: string; readonly ready: boolean }> | undefined } = { value: undefined };
  const controller = createSessionGraphAvailabilityController({
    createResolver: (options) => {
      controllerCacheRef.value = options.cache;
      options.cache.set(expectedHydrationCacheKey, existingEntry);
      return resolverWithHydrationPrimary(options, hydrationLink, resolverState);
    },
  });
  const links = createLinks(snapshot({ links: [hydrationLink] }));
  links.read = vi.fn<PluginSessionLinks["read"]>((candidate, options) => {
    links.readCalls.push({ link: candidate, options });
    return pending.promise;
  });
  controller.setTarget(target, links);
  controller.setOwners(activeOwners({ dialogVisible: true }));
  await flushMicrotasks();
  const controllerCache = controllerCacheRef.value;
  if (controllerCache === undefined) throw new Error("Controller did not provide its cache map");
  expect(links.readCalls).toHaveLength(1);
  const before = Buffer.from(JSON.stringify([...controllerCache.entries()]));
  const projectionBeforeRetirement = controller.snapshot();
  const signal = links.readCalls[0]?.options?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  controller.dispose();
  const idleProjection = controller.snapshot();
  pending.resolve(hydrationArtifact(hydrationLink));
  await flushMicrotasks();
  expect(signal?.aborted).toBe(true);
  expect(Buffer.from(JSON.stringify([...controllerCache.entries()]))).toEqual(before);
  expect(controllerCache.get(expectedHydrationCacheKey)).toBe(existingEntry);
  expect(resolverState.primaryCalls).toBe(1);
  expect(resolverState.cachedCalls).toBe(0);
  expect(controller.snapshot()).toEqual(idleProjection);
  expect(projectionBeforeRetirement.status).toBe("loading");
});

it("preserves the artifact-present fast path without a second read", async () => {
  const links = createLinks();
  const controller = createSessionGraphAvailabilityController();
  controller.setTarget(target, links);
  controller.setOwners(activeOwners());
  await flushMicrotasks();
  expect(controller.snapshot().status).toBe("ready");
  expect(controller.snapshot().resolution?.artifact?.text).toBe(BUILD_U);
  expect(links.readCalls).toHaveLength(1);
  controller.dispose();
});

it("publishes a hydration read failure using the existing error result", async () => {
  const hydrationLink = link({ target: HYDRATION_TARGET });
  const resolverState: HydrationResolverState = { primaryCalls: 0, cachedCalls: 0, cachedResolverInstance: undefined };
  const links = createLinks(snapshot({ links: [hydrationLink] }));
  links.read = vi.fn<PluginSessionLinks["read"]>((candidate, options) => {
    links.readCalls.push({ link: candidate, options });
    return Promise.resolve(hydrationReadFailure(candidate));
  });
  const controller = createSessionGraphAvailabilityController({
    createResolver: (options) => resolverWithHydrationPrimary(options, hydrationLink, resolverState),
  });
  controller.setTarget(target, links);
  controller.setOwners(activeOwners());
  await flushMicrotasks();
  expect(controller.snapshot()).toMatchObject({
    status: "error",
    resolution: { status: "error", link: hydrationLink, error: { code: "unavailable", message: "hydration read failed" } },
  });
  expect(resolverState.cachedCalls).toBe(0);
  controller.dispose();
});

it("keeps a manual-refresh hydration bypass out of the preexisting controller cache", async () => {
  const hydrationLink = link({ target: HYDRATION_TARGET });
  const resolverState: HydrationResolverState = { primaryCalls: 0, cachedCalls: 0, cachedResolverInstance: undefined };
  const factoryBypassModes: boolean[] = [];
  const controllerCacheRef: { value: Map<string, { readonly text: string; readonly ready: boolean }> | undefined } = { value: undefined };
  const links = createLinks(snapshot({ links: [hydrationLink] }));
  links.read = vi.fn<PluginSessionLinks["read"]>(async (candidate, options) => {
    links.readCalls.push({ link: candidate, options });
    return hydrationArtifact(candidate);
  });
  const controller = createSessionGraphAvailabilityController({
    createResolver: (options) => {
      controllerCacheRef.value = options.cache;
      factoryBypassModes.push(options.bypassCache === true);
      return options.bypassCache === true
        ? resolverWithHydrationPrimary(options, hydrationLink, resolverState)
        : createCachedGraphResolver(options);
    },
  });
  controller.setTarget(target, links);
  controller.setOwners(activeOwners());
  await flushMicrotasks();
  const controllerCache = controllerCacheRef.value;
  if (controllerCache === undefined) throw new Error("Controller did not provide its cache map");
  expect(controllerCache.get(expectedHydrationCacheKey)).toEqual({ text: BUILD_U, ready: true });
  controllerCache.set(expectedHydrationCacheKey, { text: SOURCE_STRING, ready: false });
  const before = Buffer.from(JSON.stringify([...controllerCache.entries()]));

  await controller.refresh();
  await flushMicrotasks();
  expect(factoryBypassModes).toEqual([false, true]);
  expect(links.probeCalls.at(-1)?.options).toMatchObject({ maxBytes: 8_192, bypassCache: true, signal: expect.any(AbortSignal) });
  expect(links.readCalls.at(-1)?.options).toMatchObject({ bypassCache: true, signal: expect.any(AbortSignal) });
  expect(resolverState.primaryCalls).toBe(1);
  expect(resolverState.cachedCalls).toBe(1);
  expect(Buffer.from(JSON.stringify([...controllerCache.entries()]))).toEqual(before);
  expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready", text: BUILD_U } });
  controller.dispose();
});
```

Assert ordinary hydration passes `bypassCache: false` in the cached-resolver factory options and `{ bypassCache: false, signal: activeSignal }` through the hydration probe and read adapters. Assert manual-refresh hydration passes `bypassCache: true` in the factory options and `{ bypassCache: true, signal: activeSignal }` through both adapters, and leaves a preexisting classification map byte-identical because bypass skips cache lookup and writes. For a retired hydration, seed that same key with a preexisting `{ text, ready }` entry, capture `Buffer.from(JSON.stringify([...controllerCache.entries()]))`, retire the operation while its complete read is deferred, then resolve the read. Assert the captured map bytes and the entry object are unchanged, and the retired completion changes neither the current projection nor the published ready state.


Add tests that initial ready and incomplete source snapshots resolve once, project `{ status: "ready" }` or `{ status: "incomplete", incompleteReason }` exactly, retain a ready graph from an incomplete source with its source projection, and do not show a ready dot for idle, loading, error, empty, or incomplete resolution results. Assert `graphLinkSetKey` contains machine ID, session ID, branch epoch, and every link's ID, target, kind, first ordinal, and last ordinal while excluding revision and message count. Assert unchanged link-set revisions do not restart, branch or link identity changes restart, manual refresh waits for `links.refresh()` before the bypass pass, scheduled revalidation waits 30 seconds after settlement and uses bypass, no second pass starts while one is active, a deadline aborts and publishes no positive result, and a visible dialog keeps work active after the rail closes.

- [ ] **Step 2: Run the controller tests before controller edits**

Run the controller test file before changing controller production code. Record any RED result for missing hydration bypass propagation or stale cache publication in the implementer report. A collection or import error is a gate failure and cannot be recorded as a passing stale-retirement test.

```bash
set -o pipefail
npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts 2>&1 | tee /tmp/pi-webui-progress-graph-content-detection-controller-red.log
status=${PIPESTATUS[0]}
if grep -q "hydration\|stale\|cache" /tmp/pi-webui-progress-graph-content-detection-controller-red.log; then
  printf '%s\n' 'Controller hydration/cache evidence captured.'
fi
printf 'Task 6 focused pre-change exit code: %s\n' "$status"
true
```

- [ ] **Step 3: Thread `bypassCache` through hydration and its complete-artifact revalidation**

Change `resolveWithHydration` to accept the active `Operation` and the same cached resolver object returned by `resolverFor`. `startResolution` calls `resolveWithHydration(resolver, candidate, snapshot, probe, read)`. The wrapper closures carry `bypassCache` and `candidate.controller.signal` through both the hydration read and the revalidation probe.

```ts
async function resolveWithHydration(
  resolver: GraphResolver,
  operation: Operation,
  sourceSnapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
): Promise<GraphResolution> {
  const primary = await resolver(sourceSnapshot, probe, read);
  if (primary.status !== "ready" || primary.artifact !== undefined || primary.link === undefined) return primary;
  if (!operationMatchesCurrent(operation)) return primary;

  const hydrationLink = primary.link;
  const artifact = await read(hydrationLink);
  if (!artifact.ok) return { status: "error", link: hydrationLink, error: artifact.error };
  if (!operationMatchesCurrent(operation)) return primary;

  const hydratedSnapshot: PluginSessionLinkSnapshot = { ...sourceSnapshot, links: [hydrationLink] };
  const hydratedRead: PluginSessionLinks["read"] = async () => artifact;
  const checked = await resolver(hydratedSnapshot, probe, hydratedRead);
  if (!operationMatchesCurrent(operation)) return primary;
  if (checked.status !== "ready") return checked;
  return {
    ...checked,
    ...(primary.title === undefined ? {} : { title: primary.title }),
    ...(primary.newerUnreadable === undefined ? {} : { newerUnreadable: primary.newerUnreadable }),
  };
}
```

- [ ] **Step 4: Verify publication and cache ownership at every completion boundary**

Keep `operationMatchesCurrent` as the only positive publication authority. Check the existing `Operation` object, token, abort signal, target key, `PluginSessionLinks` service identity, current snapshot's machine/session/cwd/branch/status/reason/link-set values, active rail-or-dialog ownership, and document visibility before publishing. The current comparison intentionally ignores revision and message count when no replacement pass is needed. The production cached resolver may insert or replace an entry only while its captured `isCurrent()` returns true. A late hydration completion must leave the exact controller-owned map and all preexisting entry bytes unchanged. Bypass hydration must skip classification-cache reads and writes. Retire and abort through the existing `operation` and `candidate.controller` path before replacement work. Clear the classification cache on target replacement. Ensure deadline, source errors, stale results, and refresh supersession cannot restore a ready dot or stale graph.

```ts
function operationMatchesCurrent(candidate: Operation): boolean {
  const currentTarget = target;
  const current = service?.snapshot();
  if (currentTarget === undefined || current === undefined) return false;
  return isActive()
    && operation === candidate
    && candidate.token === nextOperationToken
    && !candidate.controller.signal.aborted
    && targetKey === candidate.targetKey
    && service === candidate.service
    && current.machineId === currentTarget.machineId
    && current.sessionId === currentTarget.sessionId
    && current.sessionCwd === currentTarget.workspacePath
    && current.machineId === candidate.sourceSnapshot.machineId
    && current.sessionId === candidate.sourceSnapshot.sessionId
    && current.branchEpoch === candidate.sourceSnapshot.branchEpoch
    && current.status === candidate.sourceSnapshot.status
    && current.incompleteReason === candidate.sourceSnapshot.incompleteReason
    && graphLinkSetKey(current) === candidate.linkSetKey;
}

// `isActive()` requires a visible rail or dialog and a visible document. A
// message-only revision with the same source status and link-set key remains
// current because `revision` and `messageCount` are not in the comparison.

```

- [ ] **Step 5: Run controller and resolver integration tests**

Run the controller, resolver, and compile gates after the fencing change. The passing result must include target ownership, source projection, refresh ordering, scheduled bypass, deadline, hydration publication, stale completion suppression, and shared resolution identity.

```bash
set -euo pipefail
npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm run typecheck
npx eslint src/client/src/controllers/sessionGraphAvailabilityController.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts
```

Compile both owned controller files, including `sessionGraphAvailabilityController.test.ts`, with `npm run typecheck` before the targeted lint command.

```bash
git add src/client/src/controllers/sessionGraphAvailabilityController.ts src/client/src/controllers/sessionGraphAvailabilityController.test.ts
git commit -m "fix(session-graph): fence stale availability generations"
```

## Task 7: Verify Option A through the real host and plugin boundaries

**Implementer tier:** Standard

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 7 implementer exclusively owns `pi-webui-plugins/session-graph/linkedGraph.test.ts`, `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts`, and `src/client/src/components/PiWebUiApp.activityRail.focus.test.ts`. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 6.

**Files:**

- Modify: `pi-webui-plugins/session-graph/linkedGraph.test.ts:1-749`
- Modify: `pi-webui-plugins/session-graph/pi-webui-plugin.test.ts:1-373`
- Modify: `src/client/src/components/PiWebUiApp.activityRail.focus.test.ts:150-614`

**Interfaces:**

- Consumes: `PluginSessionGraphAvailability = { status: "idle" | "loading" | "empty" | "ready" | "error" | "incomplete"; resolution?: PluginSessionGraphResolution; snapshotRevision?: number; sourceSnapshot?: { status: "ready" | "incomplete"; incompleteReason?: "scan-budget" | "journal-overflow" } }` and `PluginSessionGraphResolution = { status: "empty" | "ready" | "error" | "incomplete"; link?: PluginSessionLink; text?: string; artifact?: PluginSessionArtifactResult & { ok: true }; verified?: boolean; title?: "latest graph" | "latest readable graph"; newerUnreadable?: { target: string; code: PluginSessionArtifactErrorCode }; error?: { code: PluginSessionArtifactErrorCode; message: string; status?: number }; incompleteReason?: "probe-budget" | "read-budget" }`.
- Consumes: `ActivityRailContext` with `state: AppState`, optional `sessionLinks: PluginSessionLinks`, optional `sessionGraphResolution: PluginSessionGraphAvailability`, and `host: { requestRender(): void; close(): void; refreshSessionGraph?: () => Promise<void> }`.
- Consumes: `createSessionGraphAvailabilityController(dependencies?: SessionGraphAvailabilityControllerDependencies): SessionGraphAvailabilityController`, with `setTarget(target: SelectedFeatureTarget | undefined, links: PluginSessionLinks | undefined): void`, `setOwners(owners: { readonly railVisible: boolean; readonly dialogVisible: boolean; readonly documentVisible: boolean }): void`, `refresh(): Promise<void>`, `snapshot(): PluginSessionGraphAvailability`, and `dispose(): void`.
- Consumes: `GraphFixture = { readonly id: string; readonly expected: "ready" | "empty"; readonly text: string }`, plus named `BUILD_U`, `PM_U`, `PIPES`, and `SOURCE_STRING` text constants from Task 1.
- Produces: test evidence that the host owns resolution and `linkedGraphElement.ts` consumes only `ActivityRailContext.sessionGraphResolution`.
- Produces: Option A behavior where the icon remains eligible for an empty result, the availability dot appears only for a current ready graph, and the empty dialog contains exactly `No progress graph found` and `Linked artifacts did not contain a graph.`.

### Add host, plugin, and element integration cases

- [ ] **Step 1: Reuse the complete fixtures corrected by Task 2**

In `pi-webui-plugin.test.ts`, add `PM_U`, `PIPES`, and `SOURCE_STRING` to the existing fixture import and reuse Task 2's typed `graphText: string = BUILD_U` and `graphArtifact` constructor. Add `import { readFileSync } from "node:fs";` in the same file because the source-boundary assertion below reads `linkedGraphElement.ts`. The PM-specific `PM_U` presentation assertion belongs here after Task 3 adds PM parsing.

```ts
// These assertions belong beside the existing host helpers and guard the Task 2 boundary.
const graphText: string = BUILD_U;
expect(graphArtifact(graphLink, graphText).text).toBe(BUILD_U);
expect(graphArtifact(graphLink, graphText).size).toBe(new TextEncoder().encode(BUILD_U).byteLength);
expect(graphText).toBe(BUILD_U);
expect(new TextEncoder().encode(graphText).byteLength).toBeGreaterThan(0);
expect(graphText).not.toContain("Render: #12");
expect(graphText).not.toContain("SESSION SOURCE");
```

- [ ] **Step 2: Add a graph-free real controller integration**

Create a real `SessionGraphAvailabilityController` with a `PluginSessionLinks` fake whose `snapshot()` returns one selected file link, whose `probe()` returns `PIPES`, and whose `read()` returns a successful artifact with `text: SOURCE_STRING`. Call `setTarget(graphControllerTarget, links)`, call `setOwners({ railVisible: true, dialogVisible: true, documentVisible: true })`, await the controller's resolver completion, and assert `controller.snapshot().status === "empty"` and `controller.snapshot().resolution?.status === "empty"`. Render the plugin contribution with `ActivityRailContext.sessionGraphResolution` set to that exact projection and `projectManagerSkillInstalled: true`. Assert `activity.visible(context) === true`, `activity.badge(context) === undefined`, the element heading is exactly `No progress graph found`, the paragraph is exactly `Linked artifacts did not contain a graph.`, and the shadow text contains neither `import sys` nor `Build progress`.

```ts
it("publishes graph-free content as Option A empty through the real host projection", async () => {
  const links = fakeLinks();
  links.probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => ({ ok: true, link: candidate, text: PIPES, bytes: new TextEncoder().encode(PIPES).byteLength, truncated: false }));
  links.read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, SOURCE_STRING));
  const controller = createSessionGraphAvailabilityController();
  controller.setTarget(graphTarget, links);
  controller.setOwners({ railVisible: true, dialogVisible: true, documentVisible: true });
  await vi.waitFor(() => { expect(controller.snapshot().status).toBe("empty"); });
  const projection = controller.snapshot();
  const activity = activatePlugin().contributions.activityRailItems?.[0];
  if (activity?.visible === undefined || activity.badge === undefined) throw new Error("Expected Activity Rail callbacks");
  const context = activityContext(projection, { requestRender: vi.fn(), close: vi.fn() }, links);
  expect(activity.visible(context)).toBe(true);
  expect(activity.badge(context)).toBeUndefined();
  const element = mountGraph(projection, context.host, links);
  expect(element.shadowRoot?.querySelector(".empty-state h2")?.textContent).toBe("No progress graph found");
  expect(element.shadowRoot?.querySelector(".empty-state p")?.textContent).toBe("Linked artifacts did not contain a graph.");
  expect(element.shadowRoot?.textContent).not.toContain("import sys");
  expect(element.shadowRoot?.textContent).not.toContain("Build progress");
  controller.dispose();
});
```

- [ ] **Step 3: Add a valid graph host integration**

Run the real host path with the `BUILD_U` artifact and a successful complete read. Assert `controller.snapshot().status === "ready"`, `controller.snapshot().resolution?.status === "ready"`, `activity.visible(context) === true`, and the badge template contains exactly one `class="activity-rail-availability-dot"` with `aria-hidden="true"`. Assert the element `<pre>.textContent` equals `BUILD_U` byte-for-byte and the exact resolution object is the object referenced by both the badge projection and the dialog projection.

```ts
it("publishes one complete BUILD-U result to both badge and dialog", async () => {
  const links = fakeLinks();
  links.probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => ({ ok: true, link: candidate, text: BUILD_U, bytes: new TextEncoder().encode(BUILD_U).byteLength, truncated: false }));
  links.read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, BUILD_U));
  const controller = createSessionGraphAvailabilityController();
  controller.setTarget(graphTarget, links);
  controller.setOwners({ railVisible: true, dialogVisible: true, documentVisible: true });
  await vi.waitFor(() => { expect(controller.snapshot().status).toBe("ready"); });
  const projection = controller.snapshot();
  const activity = activatePlugin().contributions.activityRailItems?.[0];
  if (activity?.badge === undefined || activity.render === undefined) throw new Error("Expected graph contribution");
  const context = activityContext(projection, { requestRender: vi.fn(), close: vi.fn() }, links);
  const badge = activity.badge(context);
  if (badge === undefined || typeof badge !== "object" || !("strings" in badge)) throw new Error("Expected availability dot");
  expect(badge.strings.join("")).toContain('class="activity-rail-availability-dot"');
  expect(badge.strings.join("")).toContain('aria-hidden="true"');
  const element = mountGraph(projection, context.host, links);
  expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
  expect(context.sessionGraphResolution).toBe(projection);
  controller.dispose();
});
```

- [ ] **Step 4: Pin existing UI state and ownership behavior**

Keep tests for idle, loading, empty, ready, error, and incomplete presentations. In the ready state row, use `BUILD_U` as the literal expected artifact and assert the complete `<pre>.textContent` equals `BUILD_U`; do not compare only the embedded `PROGRESS` substring. Assert refresh delegates to `context.host.refreshSessionGraph`, file targets retain Copy path, HTTP(S) targets retain Open, and the element makes no `snapshot`, `subscribe`, `probe`, `read`, or resolver calls. Preserve the current icon eligibility predicate and accessible name behavior. Add a source-level assertion that `linkedGraphElement.ts` contains no resolver or session-link service invocation, with `readFileSync` imported from `node:fs` in that test module. Exercise the existing `PiWebUiApp` host path that calls `setTarget` when selected machine, workspace, session, archive, or `sessionLinks` changes and calls `setOwners` when rail, dialog, or document visibility changes. Keep the existing preformatted layout, horizontal scrolling, metadata rail, theme-token, focus, and scroll-preservation assertions.

```ts
it("keeps the element presentation-only and refreshes through the host", async () => {
  const links = fakeLinks();
  const refreshSessionGraph = vi.fn(async () => undefined);
  const element = mountGraph({ status: "ready", resolution: readyResolution(graphLink, BUILD_U) }, { requestRender: vi.fn(), close: vi.fn(), refreshSessionGraph }, links);
  expect(links.snapshot).not.toHaveBeenCalled();
  expect(links.subscribe).not.toHaveBeenCalled();
  expect(links.probe).not.toHaveBeenCalled();
  expect(links.read).not.toHaveBeenCalled();
  element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
  await flush();
  expect(refreshSessionGraph).toHaveBeenCalledOnce();
  expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
});

it("keeps the complete PM-U presentation after PM parsing is owned by Task 3", () => {
  const element = mountGraph({ status: "ready", resolution: readyResolution(graphLink, PM_U) });
  expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(PM_U);
  element.remove();
});

it("rejects resolver ownership in the graph element source", () => {
  const source = readFileSync(new URL("./linkedGraphElement.ts", import.meta.url), "utf8");
  expect(source).not.toMatch(/resolveLatestGraph|sessionLinks\.(?:probe|read|snapshot)/u);
});
```

- [ ] **Step 5: Run focused UI and controller tests**

Run the UI, host, controller, and compile gates. The passing result must cover Option A empty and ready states, Activity Rail eligibility, dot gating, dialog text, complete graph rendering, host ownership, and existing focus and scroll behavior.

```bash
set -euo pipefail
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
npm test -- --run pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
npm test -- --run src/client/src/components/PiWebUiApp.activityRail.focus.test.ts
npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts
npm run typecheck
npx eslint pi-webui-plugins/session-graph/linkedGraph.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts src/client/src/components/PiWebUiApp.activityRail.focus.test.ts
```

- [ ] **Step 6: Commit the UI integration coverage**

```bash
git add pi-webui-plugins/session-graph/linkedGraph.test.ts pi-webui-plugins/session-graph/pi-webui-plugin.test.ts src/client/src/components/PiWebUiApp.activityRail.focus.test.ts
git commit -m "test(session-graph): verify empty and ready host projections"
```

## Task 8: Add the patch Changeset and complete acceptance verification

**Implementer tier:** Standard

**Ownership:**
- Lane: `progress-graph-content-detection`.
- Task 8 implementer exclusively owns `.changeset/progress-graph-content-detection.md` in the repository and `/tmp/pi-webui-progress-graph-content-detection-verification/` plus its declared children `browser-workspace/`, `browser-workspace/config.json`, `browser-workspace/data/`, `browser-workspace/chromium/`, `browser-runner.mjs`, `screenshots/`, `browser.json`, `verification.json`, and `verification.md` for verification evidence. These exact paths are the ownership patterns. Review and fix rounds stay within them.

**Depends on:**
- Same-lane predecessor: Task 7.

**Files:**

- Create: `.changeset/progress-graph-content-detection.md`
- Write verification evidence outside the repository under `/tmp/pi-webui-progress-graph-content-detection-verification/`, including `browser-workspace/config.json`, the managed-data tree at `browser-workspace/data/`, the Chromium profile at `browser-workspace/chromium/`, screenshots under `screenshots/`, command logs and JSON under the same root, with the final report at `verification.md` and browser result at `browser.json`. No browser artifact may be created outside this root.

**Interfaces:**

- Consumes: `resolveLatestGraph(snapshot: PluginSessionLinkSnapshot, probe: PluginSessionLinks["probe"], read: PluginSessionLinks["read"]): Promise<GraphResolution>`, `createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph`, `createSessionGraphAvailabilityController(dependencies?: SessionGraphAvailabilityControllerDependencies): SessionGraphAvailabilityController`, `probeSessionLinkUrl(link: PluginSessionLink, maxBytes: number, options?: Pick<PluginSessionProbeOptions, "bypassCache" | "signal">): Promise<PluginSessionProbeResult>`, and `readSessionLinkUrl(link: PluginSessionLink, bypassCache: boolean, signal?: AbortSignal): Promise<PluginSessionArtifactResult>` as committed by Tasks 1 through 7.
- Consumes: the exact fixture status contract `GraphFixture = { readonly id: string; readonly expected: "ready" | "empty"; readonly text: string }`, `BUILD_U: string`, `SOURCE_STRING: string`, `PIPES: string`, and `PM_U: string` from `pi-webui-plugins/session-graph/graphFixtures.testSupport.ts`, plus the exact Option A strings `No progress graph found` and `Linked artifacts did not contain a graph.`.
- Consumes: the installed `typescript` AST API through the Task 3 test `keeps the resolver private and free of runtime integrations`, the Task 1 byte-integrity test and `PINNED_FIXTURE_HASHES: Readonly<Record<string, string>>`, and the existing `PiWebUiApp`, `plugins.register`, `sessionLinks.snapshot/probe/read`, and `skillsConfigApi.list` browser fixture seams. All final cached resolver options use `readonly cache: Map<string, { readonly text: string; readonly ready: boolean }>`, `readonly isCurrent: () => boolean`, and `readonly bypassCache?: boolean`.
- Produces: one file `.changeset/progress-graph-content-detection.md` with package `@hyperdreamer/pi-webui` and patch release type.
- Produces: final evidence for the focused tests, `npm run typecheck`, `npm run lint`, `npm run knip`, `npm run verify:fast`, browser verification when Chromium prerequisites are available, exact changed-path scope, forbidden-import checks, and the Changeset's inclusion in the candidate set.
- Produces: `/tmp/pi-webui-progress-graph-content-detection-verification/verification.json` and `verification.md`, with the exact schema and sections written by Step 8. Command captures are `focused.json`, `repository.json`, `static-scope.json`, `browser-execution.json`, and `handoff.json` in that directory. Every command record contains `id`, `command`, `cwd`, `startedAt`, `finishedAt`, `status`, `exitCode`, `signal`, `error`, `stdoutPath`, and `stderrPath`. The browser's detailed result is `browser.json` and is included in the final report.

### Add the required release fragment

- [ ] **Step 1: Create the patch Changeset**

Create `.changeset/progress-graph-content-detection.md` with exactly this content.

```md
---
"@hyperdreamer/pi-webui": patch
---

Show an empty Session Graph state when linked artifacts do not contain a complete progress graph.
```

- [ ] **Step 2: Run the complete focused suite**

Initialize the evidence directory and command recorder with this executable command from the repository root. It creates the parent directory, resets only this task's JSON result files, and records each command's argv, exit status, timing, stdout file, and stderr file. Preserve all output logs. Run each check below even after a failure so the final report can describe the complete result. A failed check still fails acceptance. Step 6 may commit only after all required checks pass.

```bash
node --input-type=module <<'NODE'
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = "/tmp/pi-webui-progress-graph-content-detection-verification";
mkdirSync(root, { recursive: true });
for (const group of ["focused", "repository", "static-scope", "browser-execution", "handoff"]) {
  writeFileSync(join(root, `${group}.json`), JSON.stringify({ schemaVersion: 1, group, status: "pending", results: [] }, null, 2) + "\n");
}
writeFileSync(join(root, "browser.json"), JSON.stringify({ status: "pending", reason: "Browser command has not run" }, null, 2) + "\n");
writeFileSync(join(root, "scope-details.json"), JSON.stringify({ status: "pending", allowed: [], candidate: [] }, null, 2) + "\n");
writeFileSync(join(root, "capture.mjs"), String.raw`import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const root = "/tmp/pi-webui-progress-graph-content-detection-verification";
const [group, id, command, ...args] = process.argv.slice(2);
assert.ok(["focused", "repository", "static-scope", "browser-execution", "handoff"].includes(group));
assert.match(id, /^[a-z][a-z0-9-]*$/u);
assert.ok(command);
const path = join(root, group + ".json");
const report = JSON.parse(readFileSync(path, "utf8"));
assert.equal(report.group, group);
assert.equal(report.results.some((item) => item.id === id), false, "Duplicate command record");
const stdoutPath = join(root, group + "-" + id + ".stdout.log");
const stderrPath = join(root, group + "-" + id + ".stderr.log");
mkdirSync(dirname(stdoutPath), { recursive: true });
const stdout = openSync(stdoutPath, "w");
const stderr = openSync(stderrPath, "w");
const startedAt = new Date().toISOString();
let result;
try {
  result = spawnSync(command, args, { cwd: process.cwd(), env: process.env, stdio: ["inherit", stdout, stderr] });
} finally {
  closeSync(stdout);
  closeSync(stderr);
}
const row = { id, command: [command, ...args], cwd: process.cwd(), startedAt, finishedAt: new Date().toISOString(), status: result.status === 0 && result.error === undefined ? "pass" : "fail", exitCode: result.status, signal: result.signal, error: result.error?.stack ?? null, stdoutPath, stderrPath };
report.results.push(row);
report.status = report.results.every((item) => item.status === "pass") ? "pass" : "fail";
writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
process.stdout.write(readFileSync(stdoutPath));
process.stderr.write(readFileSync(stderrPath));
console.log(JSON.stringify(row));
process.exitCode = row.status === "pass" ? 0 : 1;
`);
console.log(root);
NODE
```

Run these exact focused commands sequentially. Each invocation writes its result before returning its exit status. Run this block in a shell without automatic exit-on-error and continue through its final line. Step 8 validates every recorded exit status and requires every listed command exactly once.

```bash
set +e
ROOT=/tmp/pi-webui-progress-graph-content-detection-verification
node "$ROOT/capture.mjs" focused fixtures npm test -- --run pi-webui-plugins/session-graph/graphFixtures.test.ts
node "$ROOT/capture.mjs" focused resolver npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts
node "$ROOT/capture.mjs" focused plugin npm test -- --run pi-webui-plugins/session-graph/pi-webui-plugin.test.ts
node "$ROOT/capture.mjs" focused availability npm test -- --run src/client/src/controllers/sessionGraphAvailabilityController.test.ts
node "$ROOT/capture.mjs" focused links npm test -- --run src/client/src/controllers/sessionLinksController.test.ts
node "$ROOT/capture.mjs" focused activity-rail npm test -- --run src/client/src/components/PiWebUiApp.activityRail.focus.test.ts
node "$ROOT/capture.mjs" focused artifact-api npm test -- --run src/client/src/api/parsers.sessionArtifact.test.ts
node "$ROOT/capture.mjs" focused projection npm test -- --run src/shared/sessionLinks.projection.test.ts
node "$ROOT/capture.mjs" focused plugin-api npm test -- --run src/plugin-api.parity.test.ts
```

Expected result is PASS for complete generic trees, PM-U, PM-A, PM-SDD-U, PM-SDD-A, all four workflow-only suffix fixtures, both n/n fixtures, all six unknown-status variants, detached dependency positives and wrong-indentation negatives, long-read fixtures, graph-free false positives, older graph fallback, terminal full-read failure, both budgets, BOM URL transport, empty controller publication, ready controller publication, and stale-generation suppression.

- [ ] **Step 3: Run repository verification commands**

Run the exact repository checks below sequentially without running another full suite concurrently. Continue after a failure so all four result records exist. Step 8 fails acceptance when any record fails.

```bash
set +e
ROOT=/tmp/pi-webui-progress-graph-content-detection-verification
node "$ROOT/capture.mjs" repository typecheck npm run typecheck
node "$ROOT/capture.mjs" repository lint npm run lint
node "$ROOT/capture.mjs" repository knip npm run knip
node "$ROOT/capture.mjs" repository verify-fast npm run verify:fast
```

- [ ] **Step 4: Run static scope checks**

Use the saved base commit and plan digest stamps from Task 1. This command captures the entire static gate. Its candidate set is the union of committed changes from the pinned base, staged changes, unstaged changes, and every current untracked path, plus the required source-plan artifact. It performs no path subtraction. The exact allowlist includes the plan, whose complete bytes must still match the Task 1 stamp.

```bash
node /tmp/pi-webui-progress-graph-content-detection-verification/capture.mjs static-scope scope bash <<'SCOPE'
set -euo pipefail
IFS= read -r BASE_SHA < /tmp/pi-webui-progress-graph-content-detection.base
test -n "$BASE_SHA"
git cat-file -e "$BASE_SHA^{commit}"
export BASE_SHA
sha256sum --check /tmp/pi-webui-progress-graph-content-detection.plan-sha256
python3 - <<'PY'
import json
import os
import subprocess
from pathlib import Path
base = os.environ["BASE_SHA"]
plan = "docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md"
changeset = ".changeset/progress-graph-content-detection.md"
allowed = {
    plan,
    changeset,
    "pi-webui-plugins/session-graph/graphFixtures.testSupport.ts",
    "pi-webui-plugins/session-graph/graphFixtures.test.ts",
    "pi-webui-plugins/session-graph/graphResolver.ts",
    "pi-webui-plugins/session-graph/linkedGraph.test.ts",
    "pi-webui-plugins/session-graph/pi-webui-plugin.test.ts",
    "src/client/src/controllers/sessionGraphAvailabilityController.test.ts",
    "src/client/src/controllers/sessionGraphAvailabilityController.ts",
    "src/client/src/controllers/sessionLinksController.test.ts",
    "src/client/src/controllers/sessionLinksController.ts",
    "src/client/src/components/PiWebUiApp.activityRail.focus.test.ts",
}
def paths(*args):
    return {os.fsdecode(item) for item in subprocess.check_output(["git", *args]).split(b"\0") if item}
committed = paths("diff", "--no-renames", "--name-only", "-z", base, "HEAD")
staged = paths("diff", "--cached", "--no-renames", "--name-only", "-z")
unstaged = paths("diff", "--no-renames", "--name-only", "-z")
untracked = paths("ls-files", "--others", "--exclude-standard", "-z")
candidate = committed | staged | unstaged | untracked | {plan}
assert candidate, "Empty candidate set"
assert Path(plan).is_file(), "Missing source plan"
assert Path(changeset).is_file(), "Missing Changeset"
assert changeset in candidate, "Changeset absent from candidate set"
assert plan in candidate, "Source plan absent from checked artifacts"
assert not candidate - allowed, f"Out-of-scope paths {sorted(candidate - allowed)}"
for path in sorted(untracked | {plan}):
    result = subprocess.run(["git", "diff", "--no-index", "--check", "--", "/dev/null", path], capture_output=True)
    assert result.returncode in (0, 1) and not result.stdout and not result.stderr, f"Whitespace or check error in {path}, {result.stdout!r} {result.stderr!r}"
details = {"baseSha": base, "plan": plan, "committed": sorted(committed), "staged": sorted(staged), "unstaged": sorted(unstaged), "untracked": sorted(untracked), "candidate": sorted(candidate), "allowed": sorted(allowed), "status": "pass"}
Path("/tmp/pi-webui-progress-graph-content-detection-verification/scope-details.json").write_text(json.dumps(details, indent=2) + "\n")
print(json.dumps(details, indent=2))
PY

test -z "$(git diff --name-only "$BASE_SHA" -- src/server/sessiond.ts)"
test -z "$(git diff --cached --name-only -- src/server/sessiond.ts)"
test -z "$(git diff --name-only -- src/server/sessiond.ts)"
npm test -- --run pi-webui-plugins/session-graph/linkedGraph.test.ts -t "keeps the resolver private and free of runtime integrations|rejects the classifier scope negative control"
git diff --exit-code "$BASE_SHA" -- src/plugin-api.ts src/client/src/plugins/types.ts plugin-api.d.ts
/home/henry/.pi/agent/skills/subagent-driven-development/scripts/sdd-state validate-plan "$(realpath docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md)"

if rg -n -e 'T''ODO' -e 'T''BD' -e 'FIX''ME' -e '<place''holder>' pi-webui-plugins/session-graph src/client/src/controllers/sessionGraphAvailabilityController.ts src/client/src/controllers/sessionLinksController.ts; then
  printf '%s\n' 'Placeholder marker found in changed implementation paths.' >&2
  exit 1
fi

git diff --check "$BASE_SHA"
git diff --cached --check
git diff --check
SCOPE
```

The child shell runs every static command under `set -euo pipefail`, and the recorder preserves its exact exit status and output logs. The gate fails on a missing source plan, changed source-plan bytes, missing Changeset, missing base commit, any staged, unstaged, committed, or untracked path outside the exact allowlist, any daemon change, any forbidden classifier import or runtime access, any unexpected public resolver export, any placeholder marker, or whitespace errors. The plan is always a required checked artifact, including when it was already untracked before Task 1. The targeted AST gate from Task 3 analyzes nested imports, requires, dynamic imports, calls, constructions, property and element accesses, aliases, ambient runtime references, and reflective roots. It rejects runtime network, filesystem, child-process, environment, session, PM package, PM protocol, and renderer integrations. All 70 syntactically valid negative controls must fail the gate, and their unchanged baselines must pass. Its exact public-export inventory admits only `GraphResolution`, `resolveLatestGraph`, and `createCachedGraphResolver`, with the existing type alias intact. A failed AST assertion fails the shell block immediately. The API files must remain byte-identical to the pinned base. The candidate set must contain `.changeset/progress-graph-content-detection.md` before the Changeset commit.

- [ ] **Step 5: Run deterministic browser verification through existing host seams**

Run the following Node command from the repository root. It discovers two unused loopback ports, starts `npm run dev:web` and `npm run dev:client` with `--host 127.0.0.1`, the discovered `--port`, and `--strictPort`, then opens the discovered loopback UI URL with Chromium. The API process and Vite receive the same temporary config. It starts no session daemon and changes no selected-session data on disk.

The document-only CDP response supplies an empty test document at the UI origin. All imported components, controllers, fixture data, and the plugin come from this checkout through Vite. Selected-session state, skill availability, and link results are injected through the same `PiWebUiApp`, `plugins.register`, `sessionLinks.snapshot/probe/read`, and skill-catalog seams used in `PiWebUiApp.activityRail.focus.test.ts`. No production-only test hook or new public export is introduced.

The report is `/tmp/pi-webui-progress-graph-content-detection-verification/browser.json`. The browser workspace, runner script, temporary config, managed data, Chromium profile, screenshots, command logs, browser JSON, and final verification reports all live below `/tmp/pi-webui-progress-graph-content-detection-verification/`. A missing Chromium executable, missing native browser library, or sandbox startup failure may be recorded as `unavailable` with the command and diagnostic output. Missing selectors, module errors, a failed dev server, a timeout after browser startup, and assertion failures are failures. They cannot be reported as unavailable. Run all three literal cases `SOURCE-STRING`, `BUILD-U`, and `PM-U` at a 1600 × 900 viewport. The Node orchestration loads the fixture constants, runs a dry pass through the same case-loop before browser startup, and passes each case's complete text, expected status, and probe text into the page runner. The real page-run loop must finish all three cases before `browser.json` is written.

```bash
set -euo pipefail
ROOT=/tmp/pi-webui-progress-graph-content-detection-verification
SCRIPT="$ROOT/browser-runner.mjs"
mkdir -p "$ROOT"
cat > "$SCRIPT" <<'NODE'
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

const repo = process.cwd();
const reportRoot = "/tmp/pi-webui-progress-graph-content-detection-verification";
const reportPath = join(reportRoot, "browser.json");
const work = join(reportRoot, "browser-workspace");
const screenshotRoot = join(reportRoot, "screenshots");
const children = [];
const streams = [];
let connection;
const report = {
  status: "running", viewport: { width: 1600, height: 900 }, ports: null, url: null,
  childEnvironment: null, commands: [], cases: [], caseLoopDryRun: [], reason: null, diagnostic: null,
  prerequisites: [], error: null, temporaryWork: work, screenshots: [],
  cleanup: { workspace: null, assertedUnderRoot: false, errors: [] },
};
const sleep = (milliseconds) => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
function assertUnderReportRoot(path) {
  const root = resolve(reportRoot);
  const candidate = resolve(path);
  assert.equal(candidate === root || candidate.startsWith(`${root}/`), true, `Browser path escaped report root: ${candidate}`);
}
async function waitFor(readValue, label, milliseconds = 30000) {
  const deadline = Date.now() + milliseconds;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await readValue();
      if (value) return value;
    } catch (error) {
      lastError = String(error);
    }
    await sleep(50);
  }
  throw new Error(`${label} timed out${lastError === undefined ? "" : ` after ${lastError}`}`);
}
function start(command, args, logName, env) {
  const logPath = join(reportRoot, logName);
  assertUnderReportRoot(logPath);
  report.commands.push([command, ...args]);
  const output = createWriteStream(logPath);
  streams.push(output);
  const child = spawn(command, args, { cwd: repo, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  child.stdout.pipe(output, { end: false });
  child.stderr.pipe(output, { end: false });
  child.on("error", (error) => { output.write(String(error)); });
  return child;
}
async function runCaseLoop(cases, runOne) {
  const results = [];
  for (const item of cases) results.push(await runOne(item));
  return results;
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolvePromise, reject) => {
    socket.addEventListener("open", resolvePromise, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const handlers = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    const task = pending.get(message.id);
    if (task !== undefined) {
      clearTimeout(task.timer);
      pending.delete(message.id);
      if (message.error) task.reject(new Error(JSON.stringify(message.error)));
      else task.resolve(message.result);
    }
    for (const handler of handlers.get(message.method) ?? []) handler(message.params);
  });
  const call = (method, params = {}) => new Promise((resolvePromise, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout ${method}`));
    }, 45000);
    pending.set(id, { resolve: resolvePromise, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    call,
    on(method, handler) { handlers.set(method, [...(handlers.get(method) ?? []), handler]); },
    close() { socket.close(); },
  };
}

try {
  await mkdir(reportRoot, { recursive: true });
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  await mkdir(screenshotRoot, { recursive: true });
  const fixtureSource = await readFile(join(repo, "pi-webui-plugins/session-graph/graphFixtures.testSupport.ts"), "utf8");
  const fixtureModuleUrl = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(fixtureSource)).toString("base64")}`;
  const fixtures = await import(fixtureModuleUrl);
  const browserCases = [
    { id: "SOURCE-STRING", text: fixtures.SOURCE_STRING, expected: "empty", probeText: fixtures.PIPES },
    { id: "BUILD-U", text: fixtures.BUILD_U, expected: "ready", probeText: fixtures.BUILD_U },
    { id: "PM-U", text: fixtures.PM_U, expected: "ready", probeText: fixtures.PM_U },
  ];
  report.caseLoopDryRun = await runCaseLoop(browserCases, async ({ id, expected }) => ({ id, expected }));
  assert.deepEqual(report.caseLoopDryRun.map(({ id }) => id), ["SOURCE-STRING", "BUILD-U", "PM-U"]);
  for (const path of [reportRoot, work, screenshotRoot, reportPath, join(reportRoot, "browser-runner.mjs")]) assertUnderReportRoot(path);

  assert.equal(typeof WebSocket, "function", "Node must provide WebSocket for CDP");
  const browserCommands = [process.env.CHROME_BIN, "chromium", "chromium-browser", "google-chrome"].filter(Boolean);
  const candidates = browserCommands.map((command) => {
    report.commands.push([command, "--version"]);
    return { command, result: spawnSync(command, ["--version"], { encoding: "utf8" }) };
  });
  report.prerequisites = candidates.map(({ command, result }) => ({
    command: [command, "--version"], status: result.status, stdout: result.stdout ?? "",
    stderr: result.stderr ?? "", error: result.error === undefined ? null : String(result.error),
  }));
  const browser = candidates.find(({ result }) => result.status === 0);
  if (browser === undefined) {
    const onlyMissingPrerequisites = candidates.every(({ result }) => result.error?.code === "ENOENT" || /error while loading shared libraries/iu.test(String(result.stderr)));
    assert.equal(onlyMissingPrerequisites, true, "Chromium failed for a reason outside the allowed prerequisite cases");
    report.status = "unavailable";
    report.reason = "No working Chromium executable or required native library";
  } else {
    const sockets = [createServer(), createServer()];
    await Promise.all(sockets.map((server) => new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise))));
    const [apiPort, uiPort] = sockets.map((server) => server.address().port);
    assert.notEqual(apiPort, uiPort);
    await Promise.all(sockets.map((server) => new Promise((resolvePromise) => server.close(resolvePromise))));
    const configPath = join(work, "config.json");
    const managedDataPath = join(work, "data");
    const chromiumProfilePath = join(work, "chromium");
    for (const path of [configPath, managedDataPath, chromiumProfilePath]) assertUnderReportRoot(path);
    await writeFile(configPath, JSON.stringify({ host: "127.0.0.1", port: apiPort }));
    await mkdir(managedDataPath, { recursive: true });
    const config = JSON.parse(await readFile(configPath, "utf8"));
    assert.deepEqual(config, { host: "127.0.0.1", port: apiPort });

    const childEnv = { ...process.env };
    delete childEnv.PI_WEBUI_HOST;
    delete childEnv.PI_WEBUI_PORT;
    delete childEnv.PORT;
    Object.assign(childEnv, { PI_WEBUI_CONFIG: configPath, PI_WEBUI_DATA_DIR: managedDataPath, NO_COLOR: "1", FORCE_COLOR: "0" });
    assert.equal(childEnv.PI_WEBUI_HOST, undefined);
    assert.equal(childEnv.PI_WEBUI_PORT, undefined);
    assert.equal(childEnv.PORT, undefined);
    assert.equal(childEnv.PI_WEBUI_CONFIG, configPath);
    assert.equal(childEnv.PI_WEBUI_DATA_DIR, managedDataPath);
    report.childEnvironment = {
      PI_WEBUI_HOST: childEnv.PI_WEBUI_HOST ?? null,
      PI_WEBUI_PORT: childEnv.PI_WEBUI_PORT ?? null,
      PORT: childEnv.PORT ?? null,
      PI_WEBUI_CONFIG: childEnv.PI_WEBUI_CONFIG,
      PI_WEBUI_DATA_DIR: childEnv.PI_WEBUI_DATA_DIR,
    };
    start("npm", ["run", "dev:web"], "dev-web.log", childEnv);
    start("npm", ["run", "dev:client", "--", "--host", "127.0.0.1", "--port", String(uiPort), "--strictPort"], "dev-client.log", childEnv);
    const baseUrl = `http://127.0.0.1:${uiPort}/`;
    const apiUrl = new URL(`http://127.0.0.1:${apiPort}/`);
    const uiUrl = new URL(baseUrl);
    assert.equal(apiUrl.hostname, "127.0.0.1");
    assert.equal(apiUrl.port, String(apiPort));
    assert.equal(uiUrl.hostname, "127.0.0.1");
    assert.equal(uiUrl.port, String(uiPort));
    report.ports = { api: apiPort, ui: uiPort, debug: null };
    report.url = baseUrl;
    await waitFor(async () => (await fetch(apiUrl)).status < 500, "API startup", 60000);
    await waitFor(async () => (await fetch(baseUrl)).ok, "Vite startup", 60000);

    start(browser.command, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${chromiumProfilePath}`, "about:blank"], "chromium.log", process.env);
    let debugPort;
    try {
      debugPort = await waitFor(async () => Number((await readFile(join(chromiumProfilePath, "DevToolsActivePort"), "utf8")).split("\n")[0]), "Chromium startup");
    } catch (error) {
      const diagnostic = await readFile(join(reportRoot, "chromium.log"), "utf8").catch(() => "");
      if (!/error while loading shared libraries|No usable sandbox|SUID sandbox|Running as root without --no-sandbox/iu.test(diagnostic)) throw error;
      report.status = "unavailable";
      report.reason = String(error);
      report.diagnostic = diagnostic;
    }

    if (debugPort !== undefined) {
      report.ports.debug = debugPort;
      const targetResponse = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" });
      const devtoolsTarget = await targetResponse.json();
      connection = await connect(devtoolsTarget.webSocketDebuggerUrl);
      const { call } = connection;
      await call("Page.enable");
      await call("Runtime.enable");
      await call("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
      let interceptionFailure;
      connection.on("Fetch.requestPaused", ({ requestId }) => {
        void call("Fetch.fulfillRequest", {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
          body: Buffer.from("<!doctype html><html><body style='margin:0'></body></html>").toString("base64"),
        }).catch((error) => { interceptionFailure = error; });
      });
      await call("Fetch.enable", { patterns: [{ urlPattern: baseUrl, resourceType: "Document", requestStage: "Request" }] });
      await call("Page.navigate", { url: baseUrl });
      await call("Page.bringToFront");
      await waitFor(async () => (await call("Runtime.evaluate", {
        expression: "location.href + '|' + document.readyState", returnByValue: true,
      })).result.value === `${baseUrl}|complete`, "fixture document");
      if (interceptionFailure !== undefined) throw interceptionFailure;
      await call("Fetch.disable");

      const pageRunCase = async function (repoRoot, id, text, expected, probeText) {
        const previousCleanup = window.__graphVerificationCleanup;
        if (typeof previousCleanup === "function") previousCleanup();
        const [{ PiWebUiApp }, { initialAppState }, { skillsConfigApi }, { default: graphPlugin }] = await Promise.all([
          import("/src/components/PiWebUiApp.ts"),
          import("/src/appState.ts"),
          import("/src/api.ts"),
          import("/@fs" + repoRoot + "/pi-webui-plugins/session-graph/pi-webui-plugin.ts"),
        ]);
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const stub = (object, method) => {
          check(typeof object?.[method] === "function", `Missing host seam ${method}`);
          object[method] = async () => undefined;
        };
        const frame = () => new Promise(requestAnimationFrame);
        skillsConfigApi.list = async () => ({ skills: [{
          name: "project-manager", description: "Project manager", filePath: "/skills/pm/SKILL.md",
          baseDir: "/skills/pm", disableModelInvocation: false, sourceInfo: { scope: "user" },
        }] });
        window.fetch = () => new Promise(() => {});

        const app = new PiWebUiApp();
        for (const method of [
          "connectSpeechInputSettings", "synchronizeProjectCatalogPolling", "connectBrowserNotifications",
          "applyPreferredTheme", "connectRealtime", "renegotiateUnreadMachines", "refreshWorkspaceActivity",
          "loadClientConfig", "ensureGatewayPluginsLoaded", "synchronizeWorkspaceTasksObservationForSelectedWorkspace",
          "loadProjectsAndRestoreRoute", "syncWindowTitle",
        ]) stub(app, method);
        stub(app.hostSpeech, "refreshStatus");
        stub(app.recentProjects, "load");
        const project = { id: "project", name: "Project", path: "/work/project", createdAt: "now" };
        const workspace = { id: "workspace", projectId: "project", path: "/work/project", label: "main", isMain: true, isGitRepo: true, isGitWorktree: false };
        const session = { id: "session", cwd: "/work/project", path: "/sessions/session.jsonl", created: "now", modified: "now", firstMessage: "Graph", messageCount: 1 };
        app.state = { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace, selectedSession: session, projectManagerSkillInstalled: true };
        app.appShell.isDesktopActivityRailLayout = true;
        app.appShell.isMobileNavigationLayout = false;
        app.plugins.register({ id: "session-graph", plugin: graphPlugin });

        const link = {
          id: "graph-link", target: "/tmp/progress", kind: "file", sessionId: session.id,
          occurrences: 1, branchEpoch: 1, source: { kind: "assistant" },
          firstOrdinal: { message: 0, part: 0, match: 0 }, lastOrdinal: { message: 0, part: 0, match: 0 },
        };
        const snapshot = {
          revision: 1, status: "ready", machineId: "local", sessionId: session.id,
          sessionCwd: session.cwd, branchEpoch: 1, messageCount: 1, links: [link], truncated: false,
        };
        const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
        const sha256 = [...digestBytes].map((value) => value.toString(16).padStart(2, "0")).join("");
        app.sessionLinks.snapshot = () => snapshot;
        app.sessionLinks.probe = async () => ({ ok: true, link, text: probeText, bytes: new TextEncoder().encode(probeText).byteLength, truncated: false });
        app.sessionLinks.read = async () => ({
          ok: true, link, text, size: new TextEncoder().encode(text).byteLength,
          sha256, fetchedAt: "2026-12-27T00:00:00.000Z", mediaType: "text/plain",
        });
        app.sessionLinks.refresh = async () => undefined;
        document.body.append(app);
        window.__graphVerificationCleanup = () => {
          app.sessionGraphAvailability.dispose();
          app.remove();
        };

        const deadline = performance.now() + 15000;
        let button;
        let rail;
        while (performance.now() < deadline) {
          await app.updateComplete;
          rail = app.renderRoot.querySelector("activity-rail");
          await rail?.updateComplete;
          button = rail?.shadowRoot?.querySelector('.plugin-rail-button[title="Progress graph"]');
          if (button !== null && button !== undefined && app.sessionGraphAvailability.snapshot().status === expected) break;
          await frame();
        }
        check(button !== null && button !== undefined, `Missing Progress graph icon for ${id}`);
        const box = button.getBoundingClientRect();
        check(box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight, `Graph icon is not visible for ${id}`);
        check(getComputedStyle(button).visibility === "visible", `Graph icon is hidden for ${id}`);
        check(button.querySelector('svg[data-icon="graph"]') !== null, `Missing graph SVG for ${id}`);
        const dots = button.querySelectorAll(".activity-rail-availability-dot");
        check(dots.length === (expected === "ready" ? 1 : 0), `Wrong dot count for ${id}`);
        for (const dot of dots) check(dot.getAttribute("aria-hidden") === "true" && dot.textContent === "", "Availability dot must be decorative");
        button.click();
        await app.updateComplete;
        const dialog = app.renderRoot.querySelector("plugin-activity-dialog");
        await dialog?.updateComplete;
        check(dialog?.shadowRoot?.querySelector("dialog.plugin-activity-backdrop")?.open === true, "Dialog did not open");
        const graph = dialog.shadowRoot.querySelector("session-linked-graph");
        check(graph?.shadowRoot !== undefined, "Missing session-linked-graph");
        check(dialog.context.sessionGraphResolution === app.sessionGraphAvailability.snapshot(), "Dialog lost the shared projection");
        if (expected === "empty") {
          check(graph.shadowRoot.querySelector(".empty-state h2")?.textContent === "No progress graph found", "Wrong empty heading");
          check(graph.shadowRoot.querySelector(".empty-state p")?.textContent === "Linked artifacts did not contain a graph.", "Wrong empty paragraph");
          check(graph.shadowRoot.querySelector("pre") === null, "Source was rendered as graph text");
          check(!graph.shadowRoot.textContent.includes("import sys") && !graph.shadowRoot.textContent.includes("Build progress"), "Source leaked into dialog");
        } else {
          check(graph.shadowRoot.querySelector(".ready-state pre")?.textContent === text, `Complete graph text changed for ${id}`);
        }
        return { id, expected, actual: app.sessionGraphAvailability.snapshot().status, dotCount: dots.length, textExact: true };
      };

      const actualRows = await runCaseLoop(browserCases, async ({ id, text, expected, probeText }) => {
        report.commands.push(["CDP", "Runtime.evaluate", "Page.captureScreenshot", id]);
        const expression = `(${pageRunCase.toString()})(${JSON.stringify(repo)},${JSON.stringify(id)},${JSON.stringify(text)},${JSON.stringify(expected)},${JSON.stringify(probeText)})`;
        const evaluated = await call("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression });
        assert.equal(evaluated.exceptionDetails, undefined, JSON.stringify(evaluated.exceptionDetails));
        const row = evaluated.result.value;
        assert.equal(row.id, id);
        const screenshotPath = join(screenshotRoot, `${id}.png`);
        assertUnderReportRoot(screenshotPath);
        const screenshot = await call("Page.captureScreenshot", { format: "png" });
        await writeFile(screenshotPath, Buffer.from(screenshot.data, "base64"));
        const screenshotInfo = await stat(screenshotPath);
        assert.equal(screenshotInfo.isFile(), true);
        assert.ok(screenshotInfo.size > 0);
        report.screenshots.push(screenshotPath);
        return { ...row, screenshotPath };
      });
      report.cases.push(...actualRows);
      await call("Runtime.evaluate", { expression: "window.__graphVerificationCleanup?.(); delete window.__graphVerificationCleanup" });
      assert.deepEqual(actualRows.map(({ actual }) => actual), ["empty", "ready", "ready"]);
      report.status = "pass";
    }
  }
} catch (error) {
  report.status = "fail";
  report.error = error instanceof Error ? error.stack ?? error.message : String(error);
} finally {
  try { connection?.close(); } catch (error) { report.cleanup.errors.push(String(error)); }
  for (const child of children.reverse()) {
    if (child.pid === undefined) continue;
    try { process.kill(-child.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") report.cleanup.errors.push(String(error)); }
    await Promise.race([
      new Promise((resolvePromise) => {
        if (child.exitCode !== null || child.signalCode !== null) resolvePromise();
        else child.once("exit", resolvePromise);
      }),
      sleep(2000),
    ]);
    try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") report.cleanup.errors.push(String(error)); }
  }
  for (const stream of streams) {
    try { await new Promise((resolvePromise) => stream.end(resolvePromise)); }
    catch (error) { report.cleanup.errors.push(String(error)); }
  }
  try {
    for (const path of [reportRoot, work, screenshotRoot, reportPath, join(reportRoot, "browser-runner.mjs")]) assertUnderReportRoot(path);
    report.cleanup.assertedUnderRoot = true;
    if (report.status === "pass") {
      assert.equal((await stat(work)).isDirectory(), true);
      assert.equal((await stat(join(work, "config.json"))).isFile(), true);
      assert.equal((await stat(join(work, "data"))).isDirectory(), true);
      assert.equal((await stat(join(work, "chromium"))).isDirectory(), true);
      assert.equal((await stat(join(reportRoot, "browser-runner.mjs"))).isFile(), true);
      for (const path of report.screenshots) {
        const screenshotInfo = await stat(path);
        assert.equal(screenshotInfo.isFile(), true);
        assert.ok(screenshotInfo.size > 0);
      }
    }
    await rm(work, { recursive: true, force: true });
    report.cleanup.workspace = "removed-after-containment-check";
  } catch (error) {
    report.cleanup.errors.push(error instanceof Error ? error.stack ?? error.message : String(error));
  }
  if (report.cleanup.errors.length > 0 && report.status !== "fail") {
    report.status = "fail";
    report.error = report.cleanup.errors.join("\n");
  }
  report.temporaryWork = work;
  try {
    await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(reportPath);
  } catch (error) {
    console.error(`Could not write browser report ${reportPath}: ${String(error)}`);
    report.status = "fail";
    report.error = `Could not write browser report ${reportPath}: ${String(error)}`;
  }
}
if (report.status === "fail") process.exitCode = 1;
NODE
node "$ROOT/capture.mjs" browser-execution browser-syntax node --check "$SCRIPT"
node "$ROOT/capture.mjs" browser-execution browser node "$SCRIPT"
```

The recorder captures the syntax check and browser-run exit statuses and output in `browser-execution.json`. Step 8 loads the detailed `browser.json`, records its status, dry-run case-loop control, ports, URL, child-environment assertions, executed commands, three case results, screenshots, cleanup assertions, and prerequisite diagnostics, and writes the final report. The command cleans up only its own UI, API, and Chromium process groups, then removes the root-owned browser workspace after asserting its config, data, profile, runner script, and screenshot paths. It retains root-owned command logs, screenshots, browser JSON, and verification reports. No running user service is restarted or stopped.

- [ ] **Step 6: Gate the required evidence and commit the Changeset**

The first command refuses to commit when a focused check, repository check, static check, or attempted browser check failed. The browser may be unavailable only with the prerequisite evidence recorded by Step 5. If a required check failed, skip the commit, still run Steps 7 and 8 to write the failure report, and return the failing evidence to the execution owner.

```bash
set -euo pipefail
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const root = "/tmp/pi-webui-progress-graph-content-detection-verification";
for (const [name, count] of [["focused", 9], ["repository", 4], ["static-scope", 1], ["browser-execution", 2]]) {
  const group = JSON.parse(readFileSync(`${root}/${name}.json`, "utf8"));
  assert.equal(group.status, "pass", `${name} failed`);
  assert.equal(group.results.length, count, `${name} inventory`);
  assert.ok(group.results.every((row) => row.status === "pass" && row.exitCode === 0));
}
const browser = JSON.parse(readFileSync(`${root}/browser.json`, "utf8"));
assert.deepEqual(browser.caseLoopDryRun.map(({ id }) => id), ["SOURCE-STRING", "BUILD-U", "PM-U"]);
assert.ok(["pass", "unavailable"].includes(browser.status));
if (browser.status === "pass") assert.deepEqual(browser.cases.map(({ id, actual }) => [id, actual]), [["SOURCE-STRING", "empty"], ["BUILD-U", "ready"], ["PM-U", "ready"]]);
if (browser.status === "unavailable") assert.ok(browser.reason && (browser.diagnostic || browser.prerequisites?.length));
NODE
git add .changeset/progress-graph-content-detection.md
git commit -m "chore(release): add progress graph content detection changeset"
```

### Final handoff checks

- [ ] **Step 7: Confirm the worktree and operational boundary**

Capture the final worktree and operational-boundary checks with this executable command. The only permitted untracked artifact is this exact source plan. It remains a checked artifact whose bytes must match Task 1. All other current untracked paths fail the gate even if they predated implementation.

```bash
node /tmp/pi-webui-progress-graph-content-detection-verification/capture.mjs handoff worktree bash <<'HANDOFF'
set -euo pipefail
git status --short --untracked-files=all
test -z "$(git diff --name-only)"
test -z "$(git diff --cached --name-only)"
sha256sum --check /tmp/pi-webui-progress-graph-content-detection.plan-sha256
python3 - <<'PY'
import json
import os
import subprocess
from pathlib import Path
plan = "docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md"
base = Path("/tmp/pi-webui-progress-graph-content-detection.base").read_text().strip()
scoped = json.loads(Path("/tmp/pi-webui-progress-graph-content-detection-verification/scope-details.json").read_text())
assert scoped["status"] == "pass"
assert scoped["baseSha"] == base
assert plan in scoped["allowed"] and plan in scoped["candidate"]
def paths(*args):
    return {os.fsdecode(item) for item in subprocess.check_output(["git", *args]).split(b"\0") if item}
untracked = paths("ls-files", "--others", "--exclude-standard", "-z")
assert untracked <= {plan}, f"Unexpected untracked paths {sorted(untracked - {plan})}"
candidate = paths("diff", "--no-renames", "--name-only", "-z", base, "HEAD") | paths("diff", "--cached", "--no-renames", "--name-only", "-z") | paths("diff", "--no-renames", "--name-only", "-z") | untracked | {plan}
assert not candidate - set(scoped["allowed"]), f"Out-of-scope paths {sorted(candidate - set(scoped['allowed']))}"
assert ".changeset/progress-graph-content-detection.md" in candidate
assert "src/server/sessiond.ts" not in candidate
print(json.dumps({"status": "pass", "baseSha": base, "candidate": sorted(candidate), "untracked": sorted(untracked)}, indent=2))
PY
IFS= read -r BASE_SHA < /tmp/pi-webui-progress-graph-content-detection.base
git diff --exit-code "$BASE_SHA" -- src/plugin-api.ts src/client/src/plugins/types.ts plugin-api.d.ts
git diff --check "$BASE_SHA"
HANDOFF
```

- [ ] **Step 8: Write and assert the final JSON and Markdown verification reports**

Run this command even when an earlier required check failed. It creates the report parent directory, loads every captured result, includes the detailed browser result and static candidate set, and writes both final artifacts before asserting acceptance. The JSON has exactly the top-level fields `schemaVersion`, `generatedAt`, `repositoryRoot`, `baseSha`, `headSha`, `plan`, `status`, `focusedSuite`, `repositoryChecks`, `staticScope`, `browser`, `handoff`, `issues`, and `limitations`. The `plan` object has `path`, `sha256`, and `expectedSha256`. Every command group has `schemaVersion`, `group`, `status`, and `results`. `staticScope` also has `details`. `browser` has `execution` and `result`. Step 2 defines all command-record fields. The detailed browser result has `status`, `viewport`, `ports`, `url`, `childEnvironment`, `commands`, `cases`, `caseLoopDryRun`, `reason`, `diagnostic`, `prerequisites`, `error`, `temporaryWork`, `screenshots`, and `cleanup`. Every recorded browser path must remain below `/tmp/pi-webui-progress-graph-content-detection-verification/`, and `cleanup.assertedUnderRoot` must be true.

The Markdown has the exact sections `Outcome`, `Revision and plan`, `Focused suite`, `Repository checks`, `Static scope`, `Browser`, `Handoff`, `Issues`, and `Limitations`. Each command table records its command ID, full argv, status, exit code, stdout path, and stderr path. The stdout logs retain the focused-suite test counts and assertions. The browser section includes prerequisite diagnostics, URL, ports, executed commands, dry-run case-loop IDs, and the three case results, or its evidenced unavailable status. A missing result, missing command record, failed required check, or browser failure makes the report fail. Only Chromium prerequisite unavailability permits browser execution to be omitted.

```bash
set -euo pipefail
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
const root = "/tmp/pi-webui-progress-graph-content-detection-verification";
await mkdir(root, { recursive: true });
const reportPath = join(root, "verification.md");
const jsonPath = join(root, "verification.json");
const issues = [];
const limitations = [];
async function load(name, fallback) {
  try { return JSON.parse(await readFile(join(root, name), "utf8")); }
  catch (error) { issues.push(`Cannot load ${name}, ${String(error)}`); return fallback; }
}
async function group(name, ids) {
  const value = await load(`${name}.json`, { schemaVersion: 1, group: name, status: "fail", results: [] });
  if (value.schemaVersion !== 1 || value.group !== name || !Array.isArray(value.results)) {
    issues.push(`Malformed command group ${name}`);
    return { schemaVersion: 1, group: name, status: "fail", results: [] };
  }
  if (JSON.stringify(value.results.map(({ id }) => id)) !== JSON.stringify(ids)) issues.push(`Command inventory mismatch in ${name}`);
  if (value.status !== "pass") issues.push(`Required command group failed, ${name}`);
  for (const row of value.results) {
    for (const key of ["id", "command", "cwd", "startedAt", "finishedAt", "status", "exitCode", "signal", "error", "stdoutPath", "stderrPath"]) {
      if (!Object.hasOwn(row, key)) issues.push(`Missing ${name}/${row.id} field ${key}`);
    }
    if (row.status !== "pass" || row.exitCode !== 0 || row.signal !== null || row.error !== null) issues.push(`Command failed, ${name}/${row.id}`);
    for (const key of ["stdoutPath", "stderrPath"]) {
      try { assert.equal((await stat(row[key])).isFile(), true); }
      catch { issues.push(`Missing output log for ${name}/${row.id}/${key}`); }
    }
  }
  return value;
}
const focusedSuite = await group("focused", ["fixtures", "resolver", "plugin", "availability", "links", "activity-rail", "artifact-api", "projection", "plugin-api"]);
const repositoryChecks = await group("repository", ["typecheck", "lint", "knip", "verify-fast"]);
const staticCommands = await group("static-scope", ["scope"]);
const staticDetails = await load("scope-details.json", { status: "fail", candidate: [], allowed: [] });
if (staticDetails.status !== "pass") issues.push("Static scope details did not pass");
const browserExecution = await group("browser-execution", ["browser-syntax", "browser"]);
const browserData = await load("browser.json", { status: "fail", error: "Missing browser result" });
const browserResult = {
  status: browserData.status ?? "fail", viewport: browserData.viewport ?? { width: 1600, height: 900 },
  ports: browserData.ports ?? null, url: browserData.url ?? null, childEnvironment: browserData.childEnvironment ?? null,
  commands: browserData.commands ?? [], cases: browserData.cases ?? [], caseLoopDryRun: browserData.caseLoopDryRun ?? [],
  reason: browserData.reason ?? null, diagnostic: browserData.diagnostic ?? null, prerequisites: browserData.prerequisites ?? [],
  error: browserData.error ?? null, temporaryWork: browserData.temporaryWork ?? null, screenshots: browserData.screenshots ?? [], cleanup: browserData.cleanup ?? null,
};
if (JSON.stringify(browserResult.caseLoopDryRun.map(({ id }) => id)) !== JSON.stringify(["SOURCE-STRING", "BUILD-U", "PM-U"])) issues.push("Browser dry-run case-loop inventory mismatch");
if (browserResult.status === "unavailable") {
  if (!browserResult.reason || !(browserResult.diagnostic || browserResult.prerequisites?.length)) issues.push("Browser prerequisite evidence is missing");
  limitations.push(`Browser unavailable, ${browserResult.reason}`);
} else if (browserResult.status === "pass") {
  assert.equal(browserResult.cleanup?.assertedUnderRoot, true, "Browser path containment was not asserted");
  assert.equal(browserResult.childEnvironment?.PI_WEBUI_HOST, null);
  assert.equal(browserResult.childEnvironment?.PI_WEBUI_PORT, null);
  assert.equal(browserResult.childEnvironment?.PORT, null);
  for (const path of [browserResult.temporaryWork, ...(browserResult.screenshots ?? [])]) {
    assert.equal(typeof path, "string");
    assert.equal(path === root || path.startsWith(`${root}/`), true, `Browser evidence escaped root: ${path}`);
  }
  const actual = browserResult.cases?.map(({ id, expected, actual, dotCount, textExact }) => [id, expected, actual, dotCount, textExact]);
  const expected = [["SOURCE-STRING", "empty", "empty", 0, true], ["BUILD-U", "ready", "ready", 1, true], ["PM-U", "ready", "ready", 1, true]];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) issues.push("Browser case results mismatch");
} else issues.push(`Browser failed, ${browserResult.error ?? browserResult.status}`);
const handoff = await group("handoff", ["worktree"]);
const planPath = "docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md";
const planBytes = await readFile(planPath);
const sha256 = createHash("sha256").update(planBytes).digest("hex");
const expectedSha256 = (await readFile("/tmp/pi-webui-progress-graph-content-detection.plan-sha256", "utf8")).trim().split(/\s+/u)[0];
if (sha256 !== expectedSha256) issues.push("Source-plan bytes changed after Task 1");
const report = {
  schemaVersion: 1, generatedAt: new Date().toISOString(), repositoryRoot: process.cwd(),
  baseSha: (await readFile("/tmp/pi-webui-progress-graph-content-detection.base", "utf8")).trim(),
  headSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  plan: { path: planPath, sha256, expectedSha256 }, status: issues.length === 0 ? "pass" : "fail",
  focusedSuite, repositoryChecks, staticScope: { ...staticCommands, details: staticDetails },
  browser: { execution: browserExecution, result: browserResult }, handoff, issues, limitations,
};
const cell = (value) => String(value ?? "null").replaceAll("|", "\\|").replaceAll("\n", " ");
function commands(value) {
  return ["| Check | Command | Status | Exit code | Stdout | Stderr |", "| --- | --- | --- | --- | --- | --- |", ...value.results.map((row) => `| ${cell(row.id)} | ${cell(JSON.stringify(row.command))} | ${cell(row.status)} | ${cell(row.exitCode)} | ${cell(row.stdoutPath)} | ${cell(row.stderrPath)} |`)].join("\n");
}
const markdown = [
  "# Progress graph content detection verification", "", "## Outcome", "", report.status.toUpperCase(), "",
  "## Revision and plan", "", `- Repository ${report.repositoryRoot}`, `- Base commit ${report.baseSha}`, `- Candidate commit ${report.headSha}`, `- Plan ${report.plan.path}`, `- Plan SHA-256 ${sha256}`, `- Expected plan SHA-256 ${expectedSha256}`, "",
  "## Focused suite", "", commands(focusedSuite), "", "## Repository checks", "", commands(repositoryChecks), "",
  "## Static scope", "", commands(staticCommands), "", "```json", JSON.stringify(staticDetails, null, 2), "```", "",
  "## Browser", "", commands(browserExecution), `- Browser dry-run case loop ${JSON.stringify(browserResult.caseLoopDryRun)}`, "", "```json", JSON.stringify(browserResult, null, 2), "```", "",
  "## Handoff", "", commands(handoff), "", "## Issues", "", ...(issues.length ? issues.map((item) => `- ${item}`) : ["None."]), "",
  "## Limitations", "", ...(limitations.length ? limitations.map((item) => `- ${item}`) : ["None."]), "",
].join("\n");
await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n");
await writeFile(reportPath, markdown);
for (const path of [jsonPath, reportPath]) {
  const info = await stat(path);
  assert.ok(info.isFile() && info.size > 0, `Missing or empty verification report ${path}`);
  console.log(path);
}
assert.equal(report.status, "pass", JSON.stringify(issues));
NODE
test -s /tmp/pi-webui-progress-graph-content-detection-verification/verification.json
test -s /tmp/pi-webui-progress-graph-content-detection-verification/verification.md
```

The final implementation handoff reports these artifact paths and the focused suite, repository checks, browser result or evidenced prerequisite unavailability, fixture hashes, and exact static-scope result. None of the commands restarts the session daemon.

### Validate the source plan before PM handoff

Run the command block below from the repository root. It checks every literal Markdown fence, requires every fence to close before the next Markdown heading, and proves the controller parser retains all eight task bodies and their exact commit commands. It invokes the canonical validator by absolute path, compares the validator's digest to the SHA-256 of the actual saved bytes, and reports the historical starting and current values separately. Every command must exit zero before the current source-plan digest is handed back to PM.

```bash
set -euo pipefail
PLAN_PATH="$(realpath docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md)"
export PLAN_PATH
PLAN_REPAIR_START_SHA256=beaf7197bba0f4c22099214cbf8240912ad559ecf290fe64d9256ff631d74267
PLAN_CURRENT_SHA256="$(sha256sum "$PLAN_PATH")"
PLAN_CURRENT_SHA256="${PLAN_CURRENT_SHA256%% *}"
export PLAN_REPAIR_START_SHA256 PLAN_CURRENT_SHA256
python3 - <<'PY'
import os
import re
from pathlib import Path
lines = Path(os.environ["PLAN_PATH"]).read_text().splitlines()
opened = None
fences = 0
for number, line in enumerate(lines, 1):
    if re.match(r"^ {0,3}#{1,6}[ \t]", line) or re.match(r"^- \[ \] \*\*Step [0-9]+:", line):
        assert opened is None, f"Markdown heading or checkbox step at line {number} occurs inside fence opened at {opened}"
    match = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
    if match:
        marker, tail = match.groups()
        if opened is None:
            opened = (marker[0], len(marker), number)
        elif marker[0] == opened[0] and len(marker) >= opened[1] and not tail.strip():
            opened = None
            fences += 1
assert opened is None, f"Unclosed Markdown fence {opened}"
assert fences > 0
print(f"Literal fence balance PASS, {fences} closed blocks")
PY
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePlanText } from "/home/henry/.pi/agent/skills/subagent-driven-development/scripts/lib/plan-policy.mjs";
const path = process.env.PLAN_PATH;
const text = readFileSync(path, "utf8");
const parsed = parsePlanText(text, path);
const raw = [...text.matchAll(/^## Task ([1-9][0-9]*): (.+)$/gmu)];
assert.equal(raw.length, 8);
assert.equal(parsed.tasks.length, raw.length);
for (let index = 0; index < raw.length; index += 1) {
  const task = parsed.tasks[index];
  const rawBody = text.slice(raw[index].index, raw[index + 1]?.index ?? text.length);
  const commits = rawBody.match(/^git commit -m "[^"]+"$/gmu) ?? [];
  assert.equal(task.number, index + 1);
  assert.equal(task.title, raw[index][2]);
  assert.equal(commits.length, 1);
  assert.ok(task.body.includes(commits[0]), `Task ${task.number} lost its exact commit command`);
  assert.ok(task.body.includes("**Ownership:**"));
  assert.ok(task.body.includes("**Depends on:**"));
  assert.ok(task.body.includes("**Files:**"));
  assert.ok(task.body.includes("**Interfaces:**"));
  const dependency = index === 0 ? "Same-lane predecessors: none." : `Same-lane predecessor: Task ${index}.`;
  assert.ok(task.body.includes(dependency));
  console.log(`Task ${task.number} parser body PASS, ${task.body.length} characters`);
}
NODE
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const path = process.env.PLAN_PATH;
const startingSha256 = "beaf7197bba0f4c22099214cbf8240912ad559ecf290fe64d9256ff631d74267";
assert.equal(process.env.PLAN_REPAIR_START_SHA256, startingSha256, "Historical repair start pin");
const currentSha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
assert.equal(currentSha256, process.env.PLAN_CURRENT_SHA256, "Current saved bytes changed during validation");
const validation = JSON.parse(execFileSync("/home/henry/.pi/agent/skills/subagent-driven-development/scripts/sdd-state", ["validate-plan", path], { encoding: "utf8" }));
assert.equal(validation.planDigest, currentSha256, "Canonical validator and actual current bytes must agree");
assert.equal(validation.tasks.length, 8);
console.log(JSON.stringify(validation, null, 2));
console.log(JSON.stringify({ startingSha256, currentSha256, taskCount: validation.tasks.length, status: "pass" }, null, 2));
NODE
sha256sum "$PLAN_PATH"
```

### Replay the executable source-plan parser before PM handoff

Run this dependency-free replay from the repository root after the source-plan validator. It reads the literal fixture code, parser functions, and continuation-regression table directly from this source plan, evaluates them in memory with Node's TypeScript eraser, and applies the exact Task 3 classifier wiring. It neither imports nor rewrites production modules. Both PM-SDD snapshots must produce the literal `ready` result. Every pinned fixture and local ownership variant must match its independently declared status. The direct state-transition checks require every PM/layout boundary and next live-record marker to remain unconsumed for both character sets.

```bash
set -euo pipefail
PLAN_PATH="$(realpath docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md)"
export PLAN_PATH
node --disable-warning=ExperimentalWarning --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
const plan = readFileSync(process.env.PLAN_PATH, "utf8");
const blocks = (section) => [...section.matchAll(/^```ts\n([\s\S]*?)^```$/gmu)].map((match) => match[1]);
const load = (source) => import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source)).toString("base64"));
const fixtureSource = blocks(plan.slice(plan.indexOf("## Task 1:"), plan.indexOf("Create `graphFixtures.test.ts`"))).join("\n");
const fixtures = await load(fixtureSource);
assert.equal(fixtures.ALL_GRAPH_FIXTURES.length, 83);
assert.equal(new Set(fixtures.ALL_GRAPH_FIXTURES.map(({ id }) => id)).size, 83);
assert.deepEqual(Object.keys(fixtures.PINNED_FIXTURE_HASHES).sort(), fixtures.ALL_GRAPH_FIXTURES.map(({ id }) => id).sort());
const parserBlocks = blocks(plan.slice(plan.indexOf("## Task 2:"), plan.indexOf("## Task 4:")));
const parserText = parserBlocks.join("\n");
const names = [
  "inlineDependencySpacingIsValid", "normalizeClassificationLines", "classifyCompleteArtifact", "unwrapOuterFence", "printablePayload",
  "parseTreeBranch", "isTreeEvidenceLine", "treeRuleMatchesFamily", "parseGenericTree", "parsePmHeader",
  "inferPmCharset", "isPmMilestone", "parsePmMilestoneRow", "consumeMilestoneLayout", "parsePmGroupCore", "parsePmGroupRow", "parseExactCommaList", "parseDependencyIds",
  "parseInlineDependencyList", "exactInlineNeedsIndex", "parseMembershipTask", "parseDetachedDependencyList", "sddTaskStateFieldRank",
  "sddTaskStateTextIsValid", "consumeSddTaskState", "consumePmLanesSection", "isPmLogicalBoundary",
  "pmLogicalTextIsValid", "readPmLogicalLine", "parsePmSummary", "isPmCounterLine", "isUnknownStatusContinuation",
  "consumePmNotes", "liveTaskRecordIsValid", "consumeHashRecord", "consumeAvailableLiveRecord",
  "consumeUnavailableLiveRecord", "consumeLiveSection", "consumePmTail", "classifyPmBlock",
];
const functions = names.map((name) => {
  const matches = [...parserText.matchAll(new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, "gmu"))];
  assert.equal(matches.length, 1, `Expected one executable ${name}`);
  return matches[0][0];
});
const constants = [...parserText.matchAll(/^const (?:TREE_[A-Z_]+|PM_MILESTONES|CURSOR_TOKEN|GROUP_STATUS|HASH)(?:\s*:[^=]+)? = [^\n]+/gmu)].map((match) => match[0]);
assert.equal(constants.length, 11);
let source = constants.concat(functions).join("\n\n");
const genericReturn = "return block !== undefined && parseGenericTree(block);";
assert.equal(source.split(genericReturn).length, 2);
source = source.replace(genericReturn, "return block !== undefined && (parseGenericTree(block) || classifyPmBlock(block));");
const parser = await load(`${source}\nexport { classifyCompleteArtifact, normalizeClassificationLines, exactInlineNeedsIndex, parseInlineDependencyList, readPmLogicalLine, parsePmGroupRow, parseDependencyIds };`);
const status = (text) => parser.classifyCompleteArtifact(text) ? "ready" : "empty";
for (const row of [
  "  │    ○ T-019    needs T-018",
  "  │    ○ T-019   needs",
  "  │    ○ T-019   needs ",
  "  │    ○ T-019   needs    ",
  "    |    [ ] T-019    needs T-018",
  "    |    [ ] T-019   needs",
  "    |    [ ] T-019   needs ",
]) {
  assert.equal(parser.normalizeClassificationLines(row), undefined, `Raw malformed dependency ${JSON.stringify(row)}`);
  assert.equal(parser.parseInlineDependencyList([row], 0, row.startsWith("  │") ? 9 : 13), undefined);
  const fixture = row.startsWith("  │") ? fixtures.PM_U : fixtures.PM_A;
  const lines = fixture.split("\n");
  const index = lines.findIndex((line) => line.includes("T-019   needs "));
  assert.ok(index >= 0);
  lines.splice(index, 2, row);
  assert.equal(status(lines.join("\n")), "empty", `Complete artifact rejects ${JSON.stringify(row)}`);
}
for (const { id, text, expected } of fixtures.ALL_GRAPH_FIXTURES) {
  assert.equal(createHash("sha256").update(new TextEncoder().encode(text)).digest("hex"), fixtures.PINNED_FIXTURE_HASHES[id], `${id} byte pin`);
  assert.equal(status(text), expected, `${id} literal outcome`);
  console.log(`${id} expected=${expected} actual=${status(text)}`);
}
assert.equal(status(fixtures.PM_SDD_U), "ready", "PM-SDD-U must remain ready");
assert.equal(status(fixtures.PM_SDD_A), "ready", "PM-SDD-A must remain ready");
const genericCases = [
  ["multiple selected rails", "Build progress\n├─ contracts done\n│\n│\n└─ tests pending\n", "ready"],
  ["orphan selected rail run", "Build progress\n├─ contracts done\n└─ tests pending\n│\n│\n", "empty"],
  ["literal-case meter prefix", "├─ contracts done\n└─ tests pending\nProgress [██] 100%\n", "ready"],
  ["lowercase meter prefix", "├─ contracts done\n└─ tests pending\nprogress [██] 100%\n", "empty"],
  ["case-insensitive heading", "pRoGrEsS graph\n├─ contracts done\n└─ tests pending\n", "ready"],
];
for (const [name, text, expected] of genericCases) assert.equal(status(text), expected, name);
const groupRowCases = [
  ["zero-space label-fraction boundary", "  ├─ ◐ lane compact1/1 [██████████] 100% waiting", "ready"],
  ["bracket-looking label payload", "  ├─ ◐ lane [source] review1/1 [██████████] 100% waiting", "ready"],
  ["evidence with bracket payload", "  ├─ ◐ lane review 1/1 [██████████] 100% waiting  [evidence [inner] value]", "ready"],
  ["permitted additional marker dashes", "  ├── ◐ lane review 1/1 [██████████] 100% waiting", "ready"],
  ["unselected marker dash", "  ├- ◐ lane review 1/1 [██████████] 100% waiting", "empty"],
  ["parenthesized raw group status", "  ├─ ◐ lane review 1/1 [██████████] 100% unknown (legacy)", "empty"],
  ["decimal fraction payload", "  ├─ ◐ lane review 1.5/1 [██████████] 100% waiting", "empty"],
  ["decimal denominator fraction token", "  ├─ ◐ lane review 1/2.5 [██████████] 100% waiting", "empty"],
  ["decimal denominator cannot skip to a later fraction", "  ├─ ◐ lane review 1/2.5 2/3 [██████████] 100% waiting", "empty"],
  ["signed fraction token", "  ├─ ◐ lane review -1/2 [██████████] 100% waiting", "empty"],
  ["signed fraction cannot skip to a later fraction", "  ├─ ◐ lane review -1/2 2/3 [██████████] 100% waiting", "empty"],
  ["malformed fraction-like label before valid fraction", "  ├─ ◐ lane review 1.5 2/3 [██████████] 100% waiting", "empty"],
  ["empty denominator", "  ├─ ◐ lane review 1/ [██████████] 100% waiting", "empty"],
  ["decimal token in fraction position", "  ├─ ◐ lane review 1.5 [██████████] 100% waiting", "empty"],
  ["n/a in fraction position", "  ├─ ◐ lane review n/a [██████████] 33% waiting", "empty"],
];
for (const [name, row, expected] of groupRowCases) {
  assert.equal(parser.parsePmGroupRow(row, "unicode") === undefined ? "empty" : "ready", expected, name);
  const original = "  ├─ ◐ lane review           1/1 [██████████] 100% waiting";
  assert.ok(fixtures.PM_U.includes(original));
  assert.equal(status(fixtures.PM_U.replace(original, row)), expected, `${name} complete artifact`);
}
assert.deepEqual(parser.parseDependencyIds("T-018, T-019"), ["T-018", "T-019"]);
for (const value of ["T-018,T-019", "T-018,  T-019", "T-018, , T-019", "T-018,", ", T-018", ""]) {
  assert.equal(parser.parseDependencyIds(value), undefined, `Malformed exact list ${JSON.stringify(value)}`);
}
const caseBlocks = parserBlocks.filter((block) => block.includes("const pmSddContinuationCases: PmSddContinuationCase[] ="));
assert.equal(caseBlocks.length, 1);
const caseSource = caseBlocks[0].split("\nit.each(pmSddContinuationCases)")[0];
const { pmSddContinuationCases } = await load(`${fixtureSource}\n${caseSource}\nexport { pmSddContinuationCases };`);
assert.equal(pmSddContinuationCases.length, 30);
for (const { name, text, expected } of pmSddContinuationCases) {
  assert.equal(status(text), expected, name);
  console.log(`${name} expected=${expected} actual=${status(text)}`);
}
let transitions = 0;
for (const [charset, fixtureText] of [["unicode", fixtures.PM_SDD_U], ["ascii", fixtures.PM_SDD_A]]) {
  const lines = fixtureText.split("\n");
  const annotation = lines.find((line) => line.startsWith("SDD task state  "));
  const group = lines.find((line) => line.includes("lane review-lane 0/3"));
  const dash = charset === "unicode" ? " — " : " - ";
  assert.ok(annotation !== undefined && group !== undefined);
  const owners = [
    [annotation, { kind: "task-state" }],
    [`LIVE SDD lane review${dash}ACCEPTED PM EVIDENCE`, { kind: "live-record", record: "available-header" }],
    [`LIVE SDD UNAVAILABLE${dash}lane review`, { kind: "live-record", record: "unavailable-header" }],
    [`SDD revision 27${dash}FINAL_REVIEW_PENDING`, { kind: "live-record", record: "revision" }],
    ["SDD run run-1", { kind: "live-record", record: "run" }],
    [`TASK-1 current${dash}IMPLEMENT_RUNNING`, { kind: "live-record", record: "task" }],
    [`State SHA-256 ${"1".repeat(64)}`, { kind: "live-record", record: "hash", prefix: "State SHA-256" }],
    ["1".repeat(64), { kind: "live-record", record: "snapshot" }],
    ["The pinned files changed.", { kind: "unavailable-reason" }],
  ];
  const boundaries = [
    group,
    charset === "unicode" ? " ✓ Audit done" : " [x] Audit done",
    charset === "unicode" ? "  │" : "    |",
    charset === "unicode" ? "───" : "---",
    "PROGRESS  no work items yet",
    `LIVE SDD lane next${dash}LIVE / UNCAPTURED`,
    "LIVE SDD SNAPSHOT SHA-256",
    "! diagnostic note",
  ];
  for (const [first, owner] of owners) {
    for (const boundary of boundaries) {
      const logical = parser.readPmLogicalLine([first, boundary], 0, charset, owner);
      assert.deepEqual(logical, { text: first, nextIndex: 1 }, `${charset} ${owner.kind} must leave ${boundary} unconsumed`);
      transitions += 1;
    }
  }
}
console.log(`Complete fixture replay PASS, 83/83 byte pins and literal outcomes, PM-SDD-U=ready, PM-SDD-A=ready, ${pmSddContinuationCases.length}/30 ownership regressions, ${transitions}/144 boundary transitions`);
NODE
```

### Replay cache migration, syntax, and classifier scope before PM handoff

Run this source-plan replay after the fixture replay. It uses the repository's installed TypeScript package. For a plan-only checkout without `node_modules`, `TYPESCRIPT_MODULE` may identify an existing absolute `typescript.js` path outside the repository. This verification materializes the exact planned parser and cache blocks in memory over the pinned integration baseline. It checks both staged resolver modules with Node syntax validation, runs all 70 scope controls against each stage, executes the exact planned metadata regression against the original and both planned resolver stages, and proves the shortened ready return fails that regression. Negative-control snippets are parsed and inspected without execution. No repository file is created or rewritten.

```bash
set -euo pipefail
PLAN_PATH="$(realpath docs/superpowers/plans/2026-12-27-progress-graph-content-detection.md)"
export PLAN_PATH
node --disable-warning=ExperimentalWarning --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
const typescriptPath = process.env.TYPESCRIPT_MODULE ?? createRequire(`${process.cwd()}/package.json`).resolve("typescript");
const ts = (await import(pathToFileURL(typescriptPath).href)).default;
const plan = readFileSync(process.env.PLAN_PATH, "utf8");
const blocks = (section) => [...section.matchAll(/^```ts\n([\s\S]*?)^```$/gmu)].map((match) => match[1]);
const load = (text) => import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(text)).toString("base64"));
const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `Expected one replacement for ${from.slice(0, 70)}`);
  return text.replace(from, to);
};
const parse = (text) => ts.createSourceFile("graphResolver.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const declaration = (text, name) => {
  const matches = parse(text).statements.filter((node) => node.name?.getText() === name);
  assert.equal(matches.length, 1, `Expected one declaration for ${name}`);
  return matches[0];
};
const fixtureSource = blocks(plan.slice(plan.indexOf("## Task 1:"), plan.indexOf("Create `graphFixtures.test.ts`"))).join("\n");
const fixtures = await load(fixtureSource);
const parserText = blocks(plan.slice(plan.indexOf("## Task 2:"), plan.indexOf("## Task 4:"))).join("\n");
const replay = plan.slice(plan.indexOf("### Replay the executable source-plan parser before PM handoff"));
const namesLiteral = replay.match(/const names = (\[[\s\S]*?\]);/u)?.[1];
assert.ok(namesLiteral !== undefined);
const names = [...namesLiteral.matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
const parserFunctions = names.map((name) => {
  const matches = [...parserText.matchAll(new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, "gmu"))];
  assert.equal(matches.length, 1, name);
  return matches[0][0];
});
const constants = [...parserText.matchAll(/^const (?:TREE_[A-Z_]+|PM_MILESTONES|CURSOR_TOKEN|GROUP_STATUS|HASH)(?:\s*:[^=]+)? = [^\n]+/gmu)].map((match) => match[0]);
assert.equal(constants.length, 11);
const classifierSource = once(constants.concat(parserFunctions).join("\n\n"),
  "return block !== undefined && parseGenericTree(block);",
  "return block !== undefined && (parseGenericTree(block) || classifyPmBlock(block));");
const base = "e42ca305026ab85639fbce6092fa6e225cb83b93";
const original = execFileSync("git", ["show", `${base}:pi-webui-plugins/session-graph/graphResolver.ts`], { encoding: "utf8" });
let task3 = original;
assert.equal([...task3.matchAll(/^const GRAPH_[A-Z_]+ = [^\n]+\n/gmu)].length, 4);
task3 = task3.replace(/^const GRAPH_[A-Z_]+ = [^\n]+\n/gmu, "");
const oldSignals = declaration(task3, "graphSignals");
task3 = task3.slice(0, oldSignals.getStart()) + "function graphSignals(text: string): number { return classifyCompleteArtifact(text) ? 2 : 0; }" + task3.slice(oldSignals.end) + "\n" + classifierSource;
const task4Blocks = blocks(plan.slice(plan.indexOf("## Task 4:"), plan.indexOf("## Task 5:")));
const optionBlock = task4Blocks.filter((block) => block.startsWith("const hasClassificationOptions ="));
const cacheBlock = task4Blocks.filter((block) => block.startsWith("const key = JSON.stringify([link.target,"));
assert.equal(optionBlock.length, 1);
assert.equal(cacheBlock.length, 1);
let task4 = task3;
const wrapper = declaration(task4, "graphSignals");
task4 = task4.slice(0, wrapper.getStart()) + task4.slice(wrapper.end);
const options = declaration(task4, "ClassificationOptions");
task4 = task4.slice(0, options.getStart()) + `interface ClassificationCacheEntry { readonly text: string; readonly ready: boolean }
interface ClassificationOptions { readonly cache: Map<string, ClassificationCacheEntry>; readonly isCurrent: () => boolean; readonly bypassCache?: boolean }` + task4.slice(options.end);
const legacyLoop = declaration(task4, "resolveGraph").body.statements.find(ts.isForOfStatement)?.statement;
assert.ok(legacyLoop !== undefined && ts.isBlock(legacyLoop));
const key = legacyLoop.statements.find((node) => ts.isVariableStatement(node) && node.declarationList.declarations[0]?.name.getText() === "key");
const legacyReady = legacyLoop.statements.find((node) => ts.isIfStatement(node) && node.expression.getText() === "signals >= 2");
assert.ok(key !== undefined && legacyReady !== undefined);
task4 = task4.slice(0, key.getStart()) + cacheBlock[0] + task4.slice(legacyReady.end);
const resolveBody = declaration(task4, "resolveGraph").body;
assert.ok(resolveBody !== undefined);
task4 = task4.slice(0, resolveBody.getStart() + 1) + "\n" + optionBlock[0] + task4.slice(resolveBody.getStart() + 1);
task4 = task4.replaceAll("options?.bypassCache", "resolvedOptions.bypassCache");
const scopeBlocks = blocks(plan).filter((block) => block.startsWith("function assertResolverScope("));
assert.equal(scopeBlocks.length, 1);
const scopeSource = scopeBlocks[0].split('\nit("keeps the resolver private')[0];
const scope = await load(`import assert from "node:assert/strict";\nimport ts from ${JSON.stringify(pathToFileURL(typescriptPath).href)};\n${scopeSource}\nexport { assertResolverScope, RUNTIME_INTEGRATION_CONTROLS };`);
assert.equal(scope.RUNTIME_INTEGRATION_CONTROLS.length, 70);
for (const [name, source, decision] of [["Task 3", task3, "graphSignals"], ["Task 4", task4, "classifyCompleteArtifact"]]) {
  const syntax = spawnSync(process.execPath, ["--check", "--input-type=module"], { input: stripTypeScriptTypes(source), encoding: "utf8" });
  assert.equal(syntax.status, 0, `${name} exact module syntax ${syntax.stderr}`);
  scope.assertResolverScope(source, decision);
  for (const [mechanism, addition] of scope.RUNTIME_INTEGRATION_CONTROLS) {
    const mutated = `${source}\n${addition}\n`;
    const syntactic = ts.transpileModule(mutated, { compilerOptions: { target: ts.ScriptTarget.ESNext }, reportDiagnostics: true });
    assert.equal(syntactic.diagnostics?.length ?? 0, 0, `${mechanism} must be syntactically valid`);
    assert.throws(() => scope.assertResolverScope(mutated, decision), { code: "ERR_ASSERTION" }, mechanism);
  }
  scope.assertResolverScope(source, decision);
  console.log(`${name} exact syntax and classifier scope PASS, 70/70 prohibited mechanisms rejected`);
}
const baselineTests = execFileSync("git", ["show", `${base}:pi-webui-plugins/session-graph/linkedGraph.test.ts`], { encoding: "utf8" });
const helpers = ["linkFor", "snapshotFor", "snapshotWith", "graphProbe", "errorProbe"].map((name) => declaration(baselineTests, name).getText()).join("\n");
const artifactStatement = parse(baselineTests).statements.find((node) => ts.isVariableStatement(node) && node.declarationList.declarations[0]?.name.getText() === "graphArtifact");
assert.ok(artifactStatement !== undefined);
const metadataTest = task4Blocks.flatMap((block) => [...parse(block).statements]).filter((node) => ts.isExpressionStatement(node) && node.getText().includes(')("preserves every ready result field after cache migration for %s"'));
assert.equal(metadataTest.length, 1, "Replay the exact planned metadata test");
async function readyMetadataCheck(source) {
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source)).toString("base64");
  const tests = await load(`import assert from "node:assert/strict";
import { resolveLatestGraph, createCachedGraphResolver } from ${JSON.stringify(moduleUrl)};
const BUILD_U = ${JSON.stringify(fixtures.BUILD_U)};
const nonPmGraphText = BUILD_U;
${helpers}
${artifactStatement.getText()}
const cases = [];
const it = { each: (rows) => (_name, body) => { for (const row of rows) cases.push(() => body(...row)); } };
const expect = (actual) => ({ toStrictEqual: (expected) => assert.deepEqual(actual, expected), toBe: (expected) => assert.equal(actual, expected) });
${metadataTest[0].getText()}
export async function run() { for (const test of cases) await test(); return cases.length; }`);
  assert.equal(await tests.run(), 3);
}
await readyMetadataCheck(original);
await readyMetadataCheck(task3);
await readyMetadataCheck(task4);
const readyPrefix = "if (ready) {\n  const verified = verificationResult(link, artifact);";
assert.ok(cacheBlock[0].includes(readyPrefix));
const brokenCache = once(cacheBlock[0], cacheBlock[0].slice(cacheBlock[0].indexOf(readyPrefix)), 'if (ready) return { status: "ready", link, text: artifact.text, artifact };');
await assert.rejects(() => readyMetadataCheck(once(task4, cacheBlock[0], brokenCache)), { code: "ERR_ASSERTION" });
await readyMetadataCheck(task4);
console.log("Ready metadata replay PASS, original and both planned stages match all 24 ready results, metadata-loss mutation rejected, restored control PASS");
NODE
```

The plan-only repair changes this source plan alone. Keep implementation, tests, package files, the approved design, and the signed-off specification untouched until implementation is separately dispatched. Do not commit this plan-only repair. The task-local commit commands above apply during the later implementation lane.
