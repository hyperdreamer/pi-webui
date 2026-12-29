# Automatic session naming Settings specification

## 1. Authority and scope

This specification implements the approved [Automatic session naming in Settings design](2026-12-28-session-naming-settings-design.md) for PM run `pm-run-20261228-030344-5863f617`. Implementation and independent review follow this document together with the approved design.

| Provenance | Pinned value |
| --- | --- |
| Integration baseline and approved design commit | `a5e9fc753683574c7c567132fd680a25dcdbaef8` |
| Approved design blob | `a6f24d1fce62721ecd72f855c7e72fa5a424297f` |
| Approved design SHA-256 | `66936098b764eff7041a9a2243630ce7abd38467e3b035b06af2fa78883565b9` |
| Approved design path | `docs/superpowers/specs/2026-12-28-session-naming-settings-design.md` |
| Technical specification path | `docs/superpowers/specs/2026-12-28-session-naming-settings-spec.md` |

Add the **Automatic session naming** card to **Settings → Session daemon**. It edits the selected machine's existing machine-global `sessionNaming` configuration through the selected-machine config API. Preserve automatic naming behavior introduced by PR #21, including defaults, title normalization, model fallback, deterministic relay titles, and naming eligibility.

There is no new Settings section, HTTP endpoint, runtime dependency, environment variable, project-local setting, or bulk rename operation. Listener configuration stays read-only. `README.md` and `CHANGELOG.md` remain unchanged. The drafting task changes only this specification. The implementation inventory below describes subsequent implementation work.

## 2. Current implementation boundaries

The pinned integration source establishes these contracts.

| Boundary | Current source and behavior to preserve |
| --- | --- |
| Persisted configuration | `src/config.ts` already parses, persists, and leniently loads `sessionNaming`. Invalid persisted naming data is omitted from parsed config and reported internally through `LoadedPiWebUiConfig.sessionNamingError`. |
| Shared wire types | `src/shared/apiTypes.ts` already defines `PiWebUiSessionNamingConfig` and `PiWebUiConfigValues.sessionNaming`. Generic config responses expose no naming error field. |
| Config HTTP service | `src/server/configRoutes.ts` owns selected-machine parsing and response projection. Its selected-machine merge replaces top-level keys. Its file service delegates mutations to the shared config mutation coordinator. |
| Federation | `src/server/machines/machineProxyRoutes.ts` validates a portable selected-machine patch and forwards one PUT to the remote `/api/machines/local/config`. |
| Browser HTTP client | `src/client/src/api/clients.ts` already selects the config route by machine id and uses the browser response parser. |
| Parent Settings state | `src/client/src/components/SettingsDialog.ts` owns the selected target, load sequences, shared saving state, selected-machine config response, and target-aware errors. |
| Panel draft | `src/client/src/components/settings/SettingsSessiondPanel.ts` owns editable panel drafts and composes notices through `sessiondPanelNotices`. |
| Title generation | `src/server/sessions/sessionNameGenerator.ts` currently owns the built-in prompt and default cap. Move those constant definitions to the shared module without changing the algorithm. |
| Live config consumption | `src/server/sessions/piSessionService.ts` already loads naming config per eligible naming request and captures it before `runWithUtilityModelFallback`. Preserve this lifecycle. |

## 3. User-facing behavior

### 3.1 Placement and controls

Render the naming card in `SettingsSessiondPanel` after the config path card and before the Listener card, following option A in the [approved mockup](assets/session-naming-settings-options.png). Keep the existing Session daemon navigation entry, selected-machine label, Reload action, profile/tool controls, and notice surface.

Use a separate form with accessible name and heading **Automatic session naming**. Provide the following controls.

| Control | Required behavior |
| --- | --- |
| **Title instruction** | Optional multiline textarea with id `session-naming-prompt` and an associated label. Its value contains only the configured or edited prompt. Its placeholder is the exact built-in prompt from the shared module. |
| **Maximum title length** | Optional `type="text"` input with `inputmode="numeric"`, id `session-naming-max-length`, an associated label, and a string draft. Its placeholder is `60`. Explain the range of 1 through 120 Unicode code points. The text input preserves invalid input for explicit helper validation. |
| **Save naming settings** | Submits only the complete `sessionNaming` replacement through the existing `onSave` callback. Disable during config loading, another save, unavailable config, or unverified naming support. |

Use the panel's existing theme variables, field styling, loading behavior, and responsive layout. Include textarea font and input handling explicitly. The existing `inputValue` function accepts only `HTMLInputElement`, so it must be extended or complemented to read `HTMLTextAreaElement` values correctly.

Empty fields remain genuinely empty in the DOM. Placeholders never become draft values or persisted values. Saving an untouched unset card remains available and restores an explicit empty naming subtree.

Display these facts in the card.

- The configuration is machine-global on the selected machine and applies to new automatic titles.
- Leaving Title instruction empty uses the built-in instruction. Leaving Maximum title length empty uses the default of 60 Unicode code points.
- The instruction is a request to the title model. A requested language, separator, prefix, punctuation style, or output format is not guaranteed.
- Automatic title attempts started after saving use the saved settings without restarting the session daemon.
- Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.

Do not add an environment override badge for naming. There is no naming environment override.

### 3.2 Other Session daemon settings

Update `sessiondDescription(targetLabel)` to identify the selected machine and distinguish activation timing. A suitable required meaning is expressed by the following copy.

> Configure the Pi-compatible agent profile, session tools, and automatic session naming for the selected machine. Profile, session tool, and listener changes keep their existing restart requirements. Automatic naming changes apply to new title attempts without restarting the session daemon.

The actual description must interpolate `targetLabel`. Preserve the existing profile activation notices, listener rows, listener environment badges, listener coherence warnings, and file-edit and process-specific restart guidance. The Listener card gains no inputs or save action. Its `sessiond` subtree stays outside selected-machine writable keys.

### 3.3 Success notice

For a successful current-target save whose patch owns `sessionNaming`, show this exact message through the existing success notice surface.

```text
Automatic session naming saved. Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.
```

Other successful settings saves retain `Config saved.` and their existing activation notices. A naming save never claims that existing sessions were renamed or that a model will obey the prompt exactly.

## 4. Shared defaults and configuration types

### 4.1 Browser-safe constants module

Create `src/shared/sessionNaming.ts` with these exact exports and values.

```ts
export const DEFAULT_SESSION_NAME_PROMPT =
  "Generate a concise title for a coding-agent chat session. Write the title in the language of the request.";

export const DEFAULT_SESSION_NAME_MAX_LENGTH = 60;
export const SESSION_NAMING_MAX_LENGTH_LIMIT = 120;
export const SESSION_NAMING_PROMPT_MAX_LENGTH = 2_000;
```

This module has no Node, filesystem, environment, SDK, server, or browser-global dependency and performs no work beyond defining constants. These are the sole production definitions of these defaults and limits.

Required consumers are as follows.

