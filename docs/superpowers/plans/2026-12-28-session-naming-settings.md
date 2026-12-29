# Automatic Session Naming Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the deterministic
> subagent-driven-development controller to implement this plan task-by-task.

**Goal:** Add selected-machine automatic session naming controls to Settings with strict configuration boundaries, preserved runtime behavior, and verified immediate application to later naming attempts.

**Architecture:** Centralize naming constants in a browser-safe shared module, then extend the existing selected-machine configuration parser and projections. A pure helper owns complete replacement drafts and naming capability admission, the panel owns editable state, and SettingsDialog owns requests, target generations, and save publication. Keep the existing coordinator, federation proxy, HTTP client, merge helper, and live naming supplier as their current implementation owners and prove their contracts through regressions.

**Tech Stack:** TypeScript, Lit, Fastify, Vitest, jsdom, Changesets, ESLint, Knip, npm, and the existing file-backed configuration mutation coordinator.

### Authority and inspected source

- PM run is `pm-run-20261228-030344-5863f617`.
- Approved design is `docs/superpowers/specs/2026-12-28-session-naming-settings-design.md`, SHA-256 `66936098b764eff7041a9a2243630ce7abd38467e3b035b06af2fa78883565b9`.
- Approved specification is `docs/superpowers/specs/2026-12-28-session-naming-settings-spec.md`, SHA-256 `7f0e07a340034152065ebfd73b0d01da7b7d36cc5bcb4cb2bccd7669b5181fd6`.
- Planning inspected HEAD `ff5efa64fe6b02022842b42b3785c94ecf80e085`. The specification records approved design baseline `a5e9fc753683574c7c567132fd680a25dcdbaef8`. Preserve both provenance records.
- The existing integration worktree is `/data/home/henry-arch/.local/state/pi/project-manager/worktrees/4074842dc9aaf003446194e3e1d1201d34aca2f4bd236012ec3be919dd6e7164/pm-run-20261228-030344-5863f617/integration`. The supplied shorter path without the run directory does not exist. All commands below run from the existing integration worktree or its PM-assigned execution worktree.
- The planner writes only this plan and performs read-only validation. Commit commands below belong to subsequent implementation. This planning task performs no implementation, test-source edits, commits, pushes, builds, publication, or service restarts.
- Source search found no importer of `DEFAULT_SESSION_NAME_PROMPT` or `DEFAULT_SESSION_NAME_MAX_LENGTH` from the generator. Move the definitions without adding generator re-exports. Repeat the search at execution in case the source changed.

### File ownership and task order

| Task | Files and responsibility |
| --- | --- |
| 1 | `src/shared/sessionNaming.ts`, `src/shared/apiTypes.ts`, `src/shared/capabilities.ts`, `src/config.ts`, and `src/server/sessions/sessionNameGenerator.ts` establish constants and capability inventory with their existing tests. |
| 2 | `src/client/src/components/settings/settingsSessionNaming.ts` and its new test own pure drafts, conversion, matching, placeholders, and support. |
| 3 | `src/server/configRoutes.ts` and its test own naming HTTP acceptance, projection, replacement, helper-to-route integration, and real-file malformed-data cases. |
| 4 | `src/client/src/api/parsers.ts`, its test, and `clients.test.ts` own strict browser parsing and existing-client wire/path regressions. |
| 5 | `src/server/machines/machineProxyRoutes.test.ts` and `src/server/app.machines.test.ts` prove existing remote delegation and runtime projection. |
| 6 | `SettingsSessiondPanel.ts`, its test, and `settingsSessiondConfig.test.ts` own the form, DOM events, draft lifecycle, and existing merge regressions. |
| 7 | `SettingsDialog.ts` and `SettingsDialog.sessiond.test.ts` own admission, targeting, request ordering, notice timers, and stale completion suppression. |
| 8 | `src/server/sessions/piSessionService.promptQueue.test.ts` proves live file reload and per-invocation capture without changing the service. |
| 9 | `docs/config.md`, `docs/config.html`, and `.changeset/session-naming-settings.md` finish user guidance and release metadata, followed by integrated verification and the PM's final serial check. |

### Specification coverage

| Specification sections | Implementation and evidence |
| --- | --- |
| 1–3, 8.1 | Tasks 6 and 7 preserve placement, scope, listener behavior, copy, error surfaces, and draft ownership. |
| 4.1–4.3 | Task 1 centralizes exact constants and preserves config and generator behavior. |
| 4.4, 7.1 | Task 4 adds strict response parsing and nested-deployment client tests. |
| 5, 6.2 | Task 2 implements every draft replacement and support-table row. |
| 6.1 | Tasks 1 and 5 prove web-only inventory and effective runtime projection. |
| 6.3–6.4, 8.2–8.3 | Task 7 preserves shared reads and independent controls and closes save/load/target races. |
| 7.2–7.4 | Task 3 covers both route families, exact source-qualified validation, committed snapshots, whole-subtree replacement, and real-file malformed persistence. |
| 7.5 | Task 5 covers exact remote requests, rejection, projection, status, headers, and cancellation behavior. |
| 9 | Tasks 1 and 8 preserve generation behavior, reload config on later requests, and prove captured settings across fallback candidates. |
| 10–10.1 | Task 9 synchronizes canonical docs, selected-machine inventories, reload guidance, and the specified minor Changeset. |
| 11.1–11.8 | Tasks 1–8 own every required test file and case inventory. |
| 12–14 | Task 9 specifies focused tests, types, changed-file lint, explicit Knip, `verify:fast`, the final PM `verify`, scope checks, and installation guidance. |

## Global Constraints

- Follow `docs/superpowers/specs/2026-12-28-session-naming-settings-design.md` at SHA-256 `66936098b764eff7041a9a2243630ce7abd38467e3b035b06af2fa78883565b9` and `docs/superpowers/specs/2026-12-28-session-naming-settings-spec.md` at SHA-256 `7f0e07a340034152065ebfd73b0d01da7b7d36cc5bcb4cb2bccd7669b5181fd6` for PM run `pm-run-20261228-030344-5863f617`.
- Read `.agents/skills/code-quality-architecture/SKILL.md`, `.agents/skills/testing-guide/SKILL.md`, `.agents/skills/documentation-guide/SKILL.md`, and `.agents/skills/changeset-changelog/SKILL.md` for the relevant work.
- There is no new Settings section, HTTP endpoint, runtime dependency, environment variable, project-local setting, or bulk rename operation. Listener configuration stays read-only. `README.md` and `CHANGELOG.md` remain unchanged.
- Preserve the existing `PiWebUiSessionNamingConfig = { prompt?: string; maxLength?: number }`, optional `PiWebUiConfigValues.sessionNaming`, and generic response shape. Add no wire `sessionNamingError`, naming environment flag, effective-defaults field, or revision.
- The sole production constants live in `src/shared/sessionNaming.ts`. `DEFAULT_SESSION_NAME_PROMPT` is exactly `Generate a concise title for a coding-agent chat session. Write the title in the language of the request.`. `DEFAULT_SESSION_NAME_MAX_LENGTH = 60`, `SESSION_NAMING_MAX_LENGTH_LIMIT = 120`, and `SESSION_NAMING_PROMPT_MAX_LENGTH = 2_000`.
- Prompt validation uses trimmed JavaScript string length in UTF-16 code units. Maximum title length uses Unicode code points in the generator. A present blank API prompt is invalid. No API numeric-string coercion, silent clamp, normalization repair, or truncation is added.
- The helper sends a complete `sessionNaming` replacement from both fields. Empty fields omit members, both empty fields send `{ sessionNaming: {} }`, and displayed defaults remain placeholders. Server merge stays top-level replacement.
- Naming remote admission requires matching `machineId`, `ok: true`, a capabilities array, and both `settings.selectedMachine` and `settings.sessionNaming`. Unknown naming support fails closed. Local naming support is unconditional. Existing generic selected-machine support behavior and unrelated granular profile/tool saves remain unchanged.
- `settings.sessionNaming` is web-only, appears in `WEB_RUNTIME_CAPABILITIES`, stays absent from `SESSIOND_RUNTIME_CAPABILITIES`, and has effective requirement `["web"]`.
- Keep browser references application-relative and resolve them once through existing `request()`/URL helpers. Dynamic machine path segments remain encoded. Settings passes `"local"` or the selected remote id explicitly to `configApi`.
- Preserve the existing coordinator and exact committed-snapshot projection. Preserve raw malformed file naming JSON on unrelated writes and replace it only through a defined valid naming update. No extra lock, direct file write, browser/proxy read-before-write merge, daemon persistence RPC, or gateway fallback write is introduced.
- Preserve title eligibility, model fallback, output contract `Return only the title, with no quotes or punctuation wrapper.`, normalization, direct generator argument behavior, archive/active-session/tree-navigation protection, and the fixed 60-code-point deterministic relay budget.
- The exact naming success message is `Automatic session naming saved. Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.`. Unrelated saves retain `Config saved.`.
- Test changed behavior before implementing it. Run the new regression and record the actual failure, then run it after the repair. For preserved behavior that already passes, record that fact and keep the passing control. Do not invent a RED result, change an existing expectation to fit a regression, or substitute helper-only assertions for file-backed/service/DOM boundaries.
- Use real DOM textarea/input/submit events for the naming form in the existing jsdom panel harness. Keep new fakes local and typed. Settle deferred promises and streams, close Fastify and services, restore environment/global/timer stubs, then remove temporary directories. Do not send provider requests or start a daemon.
- `node >=22.19.0` and the existing npm scripts remain unchanged. No package version, dependency, lockfile, approved design/specification, daemon protocol, or federated-route declaration changes belong to this feature.
- Each task has its own focused verification and implementation commit. These commands do not authorize a planning-time commit. Keep task steps unticked because the controller pins plan bytes.
- Run full suites alone on an otherwise idle machine. `npm run verify:fast` is routine integrated verification. The PM runs `npm run verify` after integration and final review. Investigate timeouts with an isolated serial file rerun and rerun the required aggregate check. Raising a timeout alone is insufficient.
- Saved naming settings require no restart. Installing the shared-constant import change in code loaded by the long-lived daemon requires one manual `systemctl --user restart pi-webui-sessiond.service` after delivery. Report that installation requirement separately. Web/API/UI changes use the existing `pi-webui-ui-dev.service` autoreload/restart path. Do not restart services during implementation or planning.

## Task 1: Centralize naming constants and advertise the web-owned capability

**Implementer tier:** Advanced

**Files:**
- Create: `src/shared/sessionNaming.ts`
- Modify: `src/shared/apiTypes.ts:91-118`
- Modify: `src/shared/capabilities.ts:9-85`
- Modify: `src/config.ts:1-15`
- Modify: `src/config.ts:521-570`
- Modify: `src/server/sessions/sessionNameGenerator.ts:1-22`
- Test: `src/shared/capabilities.test.ts`
- Test: `src/config.test.ts`
- Test: `src/server/sessions/sessionNameGenerator.test.ts`

**Interfaces:**
- Consumes: `parseSessionNamingConfig(value: unknown, path: string): PiWebUiSessionNamingConfig`, `savePiWebUiConfig(config: PiWebUiConfig, options?: SavePiWebUiConfigOptions): LoadedPiWebUiConfig`, and `loadPiWebUiConfig(options?: LoadOptions): LoadedPiWebUiConfig` from `src/config.ts`. `PiWebUiSessionNamingConfig` has optional `prompt: string` and `maxLength: number` members.
- Consumes: `generateShortSessionName<TApi extends Api>(streamFn: StreamFn, model: Model<TApi>, firstMessage: string, options?: SessionNameOptions): Promise<SessionNameGeneration>`, `shortenSessionName(value: string, maxLength?: number): string`, and existing generator test helpers `fakeModel`, `streamThatCompletes`, and `completedMessageStream`.
- Consumes: `effectivePiWebUiCapabilities(components: Partial<Record<PiWebUiServiceComponent, Pick<PiWebUiRuntimeComponent, "available" | "capabilities">>>): PiWebUiCapability[]` and `parseKnownPiWebUiCapabilities(value: unknown): PiWebUiCapability[] | undefined` from `src/shared/capabilities.ts`.
- Produces: `DEFAULT_SESSION_NAME_PROMPT: string`, `DEFAULT_SESSION_NAME_MAX_LENGTH: 60`, `SESSION_NAMING_MAX_LENGTH_LIMIT: 120`, and `SESSION_NAMING_PROMPT_MAX_LENGTH: 2000` from `src/shared/sessionNaming.ts`.
- Produces: `PI_WEBUI_CAPABILITIES.sessionNamingSettings = "settings.sessionNaming"`, included in the derived `PiWebUiCapability` union and web inventory, with a web-only effective requirement. Existing config/generator signatures and behaviors remain unchanged.

- [ ] **Step 1** Add constants/capability regressions before creating the shared module. In `capabilities.test.ts`, import `isPiWebUiCapability` as well as the existing inventory helpers and add these tests.

```ts
it("owns session naming settings in the web runtime", () => {
  const capability = PI_WEBUI_CAPABILITIES.sessionNamingSettings;
  expect(capability).toBe("settings.sessionNaming");
  expect(isPiWebUiCapability(capability)).toBe(true);
  expect(parseKnownPiWebUiCapabilities([capability, "future.capability"]))
    .toEqual([capability]);
  expect(WEB_RUNTIME_CAPABILITIES).toContain(capability);
  expect(SESSIOND_RUNTIME_CAPABILITIES).not.toContain(capability);
  for (const sessiond of [undefined, { available: false, capabilities: [] }, { available: true, capabilities: [] }]) {
    expect(effectivePiWebUiCapabilities({
      web: { available: true, capabilities: [capability] },
      ...(sessiond === undefined ? {} : { sessiond }),
    })).toContain(capability);
  }
  for (const web of [undefined, { available: false, capabilities: [capability] }, { available: true, capabilities: [] }]) {
    expect(effectivePiWebUiCapabilities({
      ...(web === undefined ? {} : { web }),
      sessiond: { available: true, capabilities: [capability] },
    })).not.toContain(capability);
  }
});
```

In `config.test.ts`, import `parseSessionNamingConfig` and the shared limits. Extend the existing naming block around lines 189–246 with explicit valid cases, direct invalid inputs, writer validation, raw retention, and clearing.

```ts
it.each([
  {}, { prompt: "Use Chinese" }, { maxLength: 1 }, { maxLength: 60 },
  { maxLength: SESSION_NAMING_MAX_LENGTH_LIMIT },
  { prompt: "  Use Chinese  ", maxLength: 12 },
  { prompt: "x".repeat(SESSION_NAMING_PROMPT_MAX_LENGTH), maxLength: 120 },
  { prompt: "𠮷".repeat(1000) },
])("round-trips naming overrides %j", (input) => {
  const expected = parseSessionNamingConfig(input, configPath);
  savePiWebUiConfig({ port: 9000, sessionNaming: input }, testOptions());
  const loaded = loadPiWebUiConfig(testOptions());
  expect(loaded.config).toMatchObject({ port: 9000, sessionNaming: expected });
  expect(loaded.sessionNamingError).toBeUndefined();
});

it.each([
  null, [], "x", 1, true, { future: true }, { prompt: null },
  { prompt: 1 }, { prompt: true }, { prompt: [] }, { prompt: {} },
  { prompt: "" }, { prompt: " \n " }, { prompt: "x".repeat(2001) },
  { prompt: "𠮷".repeat(1001) }, { maxLength: null }, { maxLength: "12" },
  { maxLength: true }, { maxLength: [] }, { maxLength: {} },
  { maxLength: 0 }, { maxLength: -1 }, { maxLength: 1.5 },
  { maxLength: 121 }, { maxLength: NaN }, { maxLength: Infinity },
  { maxLength: -Infinity },
].map((value, index) => ({ value, index })))
("rejects explicit invalid naming case $index before writing", async ({ value }) => {
  savePiWebUiConfig({ port: 8808 }, testOptions());
  const before = await readFile(configPath, "utf8");
  expect(() => parseSessionNamingConfig(value, configPath))
    .toThrow(`: ${configPath}`);
  const config: PiWebUiConfig = {};
  Object.assign(config, { sessionNaming: value });
  expect(() => savePiWebUiConfig(config, testOptions())).toThrow("sessionNaming");
  expect(await readFile(configPath, "utf8")).toBe(before);
});

it("clears malformed naming while preserving unrelated file values", async () => {
  const raw = { maxLength: "12", future: true };
  await writeFile(configPath, JSON.stringify({ port: 8808, future: { enabled: true }, sessionNaming: raw }));
  const malformed = loadPiWebUiConfig(testOptions());
  expect(malformed.config).not.toHaveProperty("sessionNaming");
  expect(malformed.sessionNamingError).toContain("sessionNaming");
  savePiWebUiConfig({ ...malformed.config, port: 9000 }, testOptions());
  expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
    port: 9000, future: { enabled: true }, sessionNaming: raw,
  });
  savePiWebUiConfig({ ...loadPiWebUiConfig(testOptions()).config, sessionNaming: {} }, testOptions());
  expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
    port: 9000, future: { enabled: true }, sessionNaming: {},
  });
  const loaded = loadPiWebUiConfig(testOptions());
  expect(loaded.config.sessionNaming).toEqual({});
  expect(loaded.sessionNamingError).toBeUndefined();
});
```

