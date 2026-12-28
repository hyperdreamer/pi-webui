# Automatic session naming in Settings

## Background

Issue #22 asks for a supported Settings path for the machine-global `sessionNaming` configuration introduced by PR #21. The configuration already controls the automatic title instruction and maximum title length. The missing piece is a Settings card that reads and writes the configuration through the selected machine, including a remote machine whose session daemon owns the file.

The existing Session daemon Settings panel already identifies the selected machine, displays the session daemon configuration path, and handles selected-machine capability errors. The design places the new card there so ownership and restart guidance remain visible in one place.

## Decision

Add an **Automatic session naming** card inside the existing **Session daemon** Settings panel. The card is rendered for the selected machine and uses the same selected-machine config loading and save path as the rest of that panel.

The approved mockup is stored at [`assets/session-naming-settings-options.png`](assets/session-naming-settings-options.png). Option A was selected because the setting belongs to the session daemon’s machine-global configuration and the existing panel already communicates the target machine.

The card contains

- an optional multiline **Title instruction** field
- an optional integer **Maximum title length** field
- a short explanation that the configuration is machine-global, affects new automatic titles, and leaves existing names unchanged
- an explanation that the instruction is a request to the title model and does not guarantee a particular output format
- a save action and the existing panel notice/error surface

An absent prompt field uses the built-in title instruction. An absent maximum length uses the existing default of 60 Unicode code points. Clearing both fields sends an empty `sessionNaming` object, which restores the built-in behavior while preserving the existing config update contract.

## Goals

1. Let users load, edit, validate, and save `sessionNaming.prompt` and `sessionNaming.maxLength` from Settings.
2. Send every read and write to the selected machine, including a remote machine.
3. Keep the existing machine-global behavior and defaults unchanged when the setting is absent.
4. Make the model-request nature of the title instruction explicit.
5. Keep the change additive and compatible with older remote machines through the existing selected-machine capability and error handling.
6. Update the canonical configuration documentation and add a minor Changeset fragment for the user-visible feature.

## Non-goals

- Adding a new Settings navigation section.
- Adding environment-variable overrides for session naming.
- Renaming existing sessions after a setting changes.
- Guaranteeing the language, format, punctuation, or semantic quality of a generated title.
- Changing the session title generator’s fallback or normalization behavior from PR #21.
- Requiring a session-daemon restart for saved naming settings. Naming reads the current config for each automatic title request. Agent-profile and listener changes retain their separate restart or activation guidance.

## Architecture and data flow

### Browser Settings panel

`SettingsDialog` continues to own target selection, request sequencing, support checks, and parent-level save state. `SettingsSessiondPanel` receives the selected-machine `PiWebUiConfigResponse` and renders the new card beside the existing session-daemon controls.

The panel description distinguishes setting classes. It keeps the current restart guidance for profile and listener changes and states that automatic naming changes apply to new titles without restarting the daemon. The naming card uses its own success notice and never claims that existing names were rewritten.

A small pure helper module, `settingsSessionNaming.ts`, owns the panel draft shape, conversion rules, and selected-target naming support. It provides

- a draft initializer from `PiWebUiConfigValues.sessionNaming`
- conversion from the draft to a `sessionNaming` config patch
- client-side validation messages matching the server limits
- default-display behavior for an absent prompt or maximum length
- a naming support result that is supported for the local target, supported for a remote target only when both `settings.selectedMachine` and `settings.sessionNaming` are present, and unavailable while remote capability discovery is unknown or incomplete

The panel keeps the draft locally while the user edits. A successful response replaces the config response and resets a clean draft. A stale response cannot replace a newer target because the existing `SettingsDialog` target and request-sequence guards remain the authority.

When the persisted subtree is absent or was omitted after lenient parsing of malformed file data, the card treats it as unset. It shows the built-in prompt and `60` as placeholders, and an untouched save sends `{ sessionNaming: {} }`. The generic config response does not expose `sessionNamingError`, so the card does not invent a warning from an omitted subtree.