- `src/config.ts` imports the validation limits and remains the server adapter for source-qualified config errors.
- `src/server/sessions/sessionNameGenerator.ts` imports the built-in instruction and default title length. Remove its duplicate constant declarations. Search all production and test imports of both constants and migrate them to `src/shared/sessionNaming.ts`. Preserve a re-export from the generator only if that search finds a verified current consumer that requires the old import path. No consumer identity is a reason to maintain duplicate constant values.
- `src/client/src/components/settings/settingsSessionNaming.ts` imports the shared prompt, default length, and validation limits.
- `src/client/src/api/parsers.ts` imports the shared validation limits for browser response validation.

Keep `SESSION_NAME_OUTPUT_CONTRACT` private to the generator with its current value.

```text
Return only the title, with no quotes or punctuation wrapper.
```

The generator still appends that line to either the configured prompt or the built-in prompt. Moving constants must preserve generator behavior, including existing handling of direct function arguments. The API parser remains responsible for the 120-code-point configuration ceiling. This feature does not add a new clamp to `resolveMaxLength` or change relay handling.

### 4.2 Existing shared config contracts

Keep the following existing shapes in `src/shared/apiTypes.ts`.

```ts
export interface PiWebUiSessionNamingConfig {
  prompt?: string;
  maxLength?: number;
}
```

`PiWebUiConfigValues` continues to contain the optional field below alongside its current fields.

```ts
sessionNaming?: PiWebUiSessionNamingConfig;
```

The generic response contract remains the existing one.

```ts
export interface PiWebUiConfigResponse {
  path: string;
  exists: boolean;
  config: PiWebUiConfigValues;
  effectiveConfig: PiWebUiConfigValues;
  modelTiersError?: string;
  envOverrides: PiWebUiConfigEnvOverrides;
}
```

`config.sessionNaming` and `effectiveConfig.sessionNaming` carry the parsed optional override object. Config projection does not materialize the built-in prompt or default length. Since there is no environment override, both naming projections have the same values when produced by the local file service. No `sessionNamingError`, effective naming defaults field, revision, or naming environment flag is added to this response.

### 4.3 Server parser

Keep this exported signature in `src/config.ts`.

```ts
export function parseSessionNamingConfig(
  value: unknown,
  path: string,
): PiWebUiSessionNamingConfig;
```

The parser returns a fresh object containing only configured fields and applies the following rules in order.

1. Require a non-null, non-array object.
2. Reject every own enumerable key except `prompt` and `maxLength`.
3. When `prompt` is defined, require a string, trim it, require a nonempty result, and require `trimmed.length <= SESSION_NAMING_PROMPT_MAX_LENGTH`.
4. When `maxLength` is defined, require a number satisfying `Number.isInteger(value)`, `value >= 1`, and `value <= SESSION_NAMING_MAX_LENGTH_LIMIT`.
5. Omit undefined fields and accept `{}`.

Prompt length retains the current JavaScript string-length convention, measured in UTF-16 code units after trimming. The title cap is measured in Unicode code points by the generator. Preserve this distinction in validation and tests. No normalization, numeric-string coercion, truncation, or silent clamping repairs invalid API values.

Preserve the existing error templates, substituting the source in the final position.

```text
PI WEBUI config sessionNaming must be an object: <source>
PI WEBUI config sessionNaming contains unknown key <JSON-quoted-key>: <source>
PI WEBUI config sessionNaming.prompt must be a string: <source>
PI WEBUI config sessionNaming.prompt must not be empty: <source>
PI WEBUI config sessionNaming.prompt must be at most 2000 characters: <source>
PI WEBUI config sessionNaming.maxLength must be an integer between 1 and 120: <source>
```

An explicit blank prompt in an HTTP payload is invalid. Clearing the textarea is represented by omitting the prompt key from a replacement object.

### 4.4 Browser response parser

In `src/client/src/api/parsers.ts`, keep `parsePiWebUiConfigResponse(value: unknown): PiWebUiConfigResponse` and add the private parser with this signature.

```ts
function optionalSessionNaming(
  value: unknown,
): PiWebUiConfigValues["sessionNaming"];
```

Call it from `parsePiWebUiConfigValues` through `optionalField("sessionNaming", ...)`, which covers both `config` and `effectiveConfig`.

Return `undefined` for an absent/undefined subtree. For a present subtree, enforce the same object, key, trimming, nonempty prompt, string-length, number-type, integer, and range rules as the server. Accept `{}` without inserting defaults. Preserve the existing forward-compatible treatment of unrelated outer config fields.

Use these browser error messages for the corresponding malformed cases.

```text
Invalid PI WEBUI sessionNaming field
Invalid PI WEBUI sessionNaming field: <unknown-key>
Invalid PI WEBUI sessionNaming prompt field
Invalid PI WEBUI sessionNaming maxLength field
```

The unknown-key message follows the existing `assertOnlyFields` convention with label `PI WEBUI sessionNaming`. A malformed naming subtree fails the entire HTTP response parse. This strict network boundary is independent of the file loader's lenient malformed-subtree handling.

## 5. Pure Settings helper and draft semantics

### 5.1 Exact helper contracts

Create `src/client/src/components/settings/settingsSessionNaming.ts`. Import `PiWebUiConfigValues` and `MachineRuntime` through `../../api`, and import `PiWebUiSessionNamingConfig` directly from `../../../../shared/apiTypes`. The existing client API barrel does not re-export that named naming type. Import target/support types and the unavailable-message helper from `./settingsMachineTarget`. The following declarations define the helper's exported surface.

```ts
export interface SessionNamingConfigDraft {
  prompt: string;
  maxLength: string;
}

export type SessionNamingSettingsSupport = SelectedMachineSettingsSupport;

export const SESSION_NAMING_PLACEHOLDERS: Readonly<SessionNamingConfigDraft>;

export function emptySessionNamingConfigDraft(): SessionNamingConfigDraft;

export function sessionNamingDraftFromConfig(
  config: PiWebUiConfigValues["sessionNaming"],
): SessionNamingConfigDraft;

export function sessionNamingConfigPatchFromDraft(
  draft: SessionNamingConfigDraft,
): { sessionNaming: PiWebUiSessionNamingConfig };

export function sessionNamingDraftMatchesConfig(
  draft: SessionNamingConfigDraft,
  config: PiWebUiConfigValues["sessionNaming"],
): boolean;

export function sessionNamingSettingsSupport(
  target: SettingsMachineTarget,
  runtime: Pick<MachineRuntime, "machineId" | "ok" | "capabilities"> | undefined,
): SessionNamingSettingsSupport;
```

`SESSION_NAMING_PLACEHOLDERS` contains the shared prompt and `String(DEFAULT_SESSION_NAME_MAX_LENGTH)`. It is display data only. `emptySessionNamingConfigDraft()` returns a fresh `{ prompt: "", maxLength: "" }`.

`sessionNamingDraftFromConfig` reads the persisted `config` subtree, with absent members becoming empty strings and a configured numeric maximum becoming `String(maxLength)`. It never hydrates a draft from placeholders or inserts effective defaults.