Retain current source-qualified error assertions and lenient file-load cases. Add `{ prompt: undefined, maxLength: undefined }` as a direct parser case returning a fresh `{}`. Verify unknown-key rejection precedes invalid member validation by passing `{ future: true, prompt: 1 }` and checking the JSON-quoted key message.

In `sessionNameGenerator.test.ts`, import both defaults from `../../shared/sessionNaming.js` and add a shared-default regression using the existing real stream helper.

```ts
it("uses shared defaults without changing the output contract or direct cap behavior", async () => {
  expect(DEFAULT_SESSION_NAME_PROMPT).toBe("Generate a concise title for a coding-agent chat session. Write the title in the language of the request.");
  expect(DEFAULT_SESSION_NAME_MAX_LENGTH).toBe(60);
  const stream = vi.fn<StreamFn>(streamThatCompletes("名".repeat(140)));
  await expect(generateShortSessionName(stream, fakeModel(), "Name this"))
    .resolves.toEqual({ ok: true, title: "名".repeat(60) });
  expect(stream.mock.calls[0]?.[1].messages[0]).toMatchObject({
    role: "system",
    content: `${DEFAULT_SESSION_NAME_PROMPT}\nReturn only the title, with no quotes or punctuation wrapper.`,
  });
  await expect(generateShortSessionName(stream, fakeModel(), "Name this", { prompt: "Use Chinese", maxLength: 12 }))
    .resolves.toEqual({ ok: true, title: "名".repeat(12) });
  expect(stream.mock.calls[1]?.[1].messages[0]).toMatchObject({
    content: "Use Chinese\nReturn only the title, with no quotes or punctuation wrapper.",
  });
  expect(shortenSessionName("名".repeat(140), 130)).toBe("名".repeat(130));
  expect(Array.from(shortenSessionName("𠮷".repeat(61)))).toHaveLength(60);
});
```

- [ ] **Step 2** Run the new tests and record the missing shared-module/capability failure before production edits.

```bash
npm test -- --run src/shared/capabilities.test.ts src/config.test.ts src/server/sessions/sessionNameGenerator.test.ts
rg -n 'DEFAULT_SESSION_NAME_(PROMPT|MAX_LENGTH)|SESSION_NAMING_(MAX_LENGTH_LIMIT|PROMPT_MAX_LENGTH)' src
```

- [ ] **Step 3** Create the shared module with exactly the following code, remove the duplicate constant declarations from config and generator, and import the needed values using server `.js` import conventions.

```ts
export const DEFAULT_SESSION_NAME_PROMPT =
  "Generate a concise title for a coding-agent chat session. Write the title in the language of the request.";

export const DEFAULT_SESSION_NAME_MAX_LENGTH = 60;
export const SESSION_NAMING_MAX_LENGTH_LIMIT = 120;
export const SESSION_NAMING_PROMPT_MAX_LENGTH = 2_000;
```

Add `sessionNamingSettings: "settings.sessionNaming",` beside `selectedMachineSettings` in `apiTypes.ts`. Add `PI_WEBUI_CAPABILITIES.sessionNamingSettings,` only to `WEB_RUNTIME_CAPABILITIES` and add `[PI_WEBUI_CAPABILITIES.sessionNamingSettings]: ["web"],` to `EFFECTIVE_CAPABILITY_REQUIREMENTS`. Keep generator `SESSION_NAME_OUTPUT_CONTRACT`, `resolveMaxLength`, relay handling, and all parser logic/messages unchanged. If a repeat source search discovers a new importer requiring the old generator path, migrate it to the shared module when within this feature's scope and record that actual file in the task evidence.

- [ ] **Step 4** Verify behavior, sole definitions, types, and lint before committing.

```bash
npm test -- --run src/shared/capabilities.test.ts src/config.test.ts src/server/sessions/sessionNameGenerator.test.ts
npm run typecheck
npx eslint src/shared/sessionNaming.ts src/shared/apiTypes.ts src/shared/capabilities.ts src/shared/capabilities.test.ts src/config.ts src/config.test.ts src/server/sessions/sessionNameGenerator.ts src/server/sessions/sessionNameGenerator.test.ts
rg -n '^(export )?const (DEFAULT_SESSION_NAME_PROMPT|DEFAULT_SESSION_NAME_MAX_LENGTH|SESSION_NAMING_MAX_LENGTH_LIMIT|SESSION_NAMING_PROMPT_MAX_LENGTH)' src --glob '!*.test.ts'
git diff --check
```

Expect the four production definitions only in the new shared module and all focused tests passing. New helper exports introduced by later tasks must have real consumers before final Knip verification. Do not add lint or Knip ignores.

- [ ] **Step 5** Commit the implementation changes only.

```bash
git add src/shared/sessionNaming.ts src/shared/apiTypes.ts src/shared/capabilities.ts src/shared/capabilities.test.ts src/config.ts src/config.test.ts src/server/sessions/sessionNameGenerator.ts src/server/sessions/sessionNameGenerator.test.ts
git commit -m "feat(settings): define shared naming constants and capability"
```

## Task 2: Implement pure naming drafts and selected-target support

**Implementer tier:** Standard

**Files:**
- Create: `src/client/src/components/settings/settingsSessionNaming.ts`
- Test: `src/client/src/components/settings/settingsSessionNaming.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_SESSION_NAME_PROMPT: string`, `DEFAULT_SESSION_NAME_MAX_LENGTH: 60`, `SESSION_NAMING_MAX_LENGTH_LIMIT: 120`, and `SESSION_NAMING_PROMPT_MAX_LENGTH: 2000` from Task 1's `src/shared/sessionNaming.ts`.
- Consumes: `PI_WEBUI_CAPABILITIES.selectedMachineSettings = "settings.selectedMachine"` and Task 1's `PI_WEBUI_CAPABILITIES.sessionNamingSettings = "settings.sessionNaming"` through `../../../../shared/capabilities`.
- Consumes: `SettingsMachineTarget = { id: string; name: string; kind: "local" | "remote" }`, `SelectedMachineSettingsSupport = { state: "supported" | "unsupported" | "unknown"; message?: string }`, and `selectedMachineSettingsUnavailableMessage(target: SettingsMachineTarget): string` from `settingsMachineTarget.ts`. `MachineRuntime` has `machineId: string`, `ok: boolean`, and optional `capabilities: PiWebUiCapability[]`.
- Produces: `SessionNamingConfigDraft = { prompt: string; maxLength: string }`, `SessionNamingSettingsSupport = SelectedMachineSettingsSupport`, and `SESSION_NAMING_PLACEHOLDERS: Readonly<SessionNamingConfigDraft>`.
- Produces: `emptySessionNamingConfigDraft(): SessionNamingConfigDraft`, `sessionNamingDraftFromConfig(config: PiWebUiConfigValues["sessionNaming"]): SessionNamingConfigDraft`, `sessionNamingConfigPatchFromDraft(draft: SessionNamingConfigDraft): { sessionNaming: PiWebUiSessionNamingConfig }`, `sessionNamingDraftMatchesConfig(draft: SessionNamingConfigDraft, config: PiWebUiConfigValues["sessionNaming"]): boolean`, and `sessionNamingSettingsSupport(target: SettingsMachineTarget, runtime: Pick<MachineRuntime, "machineId" | "ok" | "capabilities"> | undefined): SessionNamingSettingsSupport`.

- [ ] **Step 1** Create the helper test with Vitest imports, all six value exports from `./settingsSessionNaming`, shared capability imports, and a type import of `MachineRuntime` from `../../api`. Use the following table-driven tests.

```ts
const complete = { prompt: "Use Chinese", maxLength: 12 };
const remote = { id: "remote-a", name: "Lab Mac", kind: "remote" as const };
const unavailable = "Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.";
const route = PI_WEBUI_CAPABILITIES.selectedMachineSettings;
const naming = PI_WEBUI_CAPABILITIES.sessionNamingSettings;

it("keeps defaults as display-only placeholders", () => {
  expect(SESSION_NAMING_PLACEHOLDERS).toEqual({
    prompt: "Generate a concise title for a coding-agent chat session. Write the title in the language of the request.",
    maxLength: "60",
  });
  expect(emptySessionNamingConfigDraft()).toEqual({ prompt: "", maxLength: "" });
  expect(emptySessionNamingConfigDraft()).not.toBe(emptySessionNamingConfigDraft());
  expect(sessionNamingConfigPatchFromDraft(sessionNamingDraftFromConfig(undefined)))
    .toEqual({ sessionNaming: {} });
});

it.each([
  { config: undefined, draft: { prompt: "", maxLength: "" } },
  { config: {}, draft: { prompt: "", maxLength: "" } },
  { config: { prompt: "Use Chinese" }, draft: { prompt: "Use Chinese", maxLength: "" } },
  { config: { maxLength: 12 }, draft: { prompt: "", maxLength: "12" } },
  { config: complete, draft: { prompt: "Use Chinese", maxLength: "12" } },
])("initializes only configured fields $config", ({ config, draft }) => {
  expect(sessionNamingDraftFromConfig(config)).toEqual(draft);
});

it.each([
  { prompt: "", maxLength: "", expected: {} },
  { prompt: "", maxLength: "12", expected: { maxLength: 12 } },
  { prompt: "Use Chinese", maxLength: "", expected: { prompt: "Use Chinese" } },
  { prompt: " \n ", maxLength: " \t ", expected: {} },
  { prompt: "  Use Chinese  ", maxLength: "", expected: { prompt: "Use Chinese" } },
  { prompt: "", maxLength: "20", expected: { maxLength: 20 } },
  { prompt: "Use Chinese", maxLength: "12", expected: complete },
  { prompt: "", maxLength: "60", expected: { maxLength: 60 } },
  { prompt: "", maxLength: " 1 ", expected: { maxLength: 1 } },
  { prompt: "", maxLength: "120", expected: { maxLength: 120 } },
  { prompt: "", maxLength: "1e2", expected: { maxLength: 100 } },
  { prompt: "", maxLength: "12.0", expected: { maxLength: 12 } },
  { prompt: "x".repeat(2000), maxLength: "", expected: { prompt: "x".repeat(2000) } },
  { prompt: "𠮷".repeat(1000), maxLength: "", expected: { prompt: "𠮷".repeat(1000) } },
])("builds a complete replacement from $prompt and $maxLength", ({ prompt, maxLength, expected }) => {
  expect(sessionNamingConfigPatchFromDraft({ prompt, maxLength }))
    .toEqual({ sessionNaming: expected });
});

it.each(["bad", "1.5", "0", "-1", "121", "NaN", "Infinity", "-Infinity"])
("rejects invalid numeric draft %s without clearing it", (maxLength) => {
  const draft = { prompt: "Use Chinese", maxLength };
  expect(() => sessionNamingConfigPatchFromDraft(draft))
    .toThrow("Maximum title length must be an integer from 1 to 120.");
  expect(draft.maxLength).toBe(maxLength);
  expect(sessionNamingDraftMatchesConfig(draft, complete)).toBe(false);
});

it.each(["x".repeat(2001), "𠮷".repeat(1001)])("rejects an overlong UTF-16 prompt", (prompt) => {
  expect(() => sessionNamingConfigPatchFromDraft({ prompt, maxLength: "" }))
    .toThrow("Title instruction must be at most 2000 characters.");
});

it("matches normalized values and treats absent and empty config equally", () => {
  expect(sessionNamingDraftMatchesConfig({ prompt: "", maxLength: "" }, undefined)).toBe(true);
  expect(sessionNamingDraftMatchesConfig({ prompt: " \n ", maxLength: "" }, {})).toBe(true);
  expect(sessionNamingDraftMatchesConfig({ prompt: " Use Chinese ", maxLength: " 12 " }, complete)).toBe(true);
  expect(sessionNamingDraftMatchesConfig({ prompt: "Other", maxLength: "12" }, complete)).toBe(false);
  expect(sessionNamingDraftMatchesConfig({ prompt: "Use Chinese", maxLength: "13" }, complete)).toBe(false);
});

it("admits local naming with missing or failed runtime", () => {
  const local = { id: "local", name: "local", kind: "local" as const };
  expect(sessionNamingSettingsSupport(local, undefined)).toEqual({ state: "supported" });
  expect(sessionNamingSettingsSupport(local, { machineId: "local", ok: false })).toEqual({ state: "supported" });
});

it.each([
  { runtime: undefined, state: "unknown" },
  { runtime: { machineId: "remote-a", ok: false, capabilities: [route, naming] }, state: "unknown" },
  { runtime: { machineId: "wrong", ok: true, capabilities: [route, naming] }, state: "unknown" },
  { runtime: { machineId: "remote-a", ok: true }, state: "unknown" },
  { runtime: { machineId: "remote-a", ok: true, capabilities: [] }, state: "unsupported" },
  { runtime: { machineId: "remote-a", ok: true, capabilities: [route] }, state: "unsupported" },
  { runtime: { machineId: "remote-a", ok: true, capabilities: [naming] }, state: "unsupported" },
  { runtime: { machineId: "remote-a", ok: true, capabilities: [route, naming] }, state: "supported" },
] satisfies { runtime: Pick<MachineRuntime, "machineId" | "ok" | "capabilities"> | undefined; state: string }[])
("checks remote naming ownership and both capabilities $state", ({ runtime, state }) => {
  const support = sessionNamingSettingsSupport(remote, runtime);
  expect(support).toEqual(state === "supported" ? { state } : { state, message: unavailable });
});
```

- [ ] **Step 2** Run `npm test -- --run src/client/src/components/settings/settingsSessionNaming.test.ts` and record failure because the helper module does not yet exist.

- [ ] **Step 3** Create the helper module with these complete contracts and implementation.

```ts
import type { MachineRuntime, PiWebUiConfigValues } from "../../api";
import type { PiWebUiSessionNamingConfig } from "../../../../shared/apiTypes";
import { PI_WEBUI_CAPABILITIES } from "../../../../shared/capabilities";
import { DEFAULT_SESSION_NAME_MAX_LENGTH, DEFAULT_SESSION_NAME_PROMPT, SESSION_NAMING_MAX_LENGTH_LIMIT, SESSION_NAMING_PROMPT_MAX_LENGTH } from "../../../../shared/sessionNaming";
import { selectedMachineSettingsUnavailableMessage, type SelectedMachineSettingsSupport, type SettingsMachineTarget } from "./settingsMachineTarget";

export interface SessionNamingConfigDraft {
  prompt: string;
  maxLength: string;
}

export type SessionNamingSettingsSupport = SelectedMachineSettingsSupport;

export const SESSION_NAMING_PLACEHOLDERS: Readonly<SessionNamingConfigDraft> = {
  prompt: DEFAULT_SESSION_NAME_PROMPT,
  maxLength: String(DEFAULT_SESSION_NAME_MAX_LENGTH),
};

export function emptySessionNamingConfigDraft(): SessionNamingConfigDraft {
  return { prompt: "", maxLength: "" };
}

export function sessionNamingDraftFromConfig(config: PiWebUiConfigValues["sessionNaming"]): SessionNamingConfigDraft {
  return { prompt: config?.prompt ?? "", maxLength: config?.maxLength === undefined ? "" : String(config.maxLength) };
}

export function sessionNamingConfigPatchFromDraft(draft: SessionNamingConfigDraft): { sessionNaming: PiWebUiSessionNamingConfig } {
  const prompt = draft.prompt.trim();
  const maximum = draft.maxLength.trim();
  if (prompt.length > SESSION_NAMING_PROMPT_MAX_LENGTH) {
    throw new Error("Title instruction must be at most 2000 characters.");
  }
  const maxLength = maximum === "" ? undefined : Number(maximum);
  if (maxLength !== undefined && (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > SESSION_NAMING_MAX_LENGTH_LIMIT)) {
    throw new Error("Maximum title length must be an integer from 1 to 120.");
  }
  return {
    sessionNaming: {
      ...(prompt === "" ? {} : { prompt }),
      ...(maxLength === undefined ? {} : { maxLength }),
    },
  };
}

export function sessionNamingDraftMatchesConfig(draft: SessionNamingConfigDraft, config: PiWebUiConfigValues["sessionNaming"]): boolean {
  try {
    const normalized = sessionNamingConfigPatchFromDraft(draft).sessionNaming;
    return normalized.prompt === config?.prompt && normalized.maxLength === config?.maxLength;
  } catch {
    return false;
  }
}

export function sessionNamingSettingsSupport(target: SettingsMachineTarget, runtime: Pick<MachineRuntime, "machineId" | "ok" | "capabilities"> | undefined): SessionNamingSettingsSupport {
  if (target.kind === "local") return { state: "supported" };
  const message = selectedMachineSettingsUnavailableMessage(target);
  if (runtime?.ok !== true || runtime.machineId !== target.id || !Array.isArray(runtime.capabilities)) {
    return { state: "unknown", message };
  }
  const supported = runtime.capabilities.includes(PI_WEBUI_CAPABILITIES.selectedMachineSettings)
    && runtime.capabilities.includes(PI_WEBUI_CAPABILITIES.sessionNamingSettings);
  return supported ? { state: "supported" } : { state: "unsupported", message };
}
```