The card calls the existing `onSave` callback with a patch containing a complete `sessionNaming` replacement object. `SettingsDialog.saveSessiondConfig` continues to validate selected-machine support, call `configApi.saveConfig(config, target.id)`, publish the returned response, and translate remote errors with the existing target-aware messages. The naming-specific support check runs immediately before `configApi.saveConfig` whenever the patch owns `sessionNaming`. This protects the route even when a caller invokes the shared save callback directly. The check blocks only the naming patch. Existing agent-profile and session-daemon tool settings retain their current save paths and capability checks when the naming capability is absent. Listener configuration remains read-only in this panel and retains its existing file-edit and restart guidance.

The selected-machine config route merges only at the top level. `sessionNaming` is therefore a whole-subtree replacement. The helper must send a complete replacement object when saving. Clearing only the prompt sends the still-configured `maxLength` sibling, clearing only the length sends the still-configured `prompt` sibling, and clearing both sends `{ sessionNaming: {} }`. The design does not promise nested server-side merge semantics.

### Server config boundary

The feature uses the existing config API and selected-machine route. No new HTTP endpoint is introduced.

- Add `sessionNaming` to `SELECTED_MACHINE_CONFIG_KEYS` in `configRoutes.ts`.
- Extend `parseConfigRequest` to call the existing `parseSessionNamingConfig` parser.
- Include `sessionNaming` in `pickSelectedMachineConfig` so local selected-machine responses and writes carry the field.
- Let `selectedMachineConfigResponse` project the field through the existing response path.
- Extend the browser response parser to accept the optional `sessionNaming` object.
- Add `PI_WEBUI_CAPABILITIES.sessionNamingSettings` with value `settings.sessionNaming`, include it in the web runtime capability inventory, and require it for remote naming controls. The local machine remains supported without a remote capability check.

The local selected-machine route already commits through the config mutation coordinator. The remote proxy already maps `/api/machines/:machineId/config` to the remote machine’s `/api/machines/local/config` route. After the selected-machine allowlist and parser accept `sessionNaming`, the remote request is persisted by the remote gateway that owns the session daemon configuration file. The gateway never silently writes its own config for a remote target.

The existing `settings.selectedMachine` capability gates the route. Remote naming controls additionally require `settings.sessionNaming`. A remote that supports the route but predates the naming field shows the established selected-machine unavailable message and does not issue a naming-specific read or write.

### Validation contract

The server parser and title generator consume a browser-safe shared module at `src/shared/sessionNaming.ts`. That module owns the built-in instruction, default length of 60, maximum length limit of 120, and prompt limit of 2,000 characters. The client settings helper imports the same values. `src/config.ts` remains the server-side adapter that applies the shared values to persisted-config error messages.

- `prompt` is optional, trimmed before saving, and limited to 2,000 characters.
- A non-empty prompt is required when the field is present.
- `maxLength` is optional and must be an integer from 1 through 120.
- An empty prompt field omits `prompt` from the patch.
- An empty maximum-length field omits `maxLength` from the patch.
- The server rejects malformed values with the existing HTTP validation response. The card keeps the draft and shows the error in the panel.
- The card uses empty fields as display-only defaults. It shows the built-in instruction and `60` as placeholders, while an untouched save sends an empty `sessionNaming` object. Explicit values are sent only after the user edits those fields.
- When a malformed persisted `sessionNaming` subtree is omitted by lenient config loading, the selected-machine GET remains valid and the card treats the subtree as unset. An unrelated selected-machine update preserves the raw malformed subtree through the config writer. An explicit `{ sessionNaming: {} }` update replaces the raw malformed subtree with an empty valid object.

The user-facing copy states that an omitted prompt uses the built-in instruction and an omitted maximum length uses the default of 60. The card does not promise that the model will obey the instruction exactly.

## Error handling and state ownership

- Loading uses the existing selected-machine request sequence and target identity checks.
- Remote naming loads and saves require both selected-machine route support and the `settings.sessionNaming` capability. Unsupported remotes show the established unavailable message before a naming-specific request is issued. Unknown or incomplete remote capability state also fails closed for naming.
- Remote timeout, unavailable, and unsupported-route errors use `friendlySelectedMachineSettingsErrorMessage`.
- Local draft validation prevents a request when the input is visibly invalid and shows a field or card-level message.
- Server validation remains active for direct API callers and older clients.
- Save failures leave the draft intact so the user can correct it or retry.
- A target change clears the session-daemon response and the naming draft through the existing target-reset path.
- The naming success notice says that automatic title attempts started after saving use the setting without restarting the daemon and that existing names stay unchanged. An attempt already in flight retains the settings captured when it began.
- The panel does not add a naming-specific environment override badge because no environment override exists for this configuration.