`sessionNamingConfigPatchFromDraft` trims both strings. An empty trimmed prompt omits `prompt`. A nonempty prompt is checked against the shared prompt limit and included trimmed. An empty trimmed maximum omits `maxLength`. Otherwise convert it with `Number`, require an integer from 1 through the shared maximum, and include the number. Validate empty strings before numeric conversion. This follows the project's numeric-draft convention and accepts a numeric spelling only when the converted result meets the integer/range contract.

Throw `Error` with these exact local validation messages.

```text
Title instruction must be at most 2000 characters.
Maximum title length must be an integer from 1 to 120.
```

`sessionNamingDraftMatchesConfig` compares the normalized replacement fields against `config ?? {}`. It returns false for an invalid draft, without throwing from Lit lifecycle code. Empty and absent naming objects are equivalent for this comparison.

### 5.2 Replacement table

The helper always returns an object that owns `sessionNaming`, including a clear. It builds the full replacement from both current draft fields. No dirty-field-only patch or base-config spread is used.

| Loaded naming config | Draft at save | Callback patch |
| --- | --- | --- |
| absent or omitted after lenient load | untouched empty fields | `{ sessionNaming: {} }` |
| `{}` | untouched empty fields | `{ sessionNaming: {} }` |
| `{ prompt: "Use Chinese", maxLength: 12 }` | prompt cleared, length `12` | `{ sessionNaming: { maxLength: 12 } }` |
| `{ prompt: "Use Chinese", maxLength: 12 }` | prompt retained, length cleared | `{ sessionNaming: { prompt: "Use Chinese" } }` |
| configured fields | both cleared | `{ sessionNaming: {} }` |
| absent | prompt `  Use Chinese  `, length empty | `{ sessionNaming: { prompt: "Use Chinese" } }` |
| absent | prompt empty, length `20` | `{ sessionNaming: { maxLength: 20 } }` |
| absent | prompt and length explicitly entered | both configured values |

An explicit user-entered default such as `60` is saved as an explicit value. Merely displaying `60` as a placeholder never saves it.

## 6. Selected-machine capability ownership

### 6.1 Capability inventory

Add this property to `PI_WEBUI_CAPABILITIES` in `src/shared/apiTypes.ts`.

```ts
sessionNamingSettings: "settings.sessionNaming",
```

The existing derived `PiWebUiCapability` union and known-capability inventory then include it. In `src/shared/capabilities.ts`, include it in `WEB_RUNTIME_CAPABILITIES`, leave it out of `SESSIOND_RUNTIME_CAPABILITIES`, and add the following entry to `EFFECTIVE_CAPABILITY_REQUIREMENTS`.

```ts
[PI_WEBUI_CAPABILITIES.sessionNamingSettings]: ["web"],
```

An available advertising web component is sufficient for the effective naming-settings capability even if sessiond is absent or advertises no naming capability. An absent, unavailable, or nonadvertising web component cannot be rescued by sessiond advertising that string. Saving config is web-owned, and the existing daemon already reads naming config dynamically.

### 6.2 Support result

The pure helper applies this decision table.

| Target/runtime | Result | Naming editing and save |
| --- | --- | --- |
| Local target, including absent/failed runtime | `{ state: "supported" }` | Available when config is loaded |
| Remote runtime absent, `ok !== true`, wrong `machineId`, or missing capabilities array | `state: "unknown"` with established unavailable message | Disabled |
| Remote `ok: true` with an array missing either required capability | `state: "unsupported"` with established unavailable message | Disabled |
| Remote `ok: true`, matching machine id, with both `settings.selectedMachine` and `settings.sessionNaming` | `{ state: "supported" }` | Available when config is loaded |

For unavailable naming support, obtain the message from `selectedMachineSettingsUnavailableMessage(target)` in `settingsMachineTarget.ts`.

```text
Selected-machine settings are not available on <name>. Update and restart PI WEBUI on that machine, then try again.
```

Fail closed by checking `support.state === "supported"`. The existing `isSelectedMachineSettingsUnsupported` predicate excludes the unknown state and is insufficient for naming admission.

### 6.3 Shared reads and independent existing controls

There is no separate naming GET. `loadSessiondConfigForTarget` keeps the existing selected-machine route support logic for the shared config GET so supported profile and tool controls remain usable. A remote with only `settings.selectedMachine` may receive that shared GET for existing controls. The naming card shows the unavailable message and issues no additional read or write. It must not treat a naming subtree in an incidental response as proof of capability.

When generic selected-machine route support is explicitly absent, retain the existing no-request load behavior. Unknown generic support keeps its current behavior for existing controls. Naming remains disabled throughout unknown discovery. Runtime updates recompute naming support reactively even when generic selected-machine support has not changed. Granting naming support makes the card usable with the current target's successfully loaded shared response, or with the next ordinary Reload if config is unavailable.

A naming support failure does not disable supported spawn/subsession toggles or supported agent-profile editing. Preserve their existing granular checks and payloads. Do not change the global selected-machine support helper to make every Settings operation fail closed.

### 6.4 Save callback guard

`SettingsDialog.saveSessiondConfig(config: PiWebUiConfigValues): Promise<void>` remains the shared callback. Retain its selected-machine and agent-profile checks. Whenever `Object.hasOwn(config, "sessionNaming")` is true, evaluate `sessionNamingSettingsSupport` using the current captured target and the latest `this.machineRuntime` immediately before `configApi.saveConfig(config, target.id)`. There must be no awaited operation between this check and starting the request.

If support is not verified, set `sessiondError` to the support message and return without a request. This applies to `{ sessionNaming: {} }` and to direct callback invocation, even when the panel was previously enabled. A patch containing naming and other keys is rejected as one patch when naming is unavailable. A patch that omits naming remains on its existing save path. The card itself sends naming alone.

## 7. HTTP and persistence contracts

### 7.1 Route and browser path inventory

| Operation | Browser application-relative path | Server path and owner |
| --- | --- | --- |
| Gateway generic config GET/PUT | `api/config` | `/api/config`, local web/API |
| Local selected-machine GET/PUT | `api/machines/local/config` | `/api/machines/local/config`, local web/API |
| Remote selected-machine GET/PUT | `api/machines/${encodeURIComponent(machineId)}/config` | `/api/machines/:machineId/config`, gateway proxy |
| Proxy upstream selected-machine GET/PUT | Server-to-server path | Remote `/api/machines/local/config`, remote web/API |

Keep existing `configApi` calls and semantics.

```ts
export const configApi: {
  config(machineId?: string): Promise<PiWebUiConfigResponse>;
  saveConfig(
    config: PiWebUiConfigValues,
    machineId?: string,
  ): Promise<PiWebUiConfigResponse>;
};
```

Settings passes the selected id explicitly, including `"local"`. An omitted id continues to address gateway-only callers. Keep the existing application-relative `configPath`, encoded `machinePrefix`, and `request()` URL resolution boundary. No new raw fetch, leading-root browser reference, or double resolution is introduced.