Keep the naming type import direct to shared API types. The existing browser API barrel does not export that named type. No import from `src/config.ts` or the generator is allowed in this browser helper.

- [ ] **Step 4** Run the focused test, types, and local lint.

```bash
npm test -- --run src/client/src/components/settings/settingsSessionNaming.test.ts
npm run typecheck
npx eslint src/client/src/components/settings/settingsSessionNaming.ts src/client/src/components/settings/settingsSessionNaming.test.ts
git diff --check
```

- [ ] **Step 5** Commit the pure helper and tests.

```bash
git add src/client/src/components/settings/settingsSessionNaming.ts src/client/src/components/settings/settingsSessionNaming.test.ts
git commit -m "feat(settings): add naming draft and support helpers"
```

## Task 3: Extend selected-machine parsing and prove file-backed replacement

**Implementer tier:** Advanced

**Files:**
- Modify: `src/server/configRoutes.ts:1-30`
- Modify: `src/server/configRoutes.ts:181-264`
- Test: `src/server/configRoutes.test.ts`

**Interfaces:**
- Consumes: Task 1's unchanged `parseSessionNamingConfig(value: unknown, path: string): PiWebUiSessionNamingConfig` and `PiWebUiSessionNamingConfig = { prompt?: string; maxLength?: number }`.
- Consumes: Task 2's `sessionNamingDraftFromConfig(config: PiWebUiConfigValues["sessionNaming"]): SessionNamingConfigDraft`, where the draft is `{ prompt: string; maxLength: string }`, and `sessionNamingConfigPatchFromDraft(draft: SessionNamingConfigDraft): { sessionNaming: PiWebUiSessionNamingConfig }`.
- Consumes: existing `PiWebUiConfigService` with `read(): PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>`, `write(config: PiWebUiConfigValues): PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>`, and `update(mutate: (current: PiWebUiConfigValues) => PiWebUiConfigValues): PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>`.
- Consumes: `createFilePiWebUiConfigService(options?: LoadOptions, coordinator?: PiWebUiConfigMutationCoordinator): PiWebUiConfigService`, `loadPiWebUiConfig(options?: LoadOptions): LoadedPiWebUiConfig`, and existing fake-service test variables `app`, `service`, `savedConfig`, `responseFor(config: PiWebUiConfigValues, exists: boolean): PiWebUiConfigResponse`.
- Produces: naming-enabled `parseSelectedMachineConfigRequest(value: unknown, agentPathHost?: AgentPathHost): PiWebUiConfig`, `mergeSelectedMachineConfig(current: PiWebUiConfigValues, patch: PiWebUiConfigValues): PiWebUiConfig`, `selectedMachineConfigResponse(response: PiWebUiConfigResponse): PiWebUiConfigResponse`, and `parsePiWebUiConfigResponseBody(value: unknown, source?: string): PiWebUiConfigResponse`, all with their existing signatures.
- Produces: private `parseConfigRequest(value: unknown, agentPathHost: AgentPathHost = "current", source = "request"): PiWebUiConfig`, `pickSelectedMachineConfig(config: PiWebUiConfigValues): PiWebUiConfig`, and `projectSelectedMachineConfigValues(config: PiWebUiConfigValues): PiWebUiConfigValues` with naming added and read-only listener projection preserved.

- [ ] **Step 1** Extend the existing fake-service Fastify tests with valid naming GET/PUT, direct replacement, generic route, invalid input, and helper-generated patches. Import the two helper functions from `../client/src/components/settings/settingsSessionNaming.js`.

```ts
it.each([{}, { prompt: "Use Chinese" }, { maxLength: 12 }, { prompt: "Use Chinese", maxLength: 12 }])
("round-trips local selected-machine naming %j", async (sessionNaming) => {
  savedConfig = { ...fullConfig(), sessiond: { port: 8810 }, sessionNaming };
  const get = await app.inject({ method: "GET", url: "/api/machines/local/config" });
  expect(get.statusCode).toBe(200);
  expect(get.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(sessionNaming);
  expect(get.json<PiWebUiConfigResponse>().effectiveConfig.sessionNaming).toEqual(sessionNaming);
  const put = await app.inject({ method: "PUT", url: "/api/machines/local/config", payload: { config: { sessionNaming } } });
  expect(put.statusCode).toBe(200);
  expect(savedConfig).toEqual({ ...fullConfig(), sessiond: { port: 8810 }, sessionNaming });
  expect(put.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(sessionNaming);
  expect(put.json<PiWebUiConfigResponse>().effectiveConfig.sessionNaming).toEqual(sessionNaming);
  expect(put.json<PiWebUiConfigResponse>().config.sessiond).toEqual({ port: 8810 });
});

it.each([{ prompt: "new" }, { maxLength: 20 }, {}])
("replaces the whole naming subtree with %j", async (replacement) => {
  savedConfig = { ...fullConfig(), sessionNaming: { prompt: "old", maxLength: 12 } };
  const response = await app.inject({ method: "PUT", url: "/api/machines/local/config", payload: { config: { sessionNaming: replacement } } });
  expect(response.statusCode).toBe(200);
  expect(savedConfig).toEqual({ ...fullConfig(), sessionNaming: replacement });
  expect(response.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(replacement);
  expect(service.write).not.toHaveBeenCalled();
  expect(service.update).toHaveBeenCalledOnce();
});

it.each([
  { cleared: "prompt" as const, expected: { maxLength: 12 } },
  { cleared: "maxLength" as const, expected: { prompt: "Use Chinese" } },
])("preserves the sibling when the helper clears $cleared", async ({ cleared, expected }) => {
  savedConfig = { ...fullConfig(), sessionNaming: { prompt: "Use Chinese", maxLength: 12 } };
  const draft = sessionNamingDraftFromConfig(savedConfig.sessionNaming);
  draft[cleared] = "";
  const patch = sessionNamingConfigPatchFromDraft(draft);
  const response = await app.inject({ method: "PUT", url: "/api/machines/local/config", payload: { config: patch } });
  expect(response.statusCode).toBe(200);
  expect(savedConfig.sessionNaming).toEqual(expected);
  expect(response.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(expected);
  expect(response.json<PiWebUiConfigResponse>().effectiveConfig.sessionNaming).toEqual(expected);
});

it.each([null, [], "x", { future: true }, { prompt: " " }, { prompt: 1 }, { prompt: "x".repeat(2001) }, { maxLength: "12" }, { maxLength: 0 }, { maxLength: 1.5 }, { maxLength: 121 }]
  .map((value, index) => ({ value, index })))
("rejects naming route case $index before either mutation", async ({ value }) => {
  const response = await app.inject({ method: "PUT", url: "/api/machines/local/config", payload: { config: { sessionNaming: value } } });
  expect(response.statusCode).toBe(400);
  expect(response.json<{ error: string }>().error).toMatch(/^PI WEBUI selected-machine config sessionNaming/u);
  expect(service.update).not.toHaveBeenCalled();
  expect(service.write).not.toHaveBeenCalled();
});

it("accepts naming on the generic route without altering its replacement semantics", async () => {
  savedConfig = { port: 8808, spawnSessions: true };
  const update = await app.inject({ method: "PUT", url: "/api/config", payload: { config: { sessionNaming: { prompt: " Use Chinese ", maxLength: 12 } } } });
  expect(update.statusCode).toBe(200);
  expect(savedConfig).toEqual({ sessionNaming: { prompt: "Use Chinese", maxLength: 12 } });
  const read = await app.inject({ method: "GET", url: "/api/config" });
  expect(read.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(savedConfig.sessionNaming);
  const rejected = await app.inject({ method: "PUT", url: "/api/config", payload: { config: { sessionNaming: { maxLength: "12" } } } });
  expect(rejected.statusCode).toBe(400);
  expect(service.update).toHaveBeenCalledOnce();
});

it.each(["config", "effectiveConfig"] as const)("strictly parses naming in server response %s", (projection) => {
  const value = responseFor({ sessionNaming: { prompt: " Use Chinese ", maxLength: 12 } }, true);
  expect(parsePiWebUiConfigResponseBody(value)[projection].sessionNaming).toEqual({ prompt: "Use Chinese", maxLength: 12 });
  const malformed = { ...value, [projection]: { sessionNaming: { maxLength: "12" } } };
  expect(() => parsePiWebUiConfigResponseBody(malformed, "Remote machine config response"))
    .toThrow("PI WEBUI config sessionNaming.maxLength must be an integer between 1 and 120: Remote machine config response");
  expect(() => parsePiWebUiConfigResponseBody(malformed))
    .toThrow(": PI WEBUI config response");
});
```

Keep existing forbidden-key, listener read/write, redaction, 409, 500, 503, and exact-committed-snapshot tests unchanged. Add one explicit selected-machine unrelated update starting from valid complete naming and assert both projections retain it.

- [ ] **Step 2** Add this separate file-backed case in the same test file. Its Fastify instance is independent of the outer fake-service fixture. Use production service/coordinator code with temporary `PI_WEBUI_CONFIG` and `PI_WEBUI_DATA_DIR`.

```ts
it("serves malformed file naming as unset, preserves raw JSON, then explicitly clears it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pi-webui-naming-route-"));
  let fileApp: FastifyInstance | undefined;
  try {
    const path = join(directory, "config.json");
    const env = { PI_WEBUI_CONFIG: path, PI_WEBUI_DATA_DIR: join(directory, "data") };
    const rawNaming = { maxLength: "12", future: true };
    writeFileSync(path, JSON.stringify({ port: 8808, future: { enabled: true }, sessionNaming: rawNaming }));
    fileApp = Fastify({ logger: false });
    registerLocalMachineConfigRoutes(fileApp, createFilePiWebUiConfigService({ env }));
    const read = await fileApp.inject({ method: "GET", url: "/api/machines/local/config" });
    expect(read.statusCode).toBe(200);
    expect(read.json().config).not.toHaveProperty("sessionNaming");
    expect(read.json().effectiveConfig).not.toHaveProperty("sessionNaming");
    expect(read.json()).not.toHaveProperty("sessionNamingError");
    const unrelated = await fileApp.inject({ method: "PUT", url: "/api/machines/local/config", payload: { config: { spawnSessions: false } } });
    expect(unrelated.statusCode).toBe(200);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      port: 8808, future: { enabled: true }, sessionNaming: rawNaming, spawnSessions: false,
    });
    const cleared = await fileApp.inject({ method: "PUT", url: "/api/machines/local/config", payload: { config: { sessionNaming: {} } } });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual({});
    expect(cleared.json<PiWebUiConfigResponse>().effectiveConfig.sessionNaming).toEqual({});
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      port: 8808, future: { enabled: true }, sessionNaming: {}, spawnSessions: false,
    });
    const reloaded = loadPiWebUiConfig({ env });
    expect(reloaded.config.sessionNaming).toEqual({});
    expect(reloaded.sessionNamingError).toBeUndefined();
  } finally {
    try {
      await fileApp?.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
```

A fake service cannot satisfy this case. Await each mutation before cleanup. There is no coordinator fixture-level `close()` method to call.

- [ ] **Step 3** Run `npm test -- --run src/server/configRoutes.test.ts` and record the selected-machine naming rejection/projection failures.

- [ ] **Step 4** Import `parseSessionNamingConfig` from `../config.js`, add `"sessionNaming"` to `SELECTED_MACHINE_CONFIG_KEYS`, rename only the private parser's third parameter to `source = "request"`, and use that variable for origin and naming parsing. Insert the following statements into `parseConfigRequest` and the following member into `pickSelectedMachineConfig`.

```ts
if (value["allowedOrigins"] !== undefined) config.allowedOrigins = parseAllowedOriginsConfig(value["allowedOrigins"], source);
if (value["sessionNaming"] !== undefined) config.sessionNaming = parseSessionNamingConfig(value["sessionNaming"], source);
```

```ts
...(config.sessionNaming !== undefined ? { sessionNaming: config.sessionNaming } : {}),
```

The first statement replaces the existing origin statement. Keep `mergeSelectedMachineConfig` as `{ ...current, ...pickSelectedMachineConfig(patch) }`, and keep `projectSelectedMachineConfigValues` adding read-only `sessiond`. `parsePiWebUiConfigResponseValues` already routes both projections through the private parser with response source. Add no duplicate naming response validator and make no coordinator, writer, or app registration changes.

- [ ] **Step 5** Verify the route and persistence contracts.

```bash
npm test -- --run src/server/configRoutes.test.ts src/config.test.ts src/client/src/components/settings/settingsSessionNaming.test.ts
npm run typecheck
npx eslint src/server/configRoutes.ts src/server/configRoutes.test.ts
git diff --check
```

- [ ] **Step 6** Commit the route changes and joined/file-backed tests.

```bash
git add src/server/configRoutes.ts src/server/configRoutes.test.ts
git commit -m "feat(config): support selected-machine naming replacements"
```

## Task 4: Validate browser naming responses and existing HTTP client paths

**Implementer tier:** Advanced

**Files:**
- Modify: `src/client/src/api/parsers.ts:1-60`
- Modify: `src/client/src/api/parsers.ts:2195-2240`
- Test: `src/client/src/api/parsers.test.ts`
- Test: `src/client/src/api/clients.test.ts`

**Interfaces:**
- Consumes: Task 1's `SESSION_NAMING_MAX_LENGTH_LIMIT: 120` and `SESSION_NAMING_PROMPT_MAX_LENGTH: 2000` from `../../../shared/sessionNaming`.
- Consumes: `PiWebUiConfigValues["sessionNaming"] = PiWebUiSessionNamingConfig | undefined`, where the config has optional `prompt: string` and `maxLength: number` members.
- Consumes: existing private `isRecord(value: unknown): value is Record<string, unknown>`, `assertOnlyFields(record: Record<string, unknown>, allowedFields: readonly string[], label: string): void`, and `optionalField(key: string, value: unknown): object` in `parsers.ts`.
- Consumes: existing `configApi.config(machineId?: string): Promise<PiWebUiConfigResponse>` and `configApi.saveConfig(config: PiWebUiConfigValues, machineId?: string): Promise<PiWebUiConfigResponse>`. Client tests already provide `piWebUiConfigResponse`, `stubSequenceFetch`, `jsonResponse`, `fetchCall`, and `requestBody`.
- Produces: private `optionalSessionNaming(value: unknown): PiWebUiConfigValues["sessionNaming"]` used for both config projections by the unchanged exported `parsePiWebUiConfigResponse(value: unknown): PiWebUiConfigResponse`.

- [ ] **Step 1** In `parsers.test.ts`, add a local raw response factory and independently apply the complete accepted/rejected matrix to each projection. The untouched other projection stays valid.