## Documentation and release note

Update `docs/config.md` and its paired `docs/config.html` section to explain the Settings card, selected-machine targeting, defaults, validation limits, new-title-only behavior, and the model-request caveat. State that naming changes apply to the next automatic title without a session-daemon restart. Remove the stale claim that the setting is file-managed only or that both services must be stopped for ordinary setting changes. Keep code-install and service-update restart guidance separate. Update the configuration matrix, precedence list, and selected-machine settings inventory together. Keep `README.md` unchanged.

Add a minor Changeset fragment for the new Settings capability. `CHANGELOG.md` remains generated during release preparation.

## Test strategy

Use the smallest layer that proves each contract.

### Pure settings helper tests

Add tests for draft initialization, display-only defaults, untouched-save empty-object conversion, optional-field omission after clearing, prompt trimming, prompt length validation, maximum-length integer validation, and conversion to the server patch.

### Config and API contract tests

Extend config parser tests to cover the shared limits and round-trip persistence. Extend `configRoutes` tests to verify that local selected-machine GET and PUT accept and return `sessionNaming`, reject malformed values, preserve unrelated configuration keys, clear a configured subtree with `{ sessionNaming: {} }`, and treat `sessionNaming` as a whole-subtree replacement. Test helper-generated prompt-only and length-only replacements against the route so clearing either field preserves the sibling. Use `createFilePiWebUiConfigService` with a temporary config file to prove that malformed GET succeeds, an unrelated selected-machine PUT preserves the raw malformed subtree, and `{ sessionNaming: {} }` replaces it with an empty valid object. Extend browser parser tests for absent, empty, prompt-only, maximum-length-only, complete, wrong-type, blank, overlong, non-integer, zero, over-limit, unknown-key, array, and other non-object response values.

### Capability and remote route tests

Add capability inventory and effective-capability tests for `settings.sessionNaming`. Add remote SettingsDialog tests proving that a remote with the new capability loads and saves by its machine id, while a remote with only `settings.selectedMachine` shows the unavailable message and issues no naming-specific request. Invoke `saveSessiondConfig` directly with a `sessionNaming` patch in that unsupported case to prove the callback boundary blocks the request. Repeat that direct-save assertion for an unknown runtime, an `ok: false` runtime, and an `ok` runtime with no capabilities array. Test a remote with both capabilities and assert that the request uses its machine id. Test that an unrelated supported session-daemon patch remains saveable when the remote lacks `settings.sessionNaming`. Add remote proxy tests proving GET and PUT target `/api/machines/local/config`, preserve the exact naming replacement including `{ sessionNaming: {} }`, project the naming subtree through `config` and `effectiveConfig`, and reject malformed remote responses. The new capability is web-only, appears in `WEB_RUNTIME_CAPABILITIES`, is absent from `SESSIOND_RUNTIME_CAPABILITIES`, and has an effective requirement of `web` only.

### Settings panel tests

Extend `SettingsSessiondPanel` tests to verify that the card loads configured values, displays the built-in prompt and `60` as placeholders when the subtree is absent or omitted after malformed persisted config, sends an untouched empty-object clear patch, sends a complete replacement preserving the sibling when one field is cleared, sends edited values, explains the machine-global/new-title-only/immediate-application behavior, asserts the success notice wording including the in-flight qualification, reports invalid input, and retains the draft on save failure.

Extend `SettingsDialog.sessiond.test.ts` to verify that both load and save use the selected machine id, including a remote target, that capability gating prevents unsupported remote naming calls at both the card and `saveSessiondConfig` callback boundaries, and that a returned remote response updates selected-machine session-daemon state.

Add a session service regression test proving that a live service uses a changed `sessionNaming` value on a later naming request without reconstruction.

### Verification commands

Run focused Vitest files first, then typecheck and lint for changed files. Run `npm run verify:fast` for cross-cutting completion. Reserve `npm run verify` for the final PM audit and delivery validation.