GET has no naming-specific payload. PUT sends the existing envelope.

```json
{
  "config": {
    "sessionNaming": {
      "prompt": "Use concise Chinese titles",
      "maxLength": 12
    }
  }
}
```

Clearing both fields sends this exact wire shape.

```json
{ "config": { "sessionNaming": {} } }
```

A successful selected-machine response remains `PiWebUiConfigResponse`. Its path and existence belong to the target machine, both config projections include the optional parsed naming subtree, and speech configuration and gateway-only writable fields remain filtered as before.

### 7.2 Exact server integration points

In `src/server/configRoutes.ts`, preserve these signatures.

```ts
function parseConfigRequest(
  value: unknown,
  agentPathHost?: AgentPathHost,
  source?: string,
): PiWebUiConfig;

function pickSelectedMachineConfig(
  config: PiWebUiConfigValues,
): PiWebUiConfig;

function projectSelectedMachineConfigValues(
  config: PiWebUiConfigValues,
): PiWebUiConfigValues;

export function parseSelectedMachineConfigRequest(
  value: unknown,
  agentPathHost?: AgentPathHost,
): PiWebUiConfig;

export function mergeSelectedMachineConfig(
  current: PiWebUiConfigValues,
  patch: PiWebUiConfigValues,
): PiWebUiConfig;

export function selectedMachineConfigResponse(
  response: PiWebUiConfigResponse,
): PiWebUiConfigResponse;

export function parsePiWebUiConfigResponseBody(
  value: unknown,
  source?: string,
): PiWebUiConfigResponse;
```

Add `"sessionNaming"` to `SELECTED_MACHINE_CONFIG_KEYS`. Keep all current keys and continue rejecting `sessiond` and gateway-only write keys.

Extend the private `parseConfigRequest` to parse a defined naming subtree with `parseSessionNamingConfig`. Retain `agentPathHost = "current"` and set `source = "request"` as the defaults. Rename its existing third parameter `allowedOriginsSource` to `source`, and pass that value to both origin and naming validation. `parsePiWebUiConfigResponseBody` retains its default source `"PI WEBUI config response"` and supplies the response source through this path. Preserve all other parsing behavior.

Extend `pickSelectedMachineConfig` to include `sessionNaming` when defined. The empty object must survive the projection. Existing `projectSelectedMachineConfigValues` continues to add read-only `sessiond`, and `selectedMachineConfigResponse` applies the projection independently to `config` and `effectiveConfig`.

`parsePiWebUiConfigResponseBody` validates naming through its existing `parsePiWebUiConfigResponseValues` → `parseConfigRequest` path, with source `"Remote machine config response"` for proxied data. Avoid a second independent server-side naming validator.

The generic `/api/config` parser also accepts and returns naming after this extension. Keep that route's existing overall update semantics and speech redaction. The naming card exclusively uses the selected-machine route.

### 7.3 Merge and coordinator ownership

`mergeSelectedMachineConfig` remains equivalent to the following expression.

```ts
{ ...current, ...pickSelectedMachineConfig(patch) }
```

It preserves unrelated top-level values and replaces an explicitly provided `sessionNaming` object in its entirety. A direct prompt-only replacement removes an earlier maximum. A direct length-only replacement removes an earlier prompt. The browser helper retains a sibling by including it in the full replacement, as defined in Section 5.

The local selected-machine PUT uses `service.update(current => mergeSelectedMachineConfig(current, patch))`. Preserve the existing service and factory signatures.

```ts
export interface PiWebUiConfigService {
  read: () => PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>;
  write: (config: PiWebUiConfigValues) =>
    PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>;
  update: (
    mutate: (current: PiWebUiConfigValues) => PiWebUiConfigValues,
  ) => PiWebUiConfigResponse | Promise<PiWebUiConfigResponse>;
}

export function createFilePiWebUiConfigService(
  options?: LoadOptions,
  coordinator?: PiWebUiConfigMutationCoordinator,
): PiWebUiConfigService;

export function piWebUiConfigResponseFromSnapshot(
  snapshot: PiWebUiConfigMutationSnapshot,
  options?: LoadOptions,
): PiWebUiConfigResponse;
```

Production `createFilePiWebUiConfigService` performs updates through `PiWebUiConfigMutationCoordinator.mutate`. The coordinator owns the locked read, merge, atomic writer, and committed snapshot. Preserve the shared instance supplied by `buildApp`, its existing mutation gate/status invalidation wrappers, and response projection from the exact committed snapshot.

Do not introduce direct file writes, a separate naming lock, daemon RPC persistence, or a read-before-write merge in the browser or proxy. Existing coordination handles concurrent unrelated writers. Naming replacements follow the coordinator's existing last-committed-write behavior with no new revision contract.

### 7.4 Malformed persisted naming subtree

Preserve the lenient-read and strict-write separation already implemented in `src/config.ts`.

1. `loadPiWebUiConfig` invokes the file parser with `allowInvalidSessionNaming: true`. For a malformed naming subtree in an otherwise valid file, parsed `config` omits naming and the internal load result records `sessionNamingError`.
2. Local selected-machine GET succeeds with HTTP 200. Both naming projections omit the subtree, and the browser treats it as unset with display-only placeholders.
3. `piWebUiConfigResponseFromSnapshot` does not add `sessionNamingError` to the wire response. The UI has no evidence for a malformed-data warning and must not invent one.
4. An unrelated selected-machine PUT carries forward the parsed config without naming. `savePiWebUiConfig` retains the raw malformed subtree from the existing JSON object because naming is absent from the normalized update.
5. An explicit `{ sessionNaming: {} }` is a defined valid replacement. The writer deletes the old raw naming value and persists the empty object. A subsequent load has `config.sessionNaming` equal to `{}` and no internal naming error.
6. Explicit malformed HTTP naming updates are rejected before mutation. Lenient loading does not authorize malformed writes.

Raw-subtree retention means preserving the JSON value and unknown members. The writer may reformat the containing JSON file. Invalid JSON or an invalid whole-file shape keeps the existing load failure behavior.

### 7.5 Remote forwarding and errors

The existing proxy routes are sufficient once parsing and projection support naming. Preserve the following behavior in `src/server/machines/machineProxyRoutes.ts`.

- GET forwards to the selected remote's `/api/machines/local/config`, retaining the existing request budget and disconnect-owned read signal.
- PUT validates the envelope's config with `parseSelectedMachineConfigRequest(..., "portable")`, then forwards one `{ config: patch }` to the same remote route. Preserve `{ sessionNaming: {} }` exactly through validation and JSON serialization.
- The remote gateway's coordinator persists the update to the remote configuration file. The initiating gateway's config service is never a fallback write target.
- Successful upstream responses are strictly parsed and projected through both naming config fields. A present malformed naming field in either projection fails the proxy response path.
- Preserve existing upstream non-success status forwarding, safe response headers, and agent-profile persistence checks. This feature adds no separate naming persistence-echo protocol.
- A malformed incoming patch produces HTTP 400 before an upstream request. Local validation errors use the existing `PI WEBUI selected-machine config ...` prefix and `{ error: string }` body.
- A malformed successful remote body follows the current HTTP 502 `Remote machine unavailable` response with machine id, status, and detailed parser error. A remote timeout keeps HTTP 504 `Remote machine timeout`. Other upstream HTTP errors retain the existing mapping.
- Local mutation contention keeps HTTP 503 through `PiWebUiConfigMutationBusyError`. Existing workspace mutation conflicts and unexpected file/service failures keep their current HTTP 409 and 500 handling.