```ts
function namingResponse(projection: "config" | "effectiveConfig", value: unknown) {
  return {
    path: "/tmp/config.json", exists: true,
    config: {}, effectiveConfig: {},
    [projection]: value === undefined ? {} : { sessionNaming: value },
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false },
  };
}

describe.each(["config", "effectiveConfig"] as const)("naming browser response %s", (projection) => {
  it.each([
    { value: undefined, expected: undefined }, { value: {}, expected: {} },
    { value: { prompt: "Use Chinese" }, expected: { prompt: "Use Chinese" } },
    { value: { prompt: " Use Chinese ", maxLength: 12 }, expected: { prompt: "Use Chinese", maxLength: 12 } },
    ...[1, 60, 120].map((maxLength) => ({ value: { maxLength }, expected: { maxLength } })),
    { value: { prompt: "x".repeat(2000) }, expected: { prompt: "x".repeat(2000) } },
    { value: { prompt: "𠮷".repeat(1000) }, expected: { prompt: "𠮷".repeat(1000) } },
    { value: { prompt: undefined, maxLength: undefined }, expected: {} },
  ])("accepts naming $value without inserting defaults", ({ value, expected }) => {
    const parsed = parsePiWebUiConfigResponse(namingResponse(projection, value));
    expect(parsed[projection].sessionNaming).toEqual(expected);
    if (expected === undefined) expect(parsed[projection]).not.toHaveProperty("sessionNaming");
  });

  const rejected = [
    ...[null, [], "x", true, 1, [{}]].map((value) => ({ value, error: "Invalid PI WEBUI sessionNaming field" })),
    { value: { future: true }, error: "Invalid PI WEBUI sessionNaming field: future" },
    { value: { prompt: "Use Chinese", maxLength: 12, future: true }, error: "Invalid PI WEBUI sessionNaming field: future" },
    ...[null, 1, true, [], {}, "", " \n ", "x".repeat(2001), "𠮷".repeat(1001)].map((prompt) => ({ value: { prompt }, error: "Invalid PI WEBUI sessionNaming prompt field" })),
    ...[null, "12", true, {}, [], 1.5, 0, -1, 121, NaN, Infinity, -Infinity].map((maxLength) => ({ value: { maxLength }, error: "Invalid PI WEBUI sessionNaming maxLength field" })),
  ];
  it.each(rejected.map((testCase, index) => ({ ...testCase, index })))
  ("rejects malformed naming case $index", ({ value, error }) => {
    expect(() => parsePiWebUiConfigResponse(namingResponse(projection, value))).toThrow(error);
  });
});
```

The `NaN` and infinity cases call the parser directly. Do not serialize them through JSON. Keep unrelated outer fields forward-compatible and retain existing speech redaction behavior.

- [ ] **Step 2** In the existing `settings config and plugin APIs` describe block in `clients.test.ts`, add the nested-base selected-local and encoded-remote test below. No production client changes are needed.

```ts
it.each(["local", "remote /?"])("reads saves and clears naming for %s under a nested base", async (machineId) => {
  vi.stubEnv("BASE_URL", "./");
  vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
  const configured = { sessionNaming: { prompt: "Use Chinese", maxLength: 12 } };
  const clear = { sessionNaming: {} };
  const fetchMock = stubSequenceFetch([
    jsonResponse(piWebUiConfigResponse(configured)),
    jsonResponse(piWebUiConfigResponse(configured)),
    jsonResponse(piWebUiConfigResponse(clear)),
  ]);
  await expect(configApi.config(machineId)).resolves.toMatchObject({ config: configured, effectiveConfig: configured });
  await expect(configApi.saveConfig(configured, machineId)).resolves.toMatchObject({ config: configured });
  await expect(configApi.saveConfig(clear, machineId)).resolves.toMatchObject({ config: clear, effectiveConfig: clear });
  const url = `https://pi.example.test/nested/pi-webui/api/machines/${encodeURIComponent(machineId)}/config`;
  expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([url, url, url]);
  expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
  expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ config: configured });
  expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ config: clear });
});
```

- [ ] **Step 3** Run `npm test -- --run src/client/src/api/parsers.test.ts src/client/src/api/clients.test.ts`. Record that naming is currently discarded or invalid naming is accepted before adding the parser.

- [ ] **Step 4** Import the two shared limits and insert the complete private parser below. Add `...optionalField("sessionNaming", optionalSessionNaming(record["sessionNaming"])),` to `parsePiWebUiConfigValues`.

```ts
function optionalSessionNaming(value: unknown): PiWebUiConfigValues["sessionNaming"] {
  if (value === undefined) return undefined;
  if (!isRecord(value) || Array.isArray(value)) throw new Error("Invalid PI WEBUI sessionNaming field");
  assertOnlyFields(value, ["prompt", "maxLength"], "PI WEBUI sessionNaming");
  let prompt: string | undefined;
  if (value["prompt"] !== undefined) {
    if (typeof value["prompt"] !== "string") throw new Error("Invalid PI WEBUI sessionNaming prompt field");
    prompt = value["prompt"].trim();
    if (prompt === "" || prompt.length > SESSION_NAMING_PROMPT_MAX_LENGTH) {
      throw new Error("Invalid PI WEBUI sessionNaming prompt field");
    }
  }
  const maxLength = value["maxLength"];
  if (maxLength !== undefined && (typeof maxLength !== "number" || !Number.isInteger(maxLength) || maxLength < 1 || maxLength > SESSION_NAMING_MAX_LENGTH_LIMIT)) {
    throw new Error("Invalid PI WEBUI sessionNaming maxLength field");
  }
  return {
    ...(prompt === undefined ? {} : { prompt }),
    ...(maxLength === undefined ? {} : { maxLength }),
  };
}
```

- [ ] **Step 5** Verify browser parsing, client URLs, types, and lint.

```bash
npm test -- --run src/client/src/api/parsers.test.ts src/client/src/api/clients.test.ts
npm run typecheck
npx eslint src/client/src/api/parsers.ts src/client/src/api/parsers.test.ts src/client/src/api/clients.test.ts
git diff --check
```

- [ ] **Step 6** Commit the browser boundary changes.

```bash
git add src/client/src/api/parsers.ts src/client/src/api/parsers.test.ts src/client/src/api/clients.test.ts
git commit -m "feat(api): validate naming config in browser responses"
```

## Task 5: Prove exact remote forwarding and runtime capability projection

**Implementer tier:** Advanced

**Files:**
- Test: `src/server/machines/machineProxyRoutes.test.ts`
- Test: `src/server/app.machines.test.ts`

**Interfaces:**
- Consumes: Task 3's `parseSelectedMachineConfigRequest(value: unknown, agentPathHost?: AgentPathHost): PiWebUiConfig`, `parsePiWebUiConfigResponseBody(value: unknown, source?: string): PiWebUiConfigResponse`, and `selectedMachineConfigResponse(response: PiWebUiConfigResponse): PiWebUiConfigResponse` through the existing production proxy.
- Consumes: Task 1's `PI_WEBUI_CAPABILITIES.sessionNamingSettings = "settings.sessionNaming"` and web-only effective requirement.
- Consumes: existing `registerMachineProxyRoutes(app: FastifyInstance, machines: MachineService): void`, `MachineService.remoteTarget(machineId: string)` and `MachineClient["requestJson"]`. A JSON response has `statusCode: number`, `headers`, and `body: unknown`.
- Consumes: proxy-test helpers `fakeMachineClient(overrides: Partial<MachineClient>): MachineClient`, `machineRecord`, and `configResponseBody(): PiWebUiConfigResponse`. Application tests provide `appTestContext`, `fakeRemoteClient`, `piWebUiConfigResponse(config: PiWebUiConfigValues): PiWebUiConfigResponse`, and `REPLY_OWNED_SIGNAL`.
- Produces: regression coverage for one exact remote GET/PUT path, replacement preservation, strict successful-response rejection, safe headers, timeout/status/cancellation preservation, and known naming capability projection. No production forwarding/app/runtime changes are planned.

- [ ] **Step 1** Add these regressions under `machine proxy selected-machine config route`, reusing the file's `app` lifecycle. The valid replacement tables are inferred from their literal objects and require no new shared type export.

```ts
it.each([{}, { prompt: "Use Chinese" }, { maxLength: 12 }, { prompt: "Use Chinese", maxLength: 12 }])
("forwards one exact naming replacement %j to the remote local alias", async (sessionNaming) => {
  const upstream = configResponseBody();
  upstream.config = { host: "127.0.0.1", sessionNaming };
  upstream.effectiveConfig = { host: "127.0.0.1", sessionNaming };
  const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({
    statusCode: 200, headers: { "content-type": "application/json", "set-cookie": "secret=1" }, body: upstream,
  }));
  const machines = new MachineService();
  vi.spyOn(machines, "remoteTarget").mockResolvedValue({ machine: machineRecord(), client: fakeMachineClient({ requestJson }) });
  app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);
  registerMachineProxyRoutes(app, machines);
  const response = await app.inject({ method: "PUT", url: "/api/machines/remote-a/config", payload: { config: { sessionNaming } } });
  expect(response.statusCode).toBe(200);
  expect(requestJson).toHaveBeenCalledOnce();
  expect(requestJson.mock.calls[0]?.slice(0, 3)).toEqual(["PUT", "/api/machines/local/config", { config: { sessionNaming } }]);
  expect(requestJson.mock.calls[0]?.[3]?.signal).toBeUndefined();
  expect(response.json<PiWebUiConfigResponse>().config).toEqual({ sessionNaming });
  expect(response.json<PiWebUiConfigResponse>().effectiveConfig).toEqual({ sessionNaming });
  expect(response.headers["set-cookie"]).toBeUndefined();
});

it("reads naming from the remote local alias with reply-owned cancellation", async () => {
  const upstream = configResponseBody();
  upstream.config = { host: "127.0.0.1", sessionNaming: { prompt: "Use Chinese" } };
  upstream.effectiveConfig = { host: "127.0.0.1", sessionNaming: { maxLength: 20 } };
  const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({ statusCode: 200, headers: {}, body: upstream }));
  const machines = new MachineService();
  vi.spyOn(machines, "remoteTarget").mockResolvedValue({ machine: machineRecord(), client: fakeMachineClient({ requestJson }) });
  app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);
  registerMachineProxyRoutes(app, machines);
  const response = await app.inject({ method: "GET", url: "/api/machines/remote-a/config" });
  expect(response.statusCode).toBe(200);
  expect(requestJson.mock.calls[0]?.slice(0, 3)).toEqual(["GET", "/api/machines/local/config", undefined]);
  expect(requestJson.mock.calls[0]?.[3]?.signal).toBeInstanceOf(AbortSignal);
  expect(response.json<PiWebUiConfigResponse>().config).toEqual({ sessionNaming: { prompt: "Use Chinese" } });
  expect(response.json<PiWebUiConfigResponse>().effectiveConfig).toEqual({ sessionNaming: { maxLength: 20 } });
});

it.each(["config", "effectiveConfig"] as const)("rejects malformed remote naming in %s", async (projection) => {
  const body = { ...configResponseBody(), [projection]: { sessionNaming: { maxLength: "12" } } };
  const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({ statusCode: 200, headers: {}, body }));
  const machines = new MachineService();
  vi.spyOn(machines, "remoteTarget").mockResolvedValue({ machine: machineRecord(), client: fakeMachineClient({ requestJson }) });
  app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);
  registerMachineProxyRoutes(app, machines);
  const response = await app.inject({ method: "GET", url: "/api/machines/remote-a/config" });
  expect(response.statusCode).toBe(502);
  expect(response.json()).toMatchObject({
    error: "Remote machine unavailable", machineId: "remote-a", statusCode: 502,
    detail: "PI WEBUI config sessionNaming.maxLength must be an integer between 1 and 120: Remote machine config response",
  });
});

it.each([{ maxLength: "12" }, { prompt: " " }, { future: true }])
("rejects incoming invalid naming before forwarding %j", async (sessionNaming) => {
  const requestJson = vi.fn<MachineClient["requestJson"]>();
  const machines = new MachineService();
  vi.spyOn(machines, "remoteTarget").mockResolvedValue({ machine: machineRecord(), client: fakeMachineClient({ requestJson }) });
  app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);
  registerMachineProxyRoutes(app, machines);
  const response = await app.inject({ method: "PUT", url: "/api/machines/remote-a/config", payload: { config: { sessionNaming } } });
  expect(response.statusCode).toBe(400);
  expect(response.json<{ error: string }>().error).toMatch(/^PI WEBUI selected-machine config sessionNaming/u);
  expect(requestJson).not.toHaveBeenCalled();
});
```

Retain the existing route budget, disconnected-read, mutation noncancellation, unsafe-header, and upstream-error cases. Add naming to the existing deferred PUT cancellation fixture so the assertion proves `{ sessionNaming: {} }` survives that path. Import `RemoteMachineRequestError` from `./machineClient.js`. Add table-driven cases with `requestJson` rejecting `new RemoteMachineRequestError("test timeout", 504)` and `new RemoteMachineRequestError("test unavailable", 502)` and assert status and response labels `Remote machine timeout` and `Remote machine unavailable`. Add a successful transport response with `statusCode: 409`, body `{ error: "remote validation" }`, and a safe content-type header, then assert the status/body pass through unchanged. Use the same `MachineService`, `fakeMachineClient`, Fastify, websocket registration, and proxy registration shown above. Assert each case starts one request, never retries, and never starts a local config write.

- [ ] **Step 2** Extend `app.machines.test.ts` at the registered application boundary. Add naming to both the advertised web capability list and effective capability list in `reports effective machine runtime capabilities for remote machines`, and assert it survives while sessiond's list lacks it. Keep the unknown capability filtered. Add the following application test for every valid replacement shape.

```ts
it.each([{}, { prompt: "Use Chinese" }, { maxLength: 12 }, { prompt: "Use Chinese", maxLength: 12 }])
("routes naming to the selected remote without writing gateway config %j", async (sessionNaming) => {
  const add = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
  const remote = add.json<{ id: string }>();
  const before = await appTestContext.app.inject({ method: "GET", url: "/api/config" });
  const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({
    statusCode: 200, headers: {}, body: piWebUiConfigResponse({ sessionNaming }),
  }));
  appTestContext.remoteClient = fakeRemoteClient({ requestJson });
  const response = await appTestContext.app.inject({ method: "PUT", url: `/api/machines/${remote.id}/config`, payload: { config: { sessionNaming } } });
  expect(response.statusCode).toBe(200);
  expect(requestJson).toHaveBeenCalledExactlyOnceWith("PUT", "/api/machines/local/config", { config: { sessionNaming } });
  expect(response.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(sessionNaming);
  expect(response.json<PiWebUiConfigResponse>().effectiveConfig.sessionNaming).toEqual(sessionNaming);
  const after = await appTestContext.app.inject({ method: "GET", url: "/api/config" });
  expect(after.json()).toEqual(before.json());
});
```

Also add naming to the application GET projection fixture and expected selected-machine projections without changing global test-support factories. This keeps fixture changes local to the feature. The application GET fixture must include the same optional `sessionNaming` subtree in both `config` and `effectiveConfig`, and the assertion must prove the selected-machine projection omits gateway-owned `host`, `port`, and shortcut fields while retaining naming.

The runtime capability assertion must use the exact existing application runtime response shape. Add `PI_WEBUI_CAPABILITIES.sessionNamingSettings` to the web component capability input, keep it absent from sessiond capabilities, assert it appears in the effective capabilities, and assert an unknown capability string remains filtered. Do not modify shared test factories that would alter unrelated runtime fixtures.

- [ ] **Step 3** Run the tests and record actual results. Most forwarding regressions may already pass after Task 3. That is expected evidence for preserved delegation. Do not manufacture production changes for test-only ownership.

```bash
npm test -- --run src/server/machines/machineProxyRoutes.test.ts src/server/app.machines.test.ts src/shared/capabilities.test.ts
npm run typecheck
npx eslint src/server/machines/machineProxyRoutes.test.ts src/server/app.machines.test.ts
git diff --check
```

- [ ] **Step 4** Commit the remote contract evidence.

```bash
git add src/server/machines/machineProxyRoutes.test.ts src/server/app.machines.test.ts
git commit -m "test(config): cover remote naming forwarding and capabilities"
```

## Task 6: Add the naming form and independent panel draft lifecycle

**Implementer tier:** Advanced

**Files:**
- Modify: `src/client/src/components/settings/SettingsSessiondPanel.ts:1-80`
- Modify: `src/client/src/components/settings/SettingsSessiondPanel.ts:207-357`
- Test: `src/client/src/components/settings/SettingsSessiondPanel.test.ts`
- Test: `src/client/src/components/settings/settingsSessiondConfig.test.ts`

**Interfaces:**
- Consumes: Task 2's `SessionNamingConfigDraft = { prompt: string; maxLength: string }`, `SessionNamingSettingsSupport = { state: "supported" | "unsupported" | "unknown"; message?: string }`, and `SESSION_NAMING_PLACEHOLDERS: Readonly<SessionNamingConfigDraft>`.
- Consumes: Task 2's `emptySessionNamingConfigDraft(): SessionNamingConfigDraft`, `sessionNamingDraftFromConfig(config: PiWebUiConfigValues["sessionNaming"]): SessionNamingConfigDraft`, `sessionNamingConfigPatchFromDraft(draft: SessionNamingConfigDraft): { sessionNaming: PiWebUiSessionNamingConfig }`, and `sessionNamingDraftMatchesConfig(draft: SessionNamingConfigDraft, config: PiWebUiConfigValues["sessionNaming"]): boolean`.
- Consumes: existing `onSave?: (config: PiWebUiConfigValues) => void | Promise<void>`, `configResponse: PiWebUiConfigResponse | undefined`, `loading: boolean`, `saving: boolean`, `error: string`, `savedMessage: string`, and `targetLabel: string` panel properties.
- Consumes: `sessiondPanelNotices(config: PiWebUiConfigResponse | undefined, context: SessiondPanelNoticeContext): readonly SettingsNotice[]`, where context contains `error`, `savedMessage`, `activeProfile`, `targetLabel`, and `profileEditingSupported`.
- Consumes: existing `mergeSelectedMachineSessiondConfig(base: PiWebUiConfigResponse, selectedMachine: PiWebUiConfigResponse): PiWebUiConfigResponse`, `spawnSessionsConfigPatch(enabled: boolean): PiWebUiConfigValues`, `subsessionsConfigPatch(enabled: boolean): PiWebUiConfigValues`, and `agentProfileConfigPatchFromDraft(draft: AgentProfileConfigDraft): PiWebUiConfigValues`.
- Produces: panel properties `targetId: string = "local"` and `namingSupport: SessionNamingSettingsSupport = { state: "unknown" }`, local naming draft/error/dirty state, `updateNamingDraft(patch: Partial<SessionNamingConfigDraft>): void`, and `saveSessionNaming(event: Event): Promise<void>`.
- Produces: the accessible `Automatic session naming` form with exact input ids, separate naming-only save callback, preserved listener/profile/tool controls, and updated `sessiondDescription(targetLabel: string): string` activation guidance.

- [ ] **Step 1** Add naming DOM tests to `SettingsSessiondPanel.test.ts`. Reuse `configResponse`, `callPanelPromise`, and `callPanelMethod` already in this file. Keep new DOM helpers file-local and ensure `afterEach` removes all appended panels and restores mocks.

```ts
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mountNamingPanel(config: PiWebUiConfigResponse = configResponse({})): Promise<SettingsSessiondPanel> {
  const panel = new SettingsSessiondPanel();
  panel.configResponse = config;
  panel.namingSupport = { state: "supported" };
  document.body.append(panel);
  await panel.updateComplete;
  return panel;
}

