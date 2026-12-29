import { expect, it } from "vitest";
import type { MachineRuntime } from "../../api";
import { PI_WEBUI_CAPABILITIES } from "../../../../shared/capabilities";
import {
  SESSION_NAMING_PLACEHOLDERS,
  emptySessionNamingConfigDraft,
  sessionNamingConfigPatchFromDraft,
  sessionNamingDraftFromConfig,
  sessionNamingDraftMatchesConfig,
  sessionNamingSettingsSupport,
} from "./settingsSessionNaming";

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

it.each(["bad", "1.5", "0", "-1", "121", "NaN", "Infinity", "-Infinity"])("rejects invalid numeric draft %s without clearing it", (maxLength) => {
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
] satisfies { runtime: Pick<MachineRuntime, "machineId" | "ok" | "capabilities"> | undefined; state: string }[])("checks remote naming ownership and both capabilities $state", ({ runtime, state }) => {
  const support = sessionNamingSettingsSupport(remote, runtime);
  expect(support).toEqual(state === "supported" ? { state } : { state, message: unavailable });
});
