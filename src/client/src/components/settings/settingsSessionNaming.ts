import type { MachineRuntime, PiWebUiConfigValues } from "../../api";
import type { PiWebUiSessionNamingConfig } from "../../../../shared/apiTypes";
import { PI_WEBUI_CAPABILITIES } from "../../../../shared/capabilities";
import {
  DEFAULT_SESSION_NAME_MAX_LENGTH,
  DEFAULT_SESSION_NAME_PROMPT,
  SESSION_NAMING_MAX_LENGTH_LIMIT,
  SESSION_NAMING_PROMPT_MAX_LENGTH,
} from "../../../../shared/sessionNaming";
import {
  selectedMachineSettingsUnavailableMessage,
  type SelectedMachineSettingsSupport,
  type SettingsMachineTarget,
} from "./settingsMachineTarget";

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
  return {
    prompt: config?.prompt ?? "",
    maxLength: config?.maxLength === undefined ? "" : String(config.maxLength),
  };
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