function namingForm(panel: SettingsSessiondPanel): HTMLFormElement {
  const form = panel.shadowRoot?.querySelector('form[aria-label="Automatic session naming"]');
  if (!(form instanceof HTMLFormElement)) throw new Error("Missing naming form");
  return form;
}

function namingFields(panel: SettingsSessiondPanel) {
  const form = namingForm(panel);
  const prompt = form.querySelector("#session-naming-prompt");
  const maxLength = form.querySelector("#session-naming-max-length");
  const save = form.querySelector('button[type="submit"]');
  if (!(prompt instanceof HTMLTextAreaElement) || !(maxLength instanceof HTMLInputElement) || !(save instanceof HTMLButtonElement)) {
    throw new Error("Missing naming controls");
  }
  return { prompt, maxLength, save };
}

async function editNaming(panel: SettingsSessiondPanel, patch: Partial<{ prompt: string; maxLength: string }>): Promise<void> {
  const fields = namingFields(panel);
  for (const key of ["prompt", "maxLength"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    fields[key].value = value;
    fields[key].dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }
  await panel.updateComplete;
}

async function submitNaming(panel: SettingsSessiondPanel): Promise<void> {
  namingForm(panel).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await panel.updateComplete;
  await Promise.resolve();
}

it.each([{}, { sessionNaming: {} }])("keeps absent or empty naming fields genuinely empty", async (config) => {
  const panel = await mountNamingPanel(configResponse(config));
  const fields = namingFields(panel);
  expect(fields.prompt.value).toBe("");
  expect(fields.maxLength.value).toBe("");
  expect(fields.prompt.placeholder).toBe(SESSION_NAMING_PLACEHOLDERS.prompt);
  expect(fields.maxLength.placeholder).toBe("60");
  expect(fields.maxLength.type).toBe("text");
  expect(fields.maxLength.getAttribute("inputmode")).toBe("numeric");
  expect(fields.save.disabled).toBe(false);
  const onSave = vi.fn();
  panel.onSave = onSave;
  await submitNaming(panel);
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ sessionNaming: {} });
  expect(panel.shadowRoot?.textContent).not.toContain("malformed");
  expect(namingForm(panel).querySelector(".override-badge")).toBeNull();
});

it.each([
  { patch: { prompt: "" }, expected: { maxLength: 12 } },
  { patch: { maxLength: "" }, expected: { prompt: "Use Chinese" } },
  { patch: { prompt: "", maxLength: "" }, expected: {} },
  { patch: { prompt: "  Use Chinese\nwith concise words  ", maxLength: " 20 " }, expected: { prompt: "Use Chinese\nwith concise words", maxLength: 20 } },
])("sends naming-only complete replacements $expected", async ({ patch, expected }) => {
  const panel = await mountNamingPanel(configResponse({ sessionNaming: { prompt: "Use Chinese", maxLength: 12 } }));
  const onSave = vi.fn();
  panel.onSave = onSave;
  expect(namingFields(panel).prompt.value).toBe("Use Chinese");
  expect(namingFields(panel).maxLength.value).toBe("12");
  await editNaming(panel, patch);
  await submitNaming(panel);
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ sessionNaming: expected });
});

it.each(["bad", "1.5", "0", "121"])("keeps invalid numeric text %s and blocks submission", async (value) => {
  const panel = await mountNamingPanel();
  const onSave = vi.fn();
  panel.onSave = onSave;
  await editNaming(panel, { prompt: "Edited", maxLength: value });
  await submitNaming(panel);
  expect(onSave).not.toHaveBeenCalled();
  expect(namingFields(panel).maxLength.value).toBe(value);
  const frame = panel.shadowRoot?.querySelector("settings-panel-frame");
  expect(Reflect.get(frame ?? {}, "notices")).toContainEqual({ type: "error", content: "Maximum title length must be an integer from 1 to 120." });
  await editNaming(panel, { maxLength: "12" });
  expect(Reflect.get(panel, "namingLocalError")).toBe("");
});

it("retains drafts across callback rejection and parent-handled failure", async () => {
  const panel = await mountNamingPanel();
  await editNaming(panel, { prompt: "Edited", maxLength: "20" });
  panel.onSave = vi.fn(() => Promise.reject(new Error("request failed")));
  await callPanelPromise(panel, "saveSessionNaming", new Event("submit", { cancelable: true }));
  expect(namingFields(panel).prompt.value).toBe("Edited");
  panel.onSave = vi.fn(() => Promise.resolve());
  panel.error = "Failed to save session-daemon config on local (local gateway): disk failure";
  await submitNaming(panel);
  expect(namingFields(panel).prompt.value).toBe("Edited");
  expect(Reflect.get(panel, "namingDraftDirty")).toBe(true);
  panel.configResponse = configResponse({ sessionNaming: { prompt: "Edited", maxLength: 20 } });
  await panel.updateComplete;
  expect(Reflect.get(panel, "namingDraftDirty")).toBe(false);
});

it("keeps independent dirty drafts across unrelated responses", async () => {
  const panel = await mountNamingPanel(configResponse({ agent: { command: "pi", dir: "/srv/pi" } }));
  await editNaming(panel, { prompt: "Edited" });
  callPanelMethod(panel, "updateAgentDraft", { command: "other", dir: "/srv/other" });
  panel.configResponse = configResponse({ agent: { command: "pi", dir: "/srv/pi" }, spawnSessions: true });
  await panel.updateComplete;
  expect(namingFields(panel).prompt.value).toBe("Edited");
  panel.configResponse = configResponse({ agent: { command: "pi", dir: "/srv/pi" }, sessionNaming: { prompt: "Edited" } });
  await panel.updateComplete;
  expect(Reflect.get(panel, "namingDraftDirty")).toBe(false);
  expect(Reflect.get(panel, "agentDraft")).toEqual({ command: "other", dir: "/srv/other" });
  expect(Reflect.get(panel, "agentDraftDirty")).toBe(true);
});

it("resets naming on target identity changes and unavailable config", async () => {
  const same = configResponse({ sessionNaming: { prompt: "Stored", maxLength: 12 } });
  const panel = await mountNamingPanel(same);
  panel.targetId = "a";
  panel.targetLabel = "same label";
  await panel.updateComplete;
  await editNaming(panel, { prompt: "Old target edit" });
  panel.targetId = "b";
  panel.configResponse = same;
  await panel.updateComplete;
  expect(namingFields(panel).prompt.value).toBe("Stored");
  expect(Reflect.get(panel, "namingDraftDirty")).toBe(false);
  panel.configResponse = undefined;
  await panel.updateComplete;
  expect(Reflect.get(panel, "namingDraft")).toEqual({ prompt: "", maxLength: "" });
  expect(Reflect.get(panel, "namingLocalError")).toBe("");
});

it.each(["unknown", "unsupported"] as const)("fails closed for %s naming and recovers same-target edits", async (state) => {
  const panel = await mountNamingPanel(configResponse({ sessionNaming: { prompt: "Stored" }, spawnSessions: false }));
  const onSave = vi.fn();
  panel.onSave = onSave;
  await editNaming(panel, { prompt: "Keep this edit" });
  panel.namingSupport = { state, message: "Selected-machine settings are not available on Lab Mac." };
  await panel.updateComplete;
  expect(namingFields(panel).save.disabled).toBe(true);
  await callPanelPromise(panel, "saveSessionNaming", new Event("submit", { cancelable: true }));
  expect(onSave).not.toHaveBeenCalled();
  const toggle = panel.shadowRoot?.querySelector('.toggle input');
  expect(toggle instanceof HTMLInputElement && toggle.disabled).toBe(false);
  panel.namingSupport = { state: "supported" };
  await panel.updateComplete;
  expect(namingFields(panel).prompt.value).toBe("Keep this edit");
});
```

Import `SESSION_NAMING_PLACEHOLDERS` from the helper. Add DOM cases for loading, saving, directly instantiated unknown support, and an unavailable configuration. The loading case is a pure panel-boundary case: set `loading = true` with a configured `configResponse`, await `updateComplete`, assert the textarea, maximum-length input, and save button are disabled, dispatch submit, and assert `onSave` is not called. The unavailable-config case asserts the form is absent and the existing loading/unavailable card remains. The saving case asserts the exact callback patch and that no profile or listener key is present. The unknown-support case dispatches a real submit event and asserts `onSave` is not called.

Add a support-recovery case with one unchanged response object. Set `namingSupport` to unknown, await the update, then set it to supported and await the update. Assert the configured prompt and maximum initialize only after support is verified. Add a target-id change case with identical labels and identical config objects that asserts the old dirty draft is cleared before the new target's draft initializes. Assert the exact success notice text and all required explanatory copy in DOM text. Assert direct handler submission never calls `onSave` in each blocked state. Add a clean-support-discovery case with one unchanged response object, switch support from unknown to supported, and assert configured values initialize. Add an overlong textarea case and assert the exact prompt validation error with no save. Use `sessiondPanelNotices` for notice ordering, and DOM text for form content. Assert all required facts, associated labels, form order between config path and Listener, and the exact success message specified in Global Constraints. Retain every existing listener badge, coherence warning, profile activation, and read-only assertion.

- [ ] **Step 2** Run `npm test -- --run src/client/src/components/settings/SettingsSessiondPanel.test.ts` and record missing controls/properties and lifecycle failures before the production edits.

- [ ] **Step 3** Import the helper values/types. Add `@property() targetId = "local"`, `@property({ attribute: false }) namingSupport: SessionNamingSettingsSupport = { state: "unknown" }`, and three local `@state()` fields initialized to the helper's empty draft, `false`, and `""`. Extend `willUpdate` without losing the independent existing agent lifecycle. Preserve the existing agent branch under `changed.has("configResponse")`, then run this naming branch.

```ts
if (changed.has("targetId")) {
  this.namingDraft = emptySessionNamingConfigDraft();
  this.namingDraftDirty = false;
  this.namingLocalError = "";
}
if (!changed.has("configResponse") && !changed.has("targetId") && !changed.has("namingSupport")) return;
if (this.configResponse === undefined) {
  this.namingDraft = emptySessionNamingConfigDraft();
  this.namingDraftDirty = false;
  this.namingLocalError = "";
  return;
}
if (this.namingSupport.state !== "supported") return;
if (!this.namingDraftDirty || sessionNamingDraftMatchesConfig(this.namingDraft, this.configResponse.config.sessionNaming)) {
  this.namingDraft = sessionNamingDraftFromConfig(this.configResponse.config.sessionNaming);
  this.namingDraftDirty = false;
  this.namingLocalError = "";
}
```

Remove the old unconditional early return for a non-config property change so support and target changes reach the naming branch. Inside the agent branch, an undefined response clears agent fields, and a defined response adopts only if clean or matching. Do not return out of that branch before processing naming.

- [ ] **Step 4** Insert this form immediately after `.config-path-card` and before `.listener-card` within the existing loaded-config branch. All fields disable on `loading`, `saving`, or support other than supported. The enclosing config branch supplies the unavailable-config rendering.

```ts
<form class="naming-form" aria-label="Automatic session naming" @submit=${(event: Event) => { void this.saveSessionNaming(event); }}>
  <h3>Automatic session naming</h3>
  <p>These settings are machine-global on ${this.targetLabel} and apply to new automatic titles.</p>
  ${this.namingSupport.state === "supported" ? null : html`<p class="naming-support-message">${this.namingSupport.message ?? "Automatic session naming support could not be verified for this machine."}</p>`}
  <label class="field" for="session-naming-prompt">
    <span class="field-heading">Title instruction</span>
    <textarea
      id="session-naming-prompt"
      class="text-input"
      rows="4"
      .value=${this.namingDraft.prompt}
      .placeholder=${SESSION_NAMING_PLACEHOLDERS.prompt}
      ?disabled=${this.loading || this.saving || this.namingSupport.state !== "supported"}
      @input=${(event: Event) => { this.updateNamingDraft({ prompt: inputValue(event) }); }}
    ></textarea>
    <small>Optional. Leave empty to use the built-in instruction. At most 2,000 characters, measured in UTF-16 code units after trimming.</small>
  </label>
  <label class="field" for="session-naming-max-length">
    <span class="field-heading">Maximum title length</span>
    <input
      id="session-naming-max-length"
      class="text-input"
      type="text"
      inputmode="numeric"
      .value=${this.namingDraft.maxLength}
      .placeholder=${SESSION_NAMING_PLACEHOLDERS.maxLength}
      ?disabled=${this.loading || this.saving || this.namingSupport.state !== "supported"}
      @input=${(event: Event) => { this.updateNamingDraft({ maxLength: inputValue(event) }); }}
    >
    <small>Optional integer from 1 through 120 Unicode code points. Leave empty to use the default of 60.</small>
  </label>
  <p>The instruction is a request to the title model. A requested language, separator, prefix, punctuation style, or output format is not guaranteed.</p>
  <p>Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.</p>
  <footer class="form-actions">
    <button class="primary" type="submit" ?disabled=${this.loading || this.saving || this.namingSupport.state !== "supported"}>Save naming settings</button>
  </footer>
</form>
```

Add these methods without serializing profile or listener state. Do not clear the dirty draft after awaiting the parent callback, because the parent catches HTTP failures itself.

```ts
private updateNamingDraft(patch: Partial<SessionNamingConfigDraft>): void {
  this.namingDraft = { ...this.namingDraft, ...patch };
  this.namingDraftDirty = true;
  this.namingLocalError = "";
}