Capabilities are browser compatibility admission signals, using the existing runtime discovery path. The server continues to validate direct callers independently. No new runtime discovery request is inserted into every config proxy operation.

## 8. UI state, errors, and stale operations

### 8.1 Panel ownership and properties

Keep the current panel `onSave?: (config: PiWebUiConfigValues) => void | Promise<void>` contract. Add these properties to `SettingsSessiondPanel` and bind them from `SettingsDialog.renderActiveSection`.

```ts
@property() targetId = "local";
@property({ attribute: false })
namingSupport: SessionNamingSettingsSupport = { state: "unknown" };
```

`targetId` is the stable selected-machine id and prevents dirty draft carryover across targets with identical labels or config values. The parent always supplies a freshly computed naming support result. A directly instantiated panel fails closed until support is supplied.

Add local `namingDraft`, `namingDraftDirty`, and `namingLocalError` state. Use the new pure helper for initialization, conversion, and matching. Keep naming and agent-profile draft state independent. Extend `willUpdate` to consider `configResponse`, `targetId`, and `namingSupport`. When support becomes verified with a clean draft, initialize from the current target's loaded response even if the response object itself did not change.

Required lifecycle behavior is as follows.

| Event | Naming state transition |
| --- | --- |
| First supported response or clean response refresh | Initialize from `response.config.sessionNaming`. |
| User input | Update only that draft field, mark dirty, clear naming-local validation error. |
| Unrelated config response while dirty | Retain the draft unless its normalized naming values match the response. |
| Current successful naming response | Parent publishes the response, matching values reset the draft to the canonical response and mark it clean. |
| Validation failure | Keep both raw draft fields, report the error, issue no save. |
| HTTP/proxy/parser/save failure | Keep the dirty draft and show the parent error. |
| Config becomes undefined | Clear naming draft, dirty flag, and local validation error. |
| `targetId` changes | Clear the previous target's naming draft/error even if Lit batches config updates. Only initialize from the new target's admitted response. |
| Naming support becomes unavailable | Disable naming submission and display the support message. Preserve same-target edits so capability refresh can recover them. |

Use separate handler methods such as `updateNamingDraft(patch: Partial<SessionNamingConfigDraft>): void` and `saveSessionNaming(event: Event): Promise<void>`. The submit handler prevents default submission, checks current support/config/busy state, converts the draft, and invokes the existing callback. It never serializes listener or profile state.

The parent currently handles save failures without rejecting its `Promise<void>`. Therefore the panel must not clear its draft simply because awaiting `onSave` returns. Adoption of a current returned config is the success signal. Local helper exceptions are displayed through `sessiondPanelNotices` alongside the existing parent error and profile notices. Clear stale local validation errors as fields are edited.

### 8.2 Parent request ownership

Keep `sessiondLoadRequestSeq`, `isCurrentSessiondLoad`, `isCurrentSettingsTarget`, and `resetSessiondStateForTargetChange` as the load/target authorities. Preserve selection reset behavior for response, loading, error, and success message. Add a private `sessiondConfigTargetId: string | undefined`, set it when adopting a successful daemon config load/save, and clear it in the target-reset path. Bind the panel's config response only when that owner id equals the current selected id. This also suppresses the old response during a render that precedes the parent's existing `updated` reset. On a matching new target response, the panel resets its previous target draft before initializing from that response.

For save publication, capture the target and a monotonically increasing Session daemon target generation. Add a private `sessiondTargetGeneration` counter and increment it in `resetSessiondStateForTargetChange`. Success and error publication after an awaited save require both the captured generation and current target id to match. This closes a rapid A → B → A switch without changing API contracts or accepting a response from the previous visit to A.

Maintain the dialog-wide save serialization already provided by `saving`. An accepted save keeps its busy ownership until it settles, including after a target switch. Changing targets does not cancel or replay a potentially committed remote mutation. Its completion releases its owned busy state while its obsolete response, error, and notice remain suppressed. Do not admit a second save through this callback while `saving` is true.

When admitting a daemon save, increment `sessiondLoadRequestSeq` and set `sessiondLoading = false` to retire any previously started GET and its loading state. On current successful save, increment the load sequence again and finish loading before publishing the committed response, so a Reload started during that save cannot later overwrite the acknowledged snapshot. Use controllable-response tests to pin this ordering without changing other panels' request ownership. A failed save also settles its own saving state while preserving the dirty draft.

On current success, assign `sessiondConfigResponse` to the parsed response and `sessiondConfigTargetId` to the captured target id. For a local target, keep `mergeSelectedMachineSessiondConfig` updating gateway config when it exists. For a remote target, leave gateway config unchanged. Existing merge helpers already carry a defined naming subtree through object spread, so preserve and test that behavior.

### 8.3 Errors and notices

Keep `friendlySelectedMachineSettingsErrorMessage` for remote route, timeout, and availability errors. Save failures retain the existing target-qualified prefix.

```text
Failed to save session-daemon config on <target-label>: <friendly-error>
```

Loads retain their current target-qualified prefix. Server field-validation text remains visible. After the existing busy guard, clear the previous save notice when beginning a new save attempt, including one later rejected by capability validation. A timeout may represent an already accepted remote write, so keep the current reload-before-retry guidance and perform no automatic retry or local fallback write.

Extend the private notice helper to `showSavedMessage(message = "Config saved."): void`, and pass the exact naming success text for patches owning naming. Preserve the existing timer lifecycle and clear the message only when it still equals the message associated with that timer. This prevents the old hard-coded `Config saved.` comparison from leaving a naming success notice stuck. Target reset and disconnect continue to clear or dispose notice state as appropriate.

A blocked or failed attempt shows no success notice. A current successful naming save appears before any existing profile restart warning in the notice stack. The naming notice imposes no restart requirement on naming settings.

## 9. Runtime application and installation

`PiSessionService` continues to call its `sessionNaming` supplier for each eligible first-prompt automatic naming request. The default supplier reads the current configured file and logs a malformed naming configuration at most once per daemon lifetime. Keep the current error containment and fallback to built-in values.

Capture the naming object once before asynchronous utility fallback begins. Every model candidate and the plain-text fallback for that invocation use the captured prompt and maximum length. A later save affects a later invocation on the same service instance. It cannot rewrite already stored names or alter the settings of an in-flight invocation.

