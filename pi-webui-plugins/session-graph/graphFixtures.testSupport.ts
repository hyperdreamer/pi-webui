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