private async saveSessionNaming(event: Event): Promise<void> {
  event.preventDefault();
  if (this.loading || this.saving || this.configResponse === undefined || this.namingSupport.state !== "supported") return;
  this.namingLocalError = "";
  try {
    const patch = sessionNamingConfigPatchFromDraft(this.namingDraft);
    await this.onSave?.(patch);
  } catch (error) {
    this.namingLocalError = errorMessage(error);
  }
}
```

Extend `inputValue` with an `HTMLTextAreaElement` branch. In `panelNotices`, pass `error: [this.namingLocalError, this.agentLocalError, this.error].filter((message) => message !== "").join("\n")`. Keep the existing pure notice context and warning order. Add textarea to the inherited-font selector, style `.naming-form` as a themed bordered grid card with `gap: 14px`, `padding: 12px`, `border-radius: 10px`, `border: 1px solid var(--pi-border)`, `background: var(--pi-surface)`, and `min-width: 0`. Give its paragraphs `margin: 0`, `line-height: 1.45`, `color: var(--pi-muted)` and its textarea `resize: vertical`. Reuse `.text-input` for width, font, disabled, and focus styling.

Replace `sessiondDescription` with this target-aware copy.

```ts
export function sessiondDescription(targetLabel: string): string {
  return `Configure the Pi-compatible agent profile, session tools, and automatic session naming for ${targetLabel}. Profile, session tool, and listener changes keep their existing restart requirements. Automatic naming changes apply to new title attempts without restarting the session daemon.`;
}
```

- [ ] **Step 5** Extend `settingsSessiondConfig.test.ts`. Keep production merge code unchanged and import `sessionNamingConfigPatchFromDraft` into this test file.

```ts
it.each([{ prompt: "Use Chinese", maxLength: 12 }, {}])("merges local naming %j without dropping gateway fields", (sessionNaming) => {
  const gateway = configResponse({ host: "127.0.0.1", shortcuts: { "core:view.chat": "mod+1" }, sessionNaming: { prompt: "Old" } });
  const selected = configResponse({ sessionNaming });
  const merged = mergeSelectedMachineSessiondConfig(gateway, selected);
  expect(merged.config).toEqual({ host: "127.0.0.1", shortcuts: { "core:view.chat": "mod+1" }, sessionNaming });
  expect(merged.effectiveConfig).toEqual(merged.config);
});

it("keeps all daemon draft builders out of listener configuration", () => {
  const patches = [
    spawnSessionsConfigPatch(false), subsessionsConfigPatch(true),
    agentProfileConfigPatchFromDraft({ command: "pi", dir: "/srv/pi" }),
    sessionNamingConfigPatchFromDraft({ prompt: "Use Chinese", maxLength: "12" }),
  ];
  for (const patch of patches) {
    expect(patch).not.toHaveProperty("sessiond");
    expect(patch).not.toHaveProperty("sessiondListener");
  }
});
```

- [ ] **Step 6** Verify helper, panel, listener, notice, and merge behavior.

```bash
npm test -- --run src/client/src/components/settings/settingsSessionNaming.test.ts src/client/src/components/settings/SettingsSessiondPanel.test.ts src/client/src/components/settings/settingsSessiondConfig.test.ts
npm run typecheck
npx eslint src/client/src/components/settings/SettingsSessiondPanel.ts src/client/src/components/settings/SettingsSessiondPanel.test.ts src/client/src/components/settings/settingsSessiondConfig.test.ts
git diff --check
```

- [ ] **Step 7** Commit the panel feature and DOM regressions.

```bash
git add src/client/src/components/settings/SettingsSessiondPanel.ts src/client/src/components/settings/SettingsSessiondPanel.test.ts src/client/src/components/settings/settingsSessiondConfig.test.ts
git commit -m "feat(settings): add automatic naming form and draft lifecycle"
```

## Task 7: Guard dialog naming admission, target ownership, and save publication

**Implementer tier:** Advanced

**Files:**
- Modify: `src/client/src/components/SettingsDialog.ts:1-96`
- Modify: `src/client/src/components/SettingsDialog.ts:205-235`
- Modify: `src/client/src/components/SettingsDialog.ts:440-462`
- Modify: `src/client/src/components/SettingsDialog.ts:676-710`
- Modify: `src/client/src/components/SettingsDialog.ts:1024-1031`
- Modify: `src/client/src/components/SettingsDialog.ts:1072-1080`
- Test: `src/client/src/components/SettingsDialog.sessiond.test.ts`

**Interfaces:**
- Consumes: Task 2's `sessionNamingSettingsSupport(target: SettingsMachineTarget, runtime: Pick<MachineRuntime, "machineId" | "ok" | "capabilities"> | undefined): SessionNamingSettingsSupport`, where support has `state: "supported" | "unsupported" | "unknown"` and optional `message: string`.
- Consumes: Task 6's `SettingsSessiondPanel.targetId: string`, `.namingSupport: SessionNamingSettingsSupport`, `.configResponse: PiWebUiConfigResponse | undefined`, and unchanged `.onSave?: (config: PiWebUiConfigValues) => void | Promise<void>`.
- Consumes: existing `configApi.config(machineId?: string): Promise<PiWebUiConfigResponse>`, `configApi.saveConfig(config: PiWebUiConfigValues, machineId?: string): Promise<PiWebUiConfigResponse>`, `mergeSelectedMachineSessiondConfig(base: PiWebUiConfigResponse, selectedMachine: PiWebUiConfigResponse): PiWebUiConfigResponse`, `settingsMachineTargetLabel(target: SettingsMachineTarget): string`, and `friendlySelectedMachineSettingsErrorMessage(message: string, target: SettingsMachineTarget): string`.
- Consumes: existing dialog `selectedMachineSettingsSupport(target?: SettingsMachineTarget): SelectedMachineSettingsSupport`, `agentProfileSettingsSupport(target?: SettingsMachineTarget): AgentProfileSettingsSupport`, `isCurrentSessiondLoad(requestSeq: number, target: SettingsMachineTarget): boolean`, `isCurrentSettingsTarget(target: SettingsMachineTarget): boolean`, and `resetSessiondStateForTargetChange(): void`.
- Consumes: `SettingsDialog.testSupport.ts` exports `remoteMachine`, `secondRemoteMachine`, `configResponse(config: PiWebUiConfigValues): PiWebUiConfigResponse`, `deferred<T>(): Deferred<T>`, `callDialogPromise(dialog: SettingsDialog, methodName: string, ...args: readonly unknown[]): Promise<void>`, `callDialogUpdated(dialog: SettingsDialog, changed: Map<string, unknown>): void`, `getDialogProperty`, `setDialogProperty`, and `stubWindowTimers`. Reuse these unchanged.
- Produces: unchanged `saveSessiondConfig(config: PiWebUiConfigValues): Promise<void>` with a naming-own-property guard immediately before the request, private `sessiondConfigTargetId: string | undefined`, private `sessiondTargetGeneration = 0`, existing load sequence retirement at save admission and acknowledgement, and `showSavedMessage(message = "Config saved."): void`.

- [ ] **Step 1** Add explicit naming runtime fixtures to `SettingsDialog.sessiond.test.ts`. Import `MachineRuntime` from `../api`. Keep existing package-management fixture unchanged.

```ts
const routeCapability = PI_WEBUI_CAPABILITIES.selectedMachineSettings;
const namingCapability = PI_WEBUI_CAPABILITIES.sessionNamingSettings;
const namingSavedMessage = "Automatic session naming saved. Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.";
const namingUnavailable = "Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.";

function namingRuntime(capabilities: NonNullable<MachineRuntime["capabilities"]> = [routeCapability, namingCapability]): MachineRuntime {
  return { machineId: remoteMachine.id, ok: true, checkedAt: "now", capabilities };
}
```

Add direct callback admission tests, including empty-object clear and a mixed patch. An incidental naming response never substitutes for capability evidence.

```ts
const unavailableNamingRuntimes: (MachineRuntime | undefined)[] = [
  undefined,
  namingRuntime([routeCapability]),
  namingRuntime([namingCapability]),
  namingRuntime([]),
  { ...namingRuntime(), ok: false },
  { machineId: remoteMachine.id, ok: true, checkedAt: "now" },
  { ...namingRuntime(), machineId: secondRemoteMachine.id },
];

it.each(unavailableNamingRuntimes.map((runtime, index) => ({ runtime, index })))
("blocks direct naming saves for runtime case $index", async ({ runtime }) => {
  const save = vi.spyOn(configApi, "saveConfig");
  const dialog = new SettingsDialog();
  dialog.machine = remoteMachine;
  dialog.machineRuntime = runtime;
  for (const patch of [
    { sessionNaming: { prompt: "Use Chinese", maxLength: 12 } },
    { sessionNaming: {} },
    { sessionNaming: {}, spawnSessions: false },
  ]) {
    setDialogProperty(dialog, "savedMessage", namingSavedMessage);
    await callDialogPromise(dialog, "saveSessiondConfig", patch);
    expect(save).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "sessiondError")).toBe(namingUnavailable);
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  }
});

it.each([{}, { prompt: "Use Chinese", maxLength: 12 }])("saves supported remote naming and clears through the remote id %j", async (sessionNaming) => {
  stubWindowTimers();
  const saved = configResponse({ sessionNaming });
  const save = vi.spyOn(configApi, "saveConfig").mockResolvedValue(saved);
  const dialog = new SettingsDialog();
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime();
  const gateway = configResponse({ host: "127.0.0.1" });
  setDialogProperty(dialog, "configResponse", gateway);
  await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming });
  expect(save).toHaveBeenCalledExactlyOnceWith({ sessionNaming }, remoteMachine.id);
  expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(saved);
  expect(getDialogProperty(dialog, "sessiondConfigTargetId")).toBe(remoteMachine.id);
  expect(getDialogProperty(dialog, "configResponse")).toBe(gateway);
  expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
});

it("uses local naming without runtime and keeps unrelated remote saves usable", async () => {
  stubWindowTimers();
  const saved = configResponse({ sessionNaming: {} });
  const save = vi.spyOn(configApi, "saveConfig").mockResolvedValue(saved);
  const local = new SettingsDialog();
  setDialogProperty(local, "configResponse", configResponse({ host: "127.0.0.1" }));
  await callDialogPromise(local, "saveSessiondConfig", { sessionNaming: {} });
  expect(save).toHaveBeenLastCalledWith({ sessionNaming: {} }, "local");
  expect(getDialogProperty(local, "configResponse")).toMatchObject({ config: { host: "127.0.0.1", sessionNaming: {} } });
  const remote = new SettingsDialog();
  remote.machine = remoteMachine;
  remote.machineRuntime = namingRuntime([routeCapability, PI_WEBUI_CAPABILITIES.agentProfileConfig]);
  for (const patch of [{ spawnSessions: false }, { subsessions: true }, { agent: { command: "pi", dir: "/srv/pi" } }]) {
    await callDialogPromise(remote, "saveSessiondConfig", patch);
    expect(save).toHaveBeenLastCalledWith(patch, remoteMachine.id);
    expect(getDialogProperty(remote, "savedMessage")).toBe("Config saved.");
  }
});

it("rechecks the latest naming capability after preparing the panel", async () => {
  const save = vi.spyOn(configApi, "saveConfig");
  const dialog = new SettingsDialog();
  dialog.section = "sessiond";
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime();
  expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toEqual({ state: "supported" });
  dialog.machineRuntime = namingRuntime([routeCapability]);
  await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
  expect(save).not.toHaveBeenCalled();
  expect(getDialogProperty(dialog, "sessiondError")).toBe(namingUnavailable);
});
```

- [ ] **Step 2** Add load, property binding, and reactive capability cases. For local and supported remote GETs, assert the selected id, adopted response identity, and response-owner id. For a route-only remote, permit exactly the existing shared GET, assert naming support is unavailable, and assert no extra GET or naming PUT occurs. For missing generic route capability, preserve the current zero-request load path.

```ts
it("recomputes naming support independently and hides a previous target response before updated", async () => {
  const saved = configResponse({ sessionNaming: { prompt: "Use Chinese" } });
  const load = vi.spyOn(configApi, "config").mockResolvedValue(saved);
  const dialog = new SettingsDialog();
  dialog.section = "sessiond";
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime([routeCapability]);
  await callDialogPromise(dialog, "loadSessiondConfigForTarget");
  expect(load).toHaveBeenCalledExactlyOnceWith(remoteMachine.id);
  expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toMatchObject({ state: "unsupported", message: namingUnavailable });
  expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBe(saved);
  const oldRuntime = dialog.machineRuntime;
  dialog.machineRuntime = namingRuntime();
  callDialogUpdated(dialog, new Map([["machineRuntime", oldRuntime]]));
  expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toEqual({ state: "supported" });
  expect(load).toHaveBeenCalledOnce();
  dialog.machine = secondRemoteMachine;
  expect(templateValueAfterMarker(renderActiveSection(dialog), ".targetId=")).toBe(secondRemoteMachine.id);
  expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBeUndefined();
});
```

Use the existing TemplateResult helper only to assert parent property bindings. New form interaction remains covered with DOM events in the panel test. The property-binding assertions must cover `.targetId`, `.namingSupport`, and the owner-filtered `.configResponse` for local and remote targets. Add a route-only remote case where the shared config GET is allowed once for existing controls, naming support is unavailable, and no naming-specific request is issued. Add a missing-route-capability case proving the existing zero-request load behavior remains. Add direct callback tests for unknown runtime, failed runtime, missing capabilities, and missing each required capability, plus a supported unrelated `spawnSessions`, `subsessions`, and agent-profile save case.

The deferred save tests must assert that an A → B → A switch suppresses the obsolete response, error, and success notice while keeping `saving` true until the accepted request settles. The deferred GET ordering test must assert a save retires a GET started before and during the save. The custom timer test must capture the exact callback, expire it, set a newer notice, expire the old callback again, and assert the newer notice survives.

- [ ] **Step 3** Add deferred-operation tests before editing request ownership. These tests pin busy ownership and A → B → A completion isolation.

```ts
it.each(["success", "failure"] as const)("suppresses an earlier A visit save %s and retains busy ownership", async (outcome) => {
  stubWindowTimers();
  const pending = deferred<PiWebUiConfigResponse>();
  const save = vi.spyOn(configApi, "saveConfig").mockReturnValue(pending.promise);
  const dialog = new SettingsDialog();
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime();
  const saving = callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
  dialog.machine = secondRemoteMachine;
  callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
  expect(getDialogProperty(dialog, "saving")).toBe(true);
  dialog.machine = remoteMachine;
  callDialogUpdated(dialog, new Map([["machine", secondRemoteMachine]]));
  const current = configResponse({ sessionNaming: { prompt: "New visit" } });
  setDialogProperty(dialog, "sessiondConfigResponse", current);
  setDialogProperty(dialog, "sessiondConfigTargetId", remoteMachine.id);
  await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { prompt: "Second save" } });
  expect(save).toHaveBeenCalledOnce();
  if (outcome === "success") pending.resolve(configResponse({ sessionNaming: {} }));
  else pending.reject(new Error("Remote machine timeout"));
  await saving;
  expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(current);
  expect(getDialogProperty(dialog, "sessiondError")).toBe("");
  expect(getDialogProperty(dialog, "savedMessage")).toBe("");
  expect(getDialogProperty(dialog, "saving")).toBe(false);
});