Preserve the current unnamed/no-messages/idle/noncompacting eligibility checks, resolved-model prerequisite, structural relay handoff precedence, active-session checks, archive protections, and tree-navigation deferral. Deterministic relay titles keep their fixed 60-code-point structural budget and ignore the configurable naming cap.

Ordinary naming settings saves require no daemon restart. Installing or updating code loaded by the long-lived session daemon, including the shared-constant import refactor in `sessionNameGenerator.ts`, still requires one manual session daemon restart to load that code. The implementation handoff must state this separately from the save notice. For this development setup, the manual command is `systemctl --user restart pi-webui-sessiond.service`. Web/API/UI changes use the existing `pi-webui-ui-dev.service` autoreload/restart path. Drafting this specification performs no service restart.

## 10. Ordered implementation ownership

Keep changes contained to the following production and documentation ownership. Shared contracts precede transport and UI wiring. Add regressions at each owning layer before changing the behavior they exercise.

| Order | Exact path | Owned change |
| --- | --- | --- |
| 1 | `src/shared/sessionNaming.ts` | Add the sole shared definitions of prompt, default length, title ceiling, and prompt ceiling. |
| 1 | `src/shared/apiTypes.ts` | Add `PI_WEBUI_CAPABILITIES.sessionNamingSettings`. Retain the existing config type shape. |
| 1 | `src/shared/capabilities.ts` | Advertise naming settings on web only and add the web-only effective requirement. |
| 2 | `src/config.ts` | Import shared validation limits and preserve parser messages, lenient loading, strict explicit writes, and raw malformed-subtree retention. |
| 2 | `src/server/sessions/sessionNameGenerator.ts` | Import shared defaults and preserve title generation, formatting, caps, and fallback behavior. |
| 3 | `src/server/configRoutes.ts` | Extend selected-machine key inventory, request parsing, and response projections, including strict remote response parsing through the same server parser. |
| 3 | `src/client/src/api/parsers.ts` | Add strict optional naming parsing for both config projections using shared limits. |
| 4 | `src/client/src/components/settings/settingsSessionNaming.ts` | Add the pure draft, placeholder, validation, matching, and support contracts in Section 5. |
| 5 | `src/client/src/components/settings/SettingsSessiondPanel.ts` | Add the form, draft lifecycle, target id, support property, textarea handling, local validation, and activation copy. Preserve listener/profile behavior. |
| 5 | `src/client/src/components/SettingsDialog.ts` | Bind target/support, guard direct naming saves, preserve unrelated saves, publish only current responses, and select the naming success notice. |
| 6 | `docs/config.md` | Update Session naming, Precedence and reloads, configuration matrix, and selected-machine settings inventory together. |
| 6 | `docs/config.html` | Synchronize the same user-visible claims in `#session-naming`, `#precedence`, and `#keys`, preserving navigation anchors and page conventions. |
| 6 | `.changeset/session-naming-settings.md` | Add one minor Changeset for the published user capability. |

The existing forwarding implementation in `src/server/machines/machineProxyRoutes.ts`, coordinated registration in `src/server/app.ts`, mutation coordinator in `src/configMutationCoordinator.ts`, dynamic supplier in `src/server/sessions/piSessionService.ts`, HTTP client in `src/client/src/api/clients.ts`, and local merge helper in `src/client/src/components/settings/settingsSessiondConfig.ts` remain the owners of their current behavior. Their existing delegation already accommodates this feature. Validate these boundaries with the tests below and avoid redundant production changes.

`src/server/sessiond.ts`, daemon protocol declarations, `src/shared/federatedRoutes.ts`, and `src/client/src/components/settings/settingsMachineTarget.ts` require no behavioral change. The helper may import the existing selected-machine support type and unavailable message without broadening global compatibility policy.

### 10.1 Documentation content

Both canonical configuration pages must explain the Settings card, selected-machine targeting, global file location, remote capabilities, optional fields, shared defaults and limits, replacement/clear behavior, model-request caveat, new-attempt timing, in-flight capture, and unchanged existing names. Document the built-in prompt verbatim and clarify that a malformed persisted subtree appears unset in Settings until explicitly replaced.

Remove stale claims that naming is file-managed only, has no config API or Settings card, or bypasses the shared coordinator. Replace the ordinary naming-update instruction to stop both services with the supported Settings save path. Preserve the separate general rule for manual edits to the global file and the existing listener file-edit/restart guidance. Keep code installation/update restart guidance distinct from ordinary settings saves.

Add `sessionNaming` to the selected-machine Settings inventory, and update the naming matrix row to say changes apply to automatic attempts started after saving without a daemon restart. State that remote editing requires both `settings.selectedMachine` and `settings.sessionNaming`. Keep the environment column empty and project-local behavior unsupported.

Use this Changeset shape and user-facing scope.

```md
---
"@hyperdreamer/pi-webui": minor
---

Add automatic session naming controls to Settings for the selected local or supported remote machine. Configure the title instruction and length limit for new automatic title attempts without restarting the session daemon. Existing names stay unchanged.
```

After implementation creates the fragment, run its status check before committing the specification or implementation changes that introduce it.

```bash
npm run changeset -- status
```

Require the command to exit 0 and report the pending minor release for `@hyperdreamer/pi-webui`. This validates the artifact metadata without changing package versions or generated changelog content.

## 11. Required regression coverage

Follow `.agents/skills/testing-guide/SKILL.md`. Prefer pure helpers, injected services, Fastify route contracts, and the existing jsdom panel harness. Use real DOM textarea/input/submit events for the new form. Keep content and notice assertions on DOM or existing pure notice seams. The existing panel already has a practical DOM harness, so the new form needs no TemplateResult handler extraction.

### 11.1 Pure helper and shared defaults

Create `src/client/src/components/settings/settingsSessionNaming.test.ts`.

- Assert the exact built-in instruction and 60/120/2000 values used by placeholders and conversion.
- Initialize absent, empty, prompt-only, maximum-only, and complete subtrees. Verify placeholders coexist with empty draft values.
- Assert untouched unset conversion is exactly `{ sessionNaming: {} }` with no materialized defaults.
- Cover each row in the replacement table, including clearing only prompt, clearing only maximum, clearing both, explicitly entering default `60`, prompt trimming, and whitespace-only field clearing.
- Reject overlong prompts after trimming, invalid numeric text, fractions, zero, negative values, nonfinite numeric spellings, and values above 120. Accept 1, 60, 120, and the 2000-character boundary. Include an astral-character prompt test to pin UTF-16 length.
- Verify matching handles absent/empty objects, normalized whitespace, changed fields, and invalid drafts without throwing.
- Cover every support table row, including each required capability alone, an empty capability array, no runtime, `ok: false`, absent capabilities, a mismatched machine id, and local support with no runtime.

### 11.2 File parser and generator

Extend `src/config.test.ts`.

- Exercise valid empty, partial, complete, trimmed, and exact-boundary naming config through parser/persistence round trips using shared constants.
- Reject null, array, scalar, unknown-key, wrong-type, blank, overlong, noninteger, zero, negative, nonfinite, string-number, and over-limit values on explicit parser/save calls.
- Retain existing lenient malformed file tests and unrelated-write raw retention tests. Add explicit empty-object replacement and subsequent reload with no `sessionNamingError`.
- Prove unrelated valid keys and unknown raw top-level file keys survive these updates.

Extend `src/server/sessions/sessionNameGenerator.test.ts` to pin the shared default prompt, default 60-code-point cap, configured prompt with the unchanged appended output contract, and configured title caps. Keep all existing completion, normalization, reasoning, fallback, word-boundary, Unicode, and relay regressions passing. Do not change expected algorithm behavior to make the constant move pass.

### 11.3 Local config route and helper-to-route integration

Extend `src/server/configRoutes.test.ts` using its existing fake service and Fastify harness.

- GET and PUT `/api/machines/local/config` accept and return naming in both config projections for empty, partial, and complete objects.
- Assert malformed naming returns HTTP 400 and calls neither mutation method. Check the selected-machine error prefix and shared limits.
- Assert adding/replacing/clearing naming preserves unrelated gateway, selected-machine, and read-only listener values, while forbidden write keys remain rejected.
- Prove direct `{ prompt: "new" }` and `{ maxLength: 20 }` subtrees replace earlier complete subtrees. Prove `{ sessionNaming: {} }` persists/returns an empty object.
- Import `sessionNamingDraftFromConfig` and `sessionNamingConfigPatchFromDraft` from the new pure helper for two joined behavioral tests. Start with `{ prompt: "Use Chinese", maxLength: 12 }`, clear prompt through the helper, submit its exact output to the local route, and assert the persisted/returned value is `{ maxLength: 12 }`. Repeat from a complete initial config clearing only maximum, and assert `{ prompt: "Use Chinese" }`. These tests must use the helper-generated payload and route result together.
- Exercise generic `/api/config` acceptance and strict validation through the shared parser without changing its established update semantics.
- Exercise `parsePiWebUiConfigResponseBody` for both config projections with valid naming and malformed naming, including response source qualification.

Add file-backed route cases in that same test file using `createFilePiWebUiConfigService`, a temporary config file, and an isolated `PI_WEBUI_DATA_DIR`. Use the production coordinator and writer. Perform this sequence with a malformed raw subtree such as `{ "maxLength": "12", "future": true }`.

1. GET `/api/machines/local/config` returns 200, omits naming in both projections, and exposes no `sessionNamingError`.
2. PUT an unrelated supported setting. Assert 200, the unrelated setting changed on disk, and the raw naming JSON value is retained exactly by deep equality.
3. PUT `{ config: { sessionNaming: {} } }`. Assert 200, disk contains an empty naming object, both response projections contain `{}`, and a fresh file load has no naming error.

A fake `PiWebUiConfigService` alone cannot satisfy these persistence cases. Close Fastify and let every coordinator operation settle before removing temporary directories. The production coordinator closes its per-operation database handles internally and exposes no fixture-level close method.

### 11.4 Browser response matrix and HTTP client

Extend `src/client/src/api/parsers.test.ts`. Apply each case independently to `config.sessionNaming` and `effectiveConfig.sessionNaming` so one valid projection cannot conceal an invalid other projection.

| Accepted values | Rejected values |
| --- | --- |
| absent, `{}`, prompt-only, maxLength-only, complete, padded valid prompt, maxLength 1/60/120, prompt length 2000 | `null`, `[]`, string, boolean, number, array-wrapped object |
| Valid optional field omission | Unknown key, including one added beside otherwise valid fields |
| Valid trimmed nonblank prompt | Prompt `null`, number, boolean, array, object, empty string, whitespace-only, or length 2001 after trimming |
| Integer numeric maximum in range | Maximum `null`, string `"12"`, boolean, object, array, fraction, zero, negative, 121, `NaN`, or infinities in direct parser calls |

Assert strict rejection, trimmed accepted prompt values, preserved empty objects, and absence of inserted defaults. For non-JSON numeric cases use direct parser input without JSON serialization, which would convert them to null.

Extend `src/client/src/api/clients.test.ts` with naming read/save/clear requests. Assert the exact body, selected local alias, encoded remote machine id, parsed naming response, and nested deployment prefix behavior through the existing application URL resolver. The production client needs no feature-specific fetch method.

### 11.5 Capabilities and remote proxy

Extend `src/shared/capabilities.test.ts`.

- Assert the constant equals `settings.sessionNaming`, is known, and survives known-capability parsing.
- Assert inclusion in `WEB_RUNTIME_CAPABILITIES` and exclusion from `SESSIOND_RUNTIME_CAPABILITIES`.
- Prove effective capability admission with available advertising web and unavailable or nonadvertising sessiond.
- Prove rejection when web is absent, unavailable, or lacks the capability, even if sessiond advertises it.

Extend `src/server/machines/machineProxyRoutes.test.ts` and `src/server/app.machines.test.ts` at their existing proxy and application boundaries.

- Assert GET reaches the selected remote `/api/machines/local/config` and projects naming through `config` and `effectiveConfig` while filtering gateway-only config and unsafe headers.
- Assert prompt-only, maximum-only, complete, and empty naming replacements each reach the remote as one exact validated PUT envelope. No generic config pre-read or initiating-gateway write is permitted.
- Assert invalid incoming naming is rejected before `requestJson`, and malformed naming in either successful upstream projection is rejected through the existing gateway error path.
- Preserve timeout, unavailable, non-success status forwarding, read cancellation, and mutation noncancellation behavior.
- Include the new known capability in the application runtime response fixture and assert it survives the existing runtime projection without requiring sessiond advertisement.

### 11.6 SettingsDialog callback and targeting

Extend `src/client/src/components/SettingsDialog.sessiond.test.ts` using `SettingsDialog.testSupport.ts` helpers and local explicit runtime fixtures. Existing unrelated tests may keep their existing capabilities. Every test exercising supported remote naming supplies both required capabilities for that machine.

- Load local naming through id `local` and supported remote naming through the remote id. Assert returned remote config replaces `sessiondConfigResponse` and never mutates gateway config.
- Save complete naming and empty-object clears through the selected id. Assert a fresh support check immediately precedes the request, including loss of capability after the form was prepared.
- For a remote advertising only `settings.selectedMachine`, assert naming support is unavailable. The existing shared config GET may populate other controls, but naming creates no additional request and no naming save.
- Invoke `saveSessiondConfig` directly with a naming patch for each of a missing naming capability, missing route capability, undefined runtime, `ok: false` runtime, and `ok: true` runtime without a capabilities array. Assert no `configApi.saveConfig` call and the established unavailable message. Repeat with `{ sessionNaming: {} }` to guard against empty-object bypass.
- With both capabilities, assert the same direct callback uses the remote id and admits the write. Include a local callback case with no runtime to prove unconditional local support.
- Save `{ spawnSessions: false }` or `{ subsessions: true }` while naming is unsupported and assert it still reaches the remote. Also retain an agent-profile case with its existing granular capability and no naming capability.
- Bind `targetId` and naming support into the panel and verify runtime discovery changes update support even when generic route capability is unchanged. Verify response-owner filtering during the render before the target-reset callback.
- Use deferred promises for late load and save success/failure after target changes, including A → B → A, and for an older GET completing after an acknowledged save. Assert no obsolete response, draft reset, error, or success notice is published.
- Assert load and save failure messages retain target identity, friendly timeout/unavailable guidance, and cleared success state. Assert busy state settles without admitting overlapping saves.
- Assert the exact naming success message, the unchanged generic success for unrelated saves, and timer cleanup for the custom message.