it.each(["before", "during"] as const)("retires a GET started %s a successful naming save", async (when) => {
  stubWindowTimers();
  const read = deferred<PiWebUiConfigResponse>();
  const write = deferred<PiWebUiConfigResponse>();
  vi.spyOn(configApi, "config").mockReturnValue(read.promise);
  vi.spyOn(configApi, "saveConfig").mockReturnValue(write.promise);
  const dialog = new SettingsDialog();
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime();
  let loading: Promise<void> | undefined;
  if (when === "before") loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
  const saving = callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { maxLength: 20 } });
  expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
  if (when === "during") loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
  const committed = configResponse({ sessionNaming: { maxLength: 20 } });
  write.resolve(committed);
  await saving;
  read.resolve(configResponse({ sessionNaming: { maxLength: 12 } }));
  await loading;
  expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(committed);
  expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
  expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
});
```

Add the stale-load and current-save failure tables below. Extend the existing stale-save test to assert busy state remains true after the target change until settlement.

```ts
it.each(["success", "failure"] as const)("suppresses an earlier A visit load %s", async (outcome) => {
  const pending = deferred<PiWebUiConfigResponse>();
  vi.spyOn(configApi, "config").mockReturnValue(pending.promise);
  const dialog = new SettingsDialog();
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime();
  const loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
  dialog.machine = secondRemoteMachine;
  callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
  dialog.machine = remoteMachine;
  callDialogUpdated(dialog, new Map([["machine", secondRemoteMachine]]));
  const current = configResponse({ sessionNaming: { prompt: "Current visit" } });
  setDialogProperty(dialog, "sessiondConfigResponse", current);
  setDialogProperty(dialog, "sessiondConfigTargetId", remoteMachine.id);
  setDialogProperty(dialog, "savedMessage", namingSavedMessage);
  if (outcome === "success") pending.resolve(configResponse({ sessionNaming: {} }));
  else pending.reject(new Error("Remote machine unavailable"));
  await loading;
  expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(current);
  expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
  expect(getDialogProperty(dialog, "sessiondError")).toBe("");
  expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
});

it.each([
  {
    source: "Remote machine timeout",
    friendly: "Timed out while contacting Lab Mac for selected-machine settings. The operation may still be running remotely; reload before retrying.",
  },
  {
    source: "Remote machine unavailable",
    friendly: "Could not reach Lab Mac for selected-machine settings. Check the machine connection and try again.",
  },
  {
    source: "PI WEBUI selected-machine config sessionNaming.maxLength must be an integer between 1 and 120: request",
    friendly: "PI WEBUI selected-machine config sessionNaming.maxLength must be an integer between 1 and 120: request",
  },
])("keeps target-qualified save failure $source without success or retry", async ({ source, friendly }) => {
  stubWindowTimers();
  const save = vi.spyOn(configApi, "saveConfig").mockRejectedValue(new Error(source));
  const dialog = new SettingsDialog();
  dialog.machine = remoteMachine;
  dialog.machineRuntime = namingRuntime();
  setDialogProperty(dialog, "savedMessage", namingSavedMessage);
  await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { maxLength: 12 } });
  expect(save).toHaveBeenCalledOnce();
  expect(getDialogProperty(dialog, "sessiondError")).toBe(`Failed to save session-daemon config on Lab Mac (remote machine): ${friendly}`);
  expect(getDialogProperty(dialog, "savedMessage")).toBe("");
  expect(getDialogProperty(dialog, "saving")).toBe(false);
});
```

The timeout assertion keeps existing reload-before-retry guidance because a remote write may already have committed. Do not retry the write.

- [ ] **Step 4** Add custom-success timer tests with captured callbacks, then run `npm test -- --run src/client/src/components/SettingsDialog.sessiond.test.ts` and record admission, generation, GET ordering, and timer failures.

```ts
it("expires the custom naming notice and preserves a newer different notice", async () => {
  let expire: (() => void) | undefined;
  const clearTimeout = vi.fn();
  const setTimeout = vi.fn((callback: () => void) => { expire = callback; return 1; });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.spyOn(configApi, "saveConfig").mockResolvedValue(configResponse({ sessionNaming: {} }));
  const dialog = new SettingsDialog();
  await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
  expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
  expect(setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 3000);
  expire?.();
  expect(getDialogProperty(dialog, "savedMessage")).toBe("");
  await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
  setDialogProperty(dialog, "savedMessage", "Newer notice");
  expire?.();
  expect(getDialogProperty(dialog, "savedMessage")).toBe("Newer notice");
  dialog.disconnectedCallback();
  expect(getDialogProperty(dialog, "savedMessageTimer")).toBeUndefined();
});
```

Also verify a blocked attempt clears an earlier success message and never schedules a new success timer. Use captured callbacks or fake clocks, with restoration in `afterEach`.

- [ ] **Step 5** Import `sessionNamingSettingsSupport` into the dialog. Add the private response-owner field and generation counter beside `sessiondLoadRequestSeq`. In `renderActiveSection`, bind `targetId`, recompute `namingSupport` from the current target/runtime every render, and hide a response whose owner differs from the selected target.

```ts
.configResponse=${this.sessiondConfigTargetId === this.settingsTarget().id ? this.sessiondConfigResponse : undefined}
.targetId=${this.settingsTarget().id}
.namingSupport=${sessionNamingSettingsSupport(this.settingsTarget(), this.machineRuntime)}
```

In `loadSessiondConfigForTarget`, set `sessiondConfigTargetId = undefined` on the existing unsupported branch and set it to `target.id` when adopting a current successful response. Keep generic route support and request guards unchanged. A runtime change already causes a Lit render, so naming support changes do not need a new request or a broader global support policy. In `resetSessiondStateForTargetChange`, increment both load sequence and target generation, clear response owner, response, loading, error, and saved message, and leave an accepted save's `saving` ownership intact.

- [ ] **Step 6** Replace `saveSessiondConfig` with this flow. The naming admission check runs synchronously immediately before `configApi.saveConfig`, uses `Object.hasOwn`, and admits no partial mixed patch.

```ts
private async saveSessiondConfig(config: PiWebUiConfigValues): Promise<void> {
  if (this.saving) return;
  this.savedMessage = "";
  const target = this.settingsTarget();
  const generation = this.sessiondTargetGeneration;
  const support = this.selectedMachineSettingsSupport(target);
  if (isSelectedMachineSettingsUnsupported(support)) {
    this.sessiondError = support.message ?? `Selected-machine settings are not available on ${settingsMachineTargetLabel(target)}.`;
    return;
  }
  if (config.agent !== undefined) {
    const profileSupport = this.agentProfileSettingsSupport(target);
    if (!isAgentProfileSettingsSupported(profileSupport)) {
      this.sessiondError = profileSupport.message ?? `Pi-compatible agent profile settings are not available on ${settingsMachineTargetLabel(target)}.`;
      return;
    }
  }
  this.saving = true;
  this.sessiondError = "";
  try {
    if (Object.hasOwn(config, "sessionNaming")) {
      const namingSupport = sessionNamingSettingsSupport(target, this.machineRuntime);
      if (namingSupport.state !== "supported") {
        this.sessiondError = namingSupport.message ?? `Selected-machine settings are not available on ${settingsMachineTargetLabel(target)}.`;
        return;
      }
    }
    this.sessiondLoadRequestSeq += 1;
    this.sessiondLoading = false;
    const response = await configApi.saveConfig(config, target.id);
    if (generation !== this.sessiondTargetGeneration || !this.isCurrentSettingsTarget(target)) return;
    this.sessiondLoadRequestSeq += 1;
    this.sessiondLoading = false;
    this.sessiondConfigResponse = response;
    this.sessiondConfigTargetId = target.id;
    if (target.kind === "local" && this.configResponse !== undefined) {
      this.configResponse = mergeSelectedMachineSessiondConfig(this.configResponse, response);
    }
    this.showSavedMessage(Object.hasOwn(config, "sessionNaming")
      ? "Automatic session naming saved. Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began."
      : "Config saved.");
  } catch (error) {
    if (generation === this.sessiondTargetGeneration && this.isCurrentSettingsTarget(target)) {
      this.sessiondError = `Failed to save session-daemon config on ${settingsMachineTargetLabel(target)}: ${friendlySelectedMachineSettingsErrorMessage(errorMessage(error), target)}`;
    }
  } finally {
    this.saving = false;
  }
}
```

There is no awaited operation between naming support validation and starting the request. The synchronous sequence/loading updates retire older reads. A current successful save retires reads that began during the save before publishing the acknowledged snapshot. Target changes never cancel or replay the mutation. Keep the existing local merge semantics and leave remote saves out of gateway state.

Change only the private notice helper's signature/body as follows. Keep existing disconnect and target-reset cleanup.

```ts
private showSavedMessage(message = "Config saved."): void {
  this.savedMessage = message;
  if (this.savedMessageTimer !== undefined) window.clearTimeout(this.savedMessageTimer);
  this.savedMessageTimer = window.setTimeout(() => {
    if (this.savedMessage === message) this.savedMessage = "";
    this.savedMessageTimer = undefined;
  }, 3000);
}
```

- [ ] **Step 7** Run the focused dialog, panel, helper, and merge tests, followed by typecheck and lint. Existing other SettingsDialog test files run again in integrated verification.

```bash
npm test -- --run src/client/src/components/SettingsDialog.sessiond.test.ts src/client/src/components/settings/SettingsSessiondPanel.test.ts src/client/src/components/settings/settingsSessionNaming.test.ts src/client/src/components/settings/settingsSessiondConfig.test.ts
npm run typecheck
npx eslint src/client/src/components/SettingsDialog.ts src/client/src/components/SettingsDialog.sessiond.test.ts
git diff --check
```

If a test that injects `sessiondConfigResponse` also renders it, set `sessiondConfigTargetId` consistently or adopt it through the real load/save method. Avoid loosening owner filtering to satisfy an incomplete fixture. Do not change unrelated test-support runtime capabilities globally.

- [ ] **Step 8** Commit dialog admission and lifecycle guards.

```bash
git add src/client/src/components/SettingsDialog.ts src/client/src/components/SettingsDialog.sessiond.test.ts
git commit -m "fix(settings): guard naming saves and selected-target publication"
```

## Task 8: Prove live naming config reload and captured in-flight settings

**Implementer tier:** Advanced

**Files:**
- Test: `src/server/sessions/piSessionService.promptQueue.test.ts`

**Interfaces:**
- Consumes: existing `PiSessionService.prompt(ref: PiSessionLookup, text: unknown, streamingBehavior?: unknown, attachments?: unknown, options?: { echoUserMessage?: boolean }): Promise<void>`, where `PiSessionLookup` is the existing `SessionRouteLookup` alias, `dispose(): Promise<void>`, and its default `sessionNaming` supplier. Leave the supplier uninjected.
- Consumes: `createFilePiWebUiConfigService(options?: LoadOptions, coordinator?: PiWebUiConfigMutationCoordinator): PiWebUiConfigService` imported from `../configRoutes.js` in this test file, and its `update(mutate: (current: PiWebUiConfigValues) => PiWebUiConfigValues): PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>` method.
- Consumes: test helpers `fakeRuntime`, `runtimeCreator`, `sessionGateway`, `sessionRecord`, `sessionRef`, `testModel`, `testModelRuntime`, `CapturingSessionEventHub`, and `RuntimeCreator = NonNullable<PiSessionServiceDependencies["createAgentRuntime"]>` from `piSessionService.testSupport.ts`.
- Consumes: file-local `utilityResolverFor`, `utilityCandidate`, `completedTitleStream`, `failedTitleStream`, `titleAssistantMessage`, `deferredTitleStream`, and `flushPendingMicrotasks`, plus `createAssistantMessageEventStream()` from the installed Pi AI package.
- Produces: same-service file-backed regression cases for a later naming request, a pending earlier request, a fallback candidate, a plain-text fallback, and an already-named session. No change to `piSessionService.ts`, `sessiond.ts`, or protocol declarations is planned.

- [ ] **Step 1** Add `createFilePiWebUiConfigService` to the prompt-queue test imports. Add this test table near `applies the configured title instruction and length limit`. The service must use its default file-reading supplier, with only the environment/path and fake runtime/model boundaries controlled.

```ts
it.each(["generated", "fallback"] as const)("reloads naming on one live service and captures earlier settings for %s", async (outcome) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-webui-live-naming-"));
  let service: PiSessionService | undefined;
  let finishPending: (() => void) | undefined;
  try {
    const path = join(directory, "config.json");
    const data = join(directory, "data");
    vi.stubEnv("PI_WEBUI_CONFIG", path);
    vi.stubEnv("PI_WEBUI_DATA_DIR", data);
    const env = { PI_WEBUI_CONFIG: path, PI_WEBUI_DATA_DIR: data };
    const config = createFilePiWebUiConfigService({ env });
    const oldPrompt = "Use the original instruction";
    const newPrompt = "Use the later instruction";
    await writeFile(path, JSON.stringify({ sessionNaming: { prompt: oldPrompt, maxLength: 8 } }));
    const active = testModel();
    const lightweight = { ...active, id: "utility-live-naming" };
    const pending = createAssistantMessageEventStream();
    let ended = false;
    finishPending = () => {
      if (ended) return;
      const message = titleAssistantMessage(lightweight.id, { stopReason: "error", errorMessage: "test cleanup" });
      pending.push({ type: "error", reason: "error", error: message });
      pending.end(message);
      ended = true;
    };
    const firstStream = vi.fn<StreamFn>()
      .mockImplementationOnce(() => pending)
      .mockImplementation((model) => outcome === "generated"
        ? completedTitleStream(model.id, "甲乙丙丁戊己庚辛壬癸子丑")
        : failedTitleStream(model.id));
    const secondStream = vi.fn<StreamFn>((model) => completedTitleStream(model.id, "甲乙丙丁戊己庚辛壬癸子丑"));
    const alreadyNamed = fakeRuntime("already-named", { sessionName: "Stored title" });
    const first = fakeRuntime("old-naming", { model: active, agent: { streamFunction: firstStream } });
    const second = fakeRuntime("new-naming", { model: active, agent: { streamFunction: secondStream } });
    const runtimes = [first.runtime, second.runtime, alreadyNamed.runtime];
    const createAgentRuntime: RuntimeCreator = async () => {
      await Promise.resolve();
      const runtime = runtimes.shift();
      if (runtime === undefined) throw new Error("Unexpected runtime creation");
      return runtime;
    };
    service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      utilityModelResolver: utilityResolverFor([utilityCandidate(lightweight, "low")]),
      createAgentRuntime,
      sessionManager: sessionGateway([sessionRecord("old-naming"), sessionRecord("new-naming"), sessionRecord("already-named")]),
      heartbeatIntervalMs: 60_000,
    });
    await service.prompt(sessionRef("old-naming"), "甲乙丙丁戊己庚辛壬癸子丑");
    await vi.waitFor(() => { expect(firstStream).toHaveBeenCalledOnce(); });
    expect(first.session.sessionName).toBeUndefined();
    expect(firstStream.mock.calls[0]?.[1].messages[0]).toMatchObject({
      content: `${oldPrompt}\nReturn only the title, with no quotes or punctuation wrapper.`,
    });
    await config.update((current) => ({ ...current, sessionNaming: { prompt: newPrompt, maxLength: 4 } }));
    await service.prompt(sessionRef("new-naming"), "甲乙丙丁戊己庚辛壬癸子丑");
    await vi.waitFor(() => { expect(second.session.sessionName).toBe("甲乙丙丁"); });
    expect(secondStream.mock.calls[0]?.[1].messages[0]).toMatchObject({
      content: `${newPrompt}\nReturn only the title, with no quotes or punctuation wrapper.`,
    });
    const failure = titleAssistantMessage(lightweight.id, { stopReason: "error", errorMessage: "try the active model" });
    pending.push({ type: "error", reason: "error", error: failure });
    pending.end(failure);
    ended = true;
    await vi.waitFor(() => { expect(first.session.sessionName).toBe("甲乙丙丁戊己庚辛"); });
    expect(firstStream).toHaveBeenCalledTimes(2);
    for (const [, context] of firstStream.mock.calls) {
      expect(context.messages[0]).toMatchObject({
        content: `${oldPrompt}\nReturn only the title, with no quotes or punctuation wrapper.`,
      });
    }
    expect(firstStream.mock.calls.map(([model]) => model.id)).toEqual([lightweight.id, active.id]);
    await service.prompt(sessionRef("already-named"), "Do not rename this session");
    expect(alreadyNamed.session.sessionName).toBe("Stored title");
    expect(first.session.sessionName).toBe("甲乙丙丁戊己庚辛");
    expect(second.session.sessionName).toBe("甲乙丙丁");
  } finally {
    try {
      finishPending?.();
      await flushPendingMicrotasks();
      await service?.dispose();
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  }
});
```

The outer `try/finally` owns every initialization step after temporary-directory creation, including failed writes and coordinator/service construction. The nested cleanup restores environment and removes temporary files even if disposal throws. Assert already-named behavior without reconstructing the service and keep streams entirely offline.

- [ ] **Step 2** Run the new regression and record the actual result. The preserved supplier/capture lifecycle is already implemented, so this test can be green on first execution. Do not change the service to create artificial work. Keep all existing relay, eligibility, archive/closed-session, and tree-navigation naming cases passing.

```bash
npm test -- --run src/server/sessions/piSessionService.promptQueue.test.ts src/server/sessions/sessionNameGenerator.test.ts
npm run typecheck
npx eslint src/server/sessions/piSessionService.promptQueue.test.ts
git diff --check
```

The observable proof is two different title contexts and caps on the same live instance while the older stream remains pending, followed by old-config utility fallback candidates and an old-cap fallback result. Injecting a fake naming supplier cannot prove file reload and does not satisfy this task.

- [ ] **Step 3** Commit the live-runtime regression coverage.

```bash
git add src/server/sessions/piSessionService.promptQueue.test.ts
git commit -m "test(sessions): prove live naming reload and in-flight capture"
```

## Task 9: Synchronize configuration docs, add the minor Changeset, and verify the integrated candidate

**Implementer tier:** Standard

**Files:**
- Modify: `docs/config.md:1-18`
- Modify: `docs/config.md:51-73`
- Modify: `docs/config.md:169-191`
- Modify: `docs/config.md:376-398`
- Modify: `docs/config.html:118-137`
- Modify: `docs/config.html:222-249`
- Modify: `docs/config.html:372-383`
- Modify: `docs/config.html:520-528`
- Modify: `docs/config.html:926-954`
- Create: `.changeset/session-naming-settings.md`

**Interfaces:**
- Consumes: Tasks 1–8's completed selected-machine naming feature and regression evidence. `PiWebUiSessionNamingConfig = { prompt?: string; maxLength?: number }`, complete replacement `{ sessionNaming: PiWebUiSessionNamingConfig }`, and `configApi.saveConfig(config: PiWebUiConfigValues, machineId?: string): Promise<PiWebUiConfigResponse>` are the documented persistence contracts.
- Consumes: shared prompt string `Generate a concise title for a coding-agent chat session. Write the title in the language of the request.`, default maximum `60`, configured maximum range `1` through `120`, and trimmed prompt limit `2000` UTF-16 code units.
- Consumes: remote compatibility strings `settings.selectedMachine` and `settings.sessionNaming`, configuration path `$PI_WEBUI_CONFIG` or `~/.config/pi-webui/config.json`, and existing HTML anchors `#session-naming`, `#precedence`, and `#keys`.
- Produces: synchronized user claims in `docs/config.md` and `docs/config.html`, one `"@hyperdreamer/pi-webui": minor` Changeset, focused/type/lint/Knip/aggregate verification evidence, and a PM handoff that reserves final serial verification for the integrated reviewed HEAD.

- [ ] **Step 1** Read the documentation and Changesets skills. Update the selected-machine inventory in both pages' file/scope introduction and configuration matrix introduction to include automatic session naming and `sessionNaming`. Keep gateway-only settings and the general manual-file-edit rule unchanged.

Replace the naming-only precedence bullet in both pages with the following content using the page's native Markdown or HTML markup. In `docs/config.md`, edit the row identified by the current `sessionNaming` key and the `### Session naming` heading. In `docs/config.html`, edit only the existing elements under `#precedence`, `#keys`, and `#session-naming`, preserving their enclosing elements and anchors. The resulting Markdown and HTML must contain the same claims in the same order.

```text
sessionNaming changes saved in Settings → Session daemon apply to automatic title attempts started after saving without restarting the session daemon. An attempt already in flight retains its captured settings, and existing names stay unchanged. See Session naming for defaults and remote support.
```

Use the existing `#session-naming` link. Replace the automatic naming matrix row's activation cell with `Settings → Session daemon saves apply to automatic title attempts started after saving, with no daemon restart. Remote editing requires settings.selectedMachine and settings.sessionNaming.`. Keep its environment cell `—`, scope `Global`, and project-local cell `Not supported locally`.

- [ ] **Step 2** Replace only the Markdown `### Session naming` section before `### Model tiers` with the following complete text. Preserve unrelated utility/model sections and their installation guidance.

````md
### Session naming

Use the **Automatic session naming** card in **Settings → Session daemon** to configure the selected machine's automatic titles. PI WEBUI names an eligible unnamed session from its first prompt using the `lightweight` utility model described in [Utility models](#utility-models). Existing names stay unchanged.

`sessionNaming` is machine-global and stored in `$PI_WEBUI_CONFIG` or `~/.config/pi-webui/config.json` on the selected machine. Settings reads and writes that machine through the selected-machine config API and shared write coordinator. Remote editing requires both `settings.selectedMachine` and `settings.sessionNaming`. An older or unverified remote shows selected-machine settings as unavailable for naming. Existing supported profile and session-tool controls keep their own availability rules. There is no naming environment override or project-local naming setting.

- **Title instruction** is an optional multiline field. A saved `sessionNaming.prompt` is trimmed, must be nonempty when present in an API payload, and may contain at most 2,000 UTF-16 code units after trimming. Leave the field empty to use the built-in instruction shown below.
- **Maximum title length** is optional. A saved `sessionNaming.maxLength` must be a numeric integer from 1 through 120 Unicode code points. Leave the field empty to use the default of 60. The cap applies to generated titles and the plain-text fallback, preserves surrogate pairs, and prefers a whitespace boundary when one exists.
- Empty fields display defaults as placeholders. An untouched save on an unset card sends `{ "sessionNaming": {} }`. Merely displaying the built-in instruction and `60` does not persist them as explicit overrides.
- Each naming save replaces the complete `sessionNaming` object. Clearing only Title instruction retains the length entered in the other field. Clearing only Maximum title length retains the instruction. Clearing both restores built-in behavior. Direct API callers must send every override they want retained because there is no nested merge.
- The instruction is a request to the title model. A requested language, separator, prefix, punctuation style, or output format is not guaranteed. PI WEBUI appends `Return only the title, with no quotes or punctuation wrapper.` and retains the existing normalization and title validation.
- Automatic title attempts started after saving use the saved settings without restarting the session daemon. An attempt already in flight retains the settings captured when it began, including across model fallback candidates. Sessions that already have a name are never renamed. Use the existing `n <name>` command to rename one manually.
- Automatic naming still requires an unnamed session with no messages, an idle and noncompacting runtime, and a resolved model. Existing active-session, archive, and tree-navigation protections remain in effect.
- Relay handoff names (`Relay <name> leg N`) remain deterministic and ignore the configured cap. They preserve the complete `leg N` suffix within a fixed 60-code-point budget. When prefix and suffix leave no room for a relay name, normal naming applies.
- If title models are unavailable or reject their answers, the plain-text fallback keeps the same captured cap. For unspaced text it stops at the first CJK clause mark (`。，、；：！？…`). Without such a mark it keeps the leading token and shortens it to the cap.
- A malformed persisted `sessionNaming` subtree is omitted from parsed config and appears unset in Settings. It may be logged once by the daemon. An unrelated settings save preserves the raw malformed value. An explicit naming save, including `{ "sessionNaming": {} }`, replaces it. Invalid explicit API values are rejected. The generic response supplies no malformed-data warning to the card.

The built-in title instruction is the following text.

```text
Generate a concise title for a coding-agent chat session. Write the title in the language of the request.
```

For example, the following complete override requests concise Chinese titles with a 12-code-point cap.

```json
{
  "sessionNaming": {
    "prompt": "用简体中文命名，格式为「动作｜对象」，不超过 12 个汉字，不要标点。",
    "maxLength": 12
  }
}
```

Ordinary naming saves need no restart. Installing or updating code loaded by the session daemon, including the shared naming constants in this feature, still requires one manual daemon restart. In the split development setup, run `systemctl --user restart pi-webui-sessiond.service` after installing the code. Web/API/UI changes use the existing `pi-webui-ui-dev.service` autoreload or restart path. The separate general rule for manual global-file edits and the listener's file-edit/restart guidance still apply.
````

- [ ] **Step 3** Synchronize `docs/config.html` by keeping `<section id="session-naming">` and its `<h2>` and replacing that section's body with the same paragraphs, list items, built-in instruction, JSON example, and installation paragraph from Step 2. Use `<strong>` for field names and navigation labels, `<code>` for paths, keys, capabilities, payloads, and commands, `<a href="#utility-models">` for the utility link, and `<pre><code>` for both examples. Escape `<name>` as `&lt;name&gt;` in relay and manual rename examples. Keep one list item for each Markdown list item in the same order.

Use the page's current formatting, including these exact excerpt structures for the two code blocks and activation paragraph.

```html
<p>The built-in title instruction is the following text.</p>
<pre><code>Generate a concise title for a coding-agent chat session. Write the title in the language of the request.</code></pre>
<p>For example, the following complete override requests concise Chinese titles with a 12-code-point cap.</p>
<pre><code>{
  "sessionNaming": {
    "prompt": "用简体中文命名，格式为「动作｜对象」，不超过 12 个汉字，不要标点。",
    "maxLength": 12
  }
}</code></pre>
<p>
  Ordinary naming saves need no restart. Installing or updating code loaded by the session daemon,
  including the shared naming constants in this feature, still requires one manual daemon restart.
  In the split development setup, run <code>systemctl --user restart pi-webui-sessiond.service</code>
  after installing the code. Web/API/UI changes use the existing
  <code>pi-webui-ui-dev.service</code> autoreload or restart path. The separate general rule for
  manual global-file edits and the listener's file-edit/restart guidance still apply.
</p>
```

This is a synchronized edit of the existing canonical HTML page, with no new generator, template system, documentation file, navigation entry, or anchor rename.

- [ ] **Step 4** Create the exact Changeset fragment below before running the Changesets status check. Do not edit package versions or generated changelog content.

````md
---
"@hyperdreamer/pi-webui": minor
---

Add automatic session naming controls to Settings for the selected local or supported remote machine. Configure the title instruction and length limit for new automatic title attempts without restarting the session daemon. Existing names stay unchanged.
````

```bash
npm run changeset -- status
```

Expect exit 0 with a pending minor release for `@hyperdreamer/pi-webui`. Record the output before committing the new fragment.

- [ ] **Step 5** Verify paired documentation claims, retained anchors, lack of stale naming-only file-management guidance, and scope. This inline command creates no repository helper file.

```bash
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const md = readFileSync('docs/config.md', 'utf8');
const html = readFileSync('docs/config.html', 'utf8');
const prompt = 'Generate a concise title for a coding-agent chat session. Write the title in the language of the request.';
for (const text of [md, html]) {
  for (const token of ['sessionNaming', 'settings.selectedMachine', 'settings.sessionNaming', 'UTF-16', '2,000', '120', '60', prompt, 'session-naming', 'systemctl --user restart pi-webui-sessiond.service']) {
    assert.ok(text.includes(token), `Missing configuration documentation token ${token}`);
  }
  assert.doesNotMatch(text, /no Settings card|no config API|coordinator is not involved/u);
}
for (const id of ['session-naming', 'precedence', 'keys']) {
  assert.equal((html.match(new RegExp(`id="${id}"`, 'gu')) ?? []).length, 1);
}
assert.match(md, /Automatic title attempts started after saving/u);
assert.match(html, /Automatic title attempts started after saving/u);
assert.ok(md.includes('An attempt already in flight retains'));
assert.ok(html.includes('An attempt already in flight retains'));
console.log('Paired naming documentation claims and anchors verified');
JS
git diff --check
git diff --name-only ff5efa64fe6b02022842b42b3785c94ecf80e085
git diff ff5efa64fe6b02022842b42b3785c94ecf80e085 -- README.md CHANGELOG.md package.json package-lock.json src/server/sessiond.ts src/shared/federatedRoutes.ts src/server/machines/machineProxyRoutes.ts src/configMutationCoordinator.ts src/server/sessions/piSessionService.ts src/client/src/api/clients.ts src/client/src/components/settings/settingsMachineTarget.ts src/client/src/components/settings/settingsSessiondConfig.ts
```

The final diff command must be empty for the preserved production ownership files and excluded surfaces. Review the full changed-file list and the paired prose manually for consistent claims, retained fallback/relay caveats, optional-field behavior, selected-machine targeting, no invented environment setting, and separate manual-edit/install guidance. This command checks anchors and wording and does not replace that review.

- [ ] **Step 6** Run all thirteen required focused files with every required regression present and executing. A skipped file or collection failure is a failure of this task.

```bash
npm test -- --run \
  src/client/src/components/settings/settingsSessionNaming.test.ts \
  src/config.test.ts \
  src/server/sessions/sessionNameGenerator.test.ts \
  src/shared/capabilities.test.ts \
  src/server/configRoutes.test.ts \
  src/client/src/api/parsers.test.ts \
  src/client/src/api/clients.test.ts \
  src/server/machines/machineProxyRoutes.test.ts \
  src/server/app.machines.test.ts \
  src/client/src/components/SettingsDialog.sessiond.test.ts \
  src/client/src/components/settings/SettingsSessiondPanel.test.ts \
  src/client/src/components/settings/settingsSessiondConfig.test.ts \
  src/server/sessions/piSessionService.promptQueue.test.ts
```

- [ ] **Step 7** Run typecheck, exact changed-file lint, explicit Knip, and whitespace validation after the focused files.

```bash
npm run typecheck
npx eslint \
  src/shared/sessionNaming.ts \
  src/shared/apiTypes.ts \
  src/shared/capabilities.ts \
  src/shared/capabilities.test.ts \
  src/config.ts \
  src/config.test.ts \
  src/server/configRoutes.ts \
  src/server/configRoutes.test.ts \
  src/server/sessions/sessionNameGenerator.ts \
  src/server/sessions/sessionNameGenerator.test.ts \
  src/server/sessions/piSessionService.promptQueue.test.ts \
  src/server/machines/machineProxyRoutes.test.ts \
  src/server/app.machines.test.ts \
  src/client/src/api/parsers.ts \
  src/client/src/api/parsers.test.ts \
  src/client/src/api/clients.test.ts \
  src/client/src/components/settings/settingsSessionNaming.ts \
  src/client/src/components/settings/settingsSessionNaming.test.ts \
  src/client/src/components/settings/SettingsSessiondPanel.ts \
  src/client/src/components/settings/SettingsSessiondPanel.test.ts \
  src/client/src/components/settings/settingsSessiondConfig.test.ts \
  src/client/src/components/SettingsDialog.ts \
  src/client/src/components/SettingsDialog.sessiond.test.ts
npm run knip
git diff --check
```

Include any additional actually changed TypeScript test-support path in the lint command and the recorded ownership review. Do not suppress unused exports to make Knip pass. Expected result is exit 0 for each command.

- [ ] **Step 8** Run routine integrated verification alone, after the Changeset status check, focused tests, types, lint, and Knip all pass.

```bash
npm run verify:fast
```

This executes typecheck, lint, Knip, and the four-worker complete suite. For any timing-sensitive failure, stop concurrent heavy work, run its exact reported test file alone with `npm run test:serial -- --run` followed by that actual path, investigate the result, then rerun `npm run verify:fast`. Record the concrete failing path and result. Do not replace the required aggregate result with a selected-file pass or increase timeouts as the only response.

- [ ] **Step 9** Commit the documentation and Changeset after verification.

```bash
git add docs/config.md docs/config.html .changeset/session-naming-settings.md
git commit -m "docs(settings): document selected-machine naming controls"
git status --short
git log --oneline ff5efa64fe6b02022842b42b3785c94ecf80e085..HEAD
```

Keep the plan and all approved specification/design bytes unchanged. Leave pre-existing PM artifacts in their existing ownership. Do not stage the plan, unrelated files, generated build outputs, versions, or changelog. Do not push or publish.

- [ ] **Step 10** Return the exact command results, test counts, coverage mapping, current HEAD, remaining findings, and installation restart distinction to PM through the controller's existing report channel. PM performs integration and final independent review. On the final integrated reviewed candidate, PM runs the following serial validation alone and records its HEAD and exit result before delivery.

```bash
git rev-parse HEAD
npm run verify
git diff --check
git status --short
```

`npm run verify` executes typecheck, lint, Knip, and the serial full suite. It is the final audit/delivery gate and must pass on the integrated candidate. It is not replaced by `verify:fast`, the focused suite, or an earlier branch result. Record any failure, investigate it with the exact failing file command, repair within approved ownership, obtain the required review, and rerun final verification on the new candidate.

The implementation handoff must explicitly state that saving naming settings requires no restart, while installing the generator/shared-constant code requires one manual `systemctl --user restart pi-webui-sessiond.service` to load it. The implementation and planner do not execute that restart. There is no push, release, npm publication, or service operation in this plan.