### 11.7 Settings panel and merge behavior

Extend `src/client/src/components/settings/SettingsSessiondPanel.test.ts` through its existing jsdom harness.

- Mount configured, absent, and empty naming subtrees. Verify textarea/input values and exact placeholders. A file-loader omission is represented by an ordinary response with absent naming, with no invented warning.
- Submit the untouched card and assert `{ sessionNaming: {} }`. Edit through real DOM events, including multiline textarea input, and assert trimmed configured values.
- Clear each field independently from complete config and assert a complete replacement retaining the sibling. Clear both and assert an empty subtree.
- Submit invalid input through the text field and assert no callback, a visible error, and retained raw values. Verify invalid numeric text remains available to helper validation and cannot be silently interpreted as a clear.
- Simulate callback rejection and the actual parent-handled failure pattern with unchanged response/error properties. Both retain draft values. Feed the successful canonical response and verify the draft becomes clean.
- Publish an unrelated daemon-setting response while naming is dirty and verify draft retention. Verify an independent dirty agent draft survives a naming response.
- Switch `targetId` with batched or identical config values and assert the old target's edits never appear as the new target's draft.
- Disable naming on unknown/unsupported support while supported existing controls remain usable. Submit directly against the panel handler in that state and assert no callback.
- Assert machine-global scope, new-title-only application, optional defaults, limits, model-request caveat, no naming override badge, and the complete success wording including in-flight qualification.
- Keep all existing read-only listener, environment badge, coherence warning, profile notice ordering, and restart tests passing.

Extend `src/client/src/components/settings/settingsSessiondConfig.test.ts` to assert `mergeSelectedMachineSessiondConfig` preserves gateway-only fields and carries configured and explicitly empty naming objects in both projections. Include the naming helper patch in the existing assertion that draft builders never include `sessiond` or `sessiondListener`.

### 11.8 Live service reload and captured invocation

Extend `src/server/sessions/piSessionService.promptQueue.test.ts` with a service-level regression using one `PiSessionService` instance, eligible unnamed sessions, injected fake agent runtimes, controlled title streams, and a temporary global config file. Stub only the file path/environment and model/agent boundaries. Leave the service's default `sessionNaming` supplier active to prove it reloads config.

1. Persist one valid naming config and start the first eligible naming call. Keep its title stream pending. Assert its first model invocation receives the original prompt plus the unchanged output contract and uses the original cap.
2. While the first stream remains pending, replace config through the file-backed coordinator. Start a second eligible naming attempt on the same service instance and assert its model call uses the new prompt and cap without reconstructing the service.
3. Complete the second attempt, then release the first stream. Assert the first invocation's generated or fallback title retains its originally captured prompt and cap, while the later invocation uses the updated values. When utility fallback retries a candidate, assert every candidate for that invocation uses the same captured settings.
4. Assert a title already stored before the config change remains unchanged.
5. Keep deterministic relay, archived/closed-session protections, and all existing naming lifecycle regressions passing.

Dispose the service, restore environment stubs, finish controlled streams, and clean temporary files in `finally`/test teardown. These tests make no provider request and start no live daemon.

## 12. Verification order and acceptance

The following commands are implementation validation. The specification-only drafting task verifies the design pins and document diff without claiming the feature is implemented.

### 12.1 Focused behavioral tests

Run the focused Vitest files first from the integration worktree. New files listed here must exist before final verification. During development the same command may be narrowed to the file being changed.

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

The focused suite must pass with all required cases executed. A skipped file, test collection failure, type-cast-only assertion, or a helper-only substitute for file-backed persistence does not satisfy acceptance.

### 12.2 Types and lint

Run these after focused tests.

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
git diff --check
```

Include any additional actually changed TypeScript test-support file in targeted lint. Both canonical configuration pages must have matching claims, valid retained anchors, and no stale naming-only file-management instruction. Review the Changed files list for unintended README, CHANGELOG, design, version, daemon protocol, or dependency changes.

### 12.3 Cross-cutting and final PM validation

Run routine cross-cutting verification after focused tests, typecheck, lint, and after implementation has added the Changeset fragment and its status check passes.

```bash
npm run verify:fast
```

The pinned `package.json` defines the `knip` script used by both aggregate verification commands. `verify:fast` runs typecheck, lint, Knip, and the four-worker test suite. After integration and final review, the PM runs the final full verification for audit and delivery.

```bash
npm run verify
```

This runs typecheck, lint, Knip, and the serial full suite. Run each full verification alone on an otherwise idle machine, with no parallel full suite or heavy agent job. If a timing-sensitive test fails under load, rerun its file with `npm run test:serial -- --run <test-file>` on an idle machine, investigate the result, and rerun the required full verification. Increasing timeouts alone is insufficient evidence.

Record exact commands and results in the PM handoff. Acceptance requires all required regressions, typecheck, lint, Knip, routine verification, and final serial verification to pass on the integrated candidate, synchronized config documentation, the minor Changeset, and preserved design/non-goal boundaries. No build, service restart, commit, push, or publication is authorized by this drafting task.

## 13. Implementation checklist

- [ ] Centralize the exact prompt and 60/120/2000 constants in the browser-safe module and retain generator behavior.
- [ ] Preserve the config type and add strict naming parsing/projection at the server and browser boundaries.
- [ ] Implement display-only placeholders and complete replacement drafts with sibling-preserving clears.
- [ ] Advertise `settings.sessionNaming` on web only and require both remote settings capabilities at the card and direct-save callback.
- [ ] Wire the selected-machine card, draft retention, stale-request guards, and exact naming success notice while preserving existing supported controls and listener guidance.
- [ ] Prove file-backed malformed-subtree handling, exact remote forwarding, helper-to-route clearing, and live-service later-request reload with captured in-flight settings.
- [ ] Update `docs/config.md`, `docs/config.html`, and one minor Changeset while leaving README and generated changelog unchanged.
- [ ] Complete focused checks and `verify:fast`, then obtain the PM's final serial `verify` evidence and communicate installation restart requirements separately from save behavior.

## 14. Open assumptions

None. The approved design and the pinned source resolve the wire shape, ownership, validation units, replacement semantics, remote compatibility policy, reload timing, and verification responsibilities. Proposed internal helper names, target-generation state, and exact notice copy are specified above for implementation and independent review.
