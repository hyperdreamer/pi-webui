import { css, html, LitElement, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { ActiveAgentProfileDescriptor, PiWebUiConfigResponse, PiWebUiConfigValues, PiWebUiSessiondListenerDescriptor } from "../../api";
import "./SettingsPanelFrame";
import type { SettingsNotice } from "./SettingsPanelFrame";
import { agentProfileConfigPatchFromDraft, agentProfileDraftFromConfig, agentProfileDraftMatchesConfig, emptyAgentProfileConfigDraft, type AgentProfileConfigDraft } from "./settingsConfigDraft";
import type { AgentProfileSettingsSupport } from "./settingsMachineTarget";
import {
  emptySessionNamingConfigDraft,
  sessionNamingConfigPatchFromDraft,
  sessionNamingDraftFromConfig,
  sessionNamingDraftMatchesConfig,
  SESSION_NAMING_PLACEHOLDERS,
  type SessionNamingConfigDraft,
  type SessionNamingSettingsSupport,
} from "./settingsSessionNaming";
import { activationState, agentDirFieldOverridden, agentProfileActivationState, coherenceWarning, coherenceWarningMessage, spawnSessionsConfigPatch, subsessionsConfigPatch, type SessiondActivationState } from "./settingsSessiondConfig";

@customElement("settings-sessiond-panel")
export class SettingsSessiondPanel extends LitElement {
  @property({ attribute: false }) configResponse: PiWebUiConfigResponse | undefined;
  @property({ type: Boolean }) loading = false;
  @property({ type: Boolean }) saving = false;
  @property() error = "";
  @property() savedMessage = "";
  @property() targetLabel = "local (local gateway)";
  @property() targetId = "local";
  @property({ attribute: false }) namingSupport: SessionNamingSettingsSupport = { state: "unknown" };
  @property({ attribute: false }) activeAgentProfile: ActiveAgentProfileDescriptor | undefined;
  @property({ attribute: false }) sessiondListener: PiWebUiSessiondListenerDescriptor | undefined;
  @property({ attribute: false }) agentProfileSupport: AgentProfileSettingsSupport = { state: "supported" };
  @property({ attribute: false }) onReload?: () => void | Promise<void>;
  @property({ attribute: false }) onSave?: (config: PiWebUiConfigValues) => void | Promise<void>;
  @state() private agentDraft: AgentProfileConfigDraft = emptyAgentProfileConfigDraft();
  @state() private agentDraftDirty = false;
  @state() private agentLocalError = "";
  @state() private namingDraft: SessionNamingConfigDraft = emptySessionNamingConfigDraft();
  @state() private namingDraftDirty = false;
  @state() private namingLocalError = "";

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("configResponse")) {
      if (this.configResponse === undefined) {
        this.agentDraft = emptyAgentProfileConfigDraft();
        this.agentDraftDirty = false;
        this.agentLocalError = "";
      } else if (!this.agentDraftDirty || agentProfileDraftMatchesConfig(this.agentDraft, this.configResponse.config)) {
        this.agentDraft = agentProfileDraftFromConfig(this.configResponse.config);
        this.agentDraftDirty = false;
        this.agentLocalError = "";
      }
    }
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
  }

  override render(): TemplateResult {
    const config = this.configResponse;
    const spawnOverridden = config?.envOverrides.spawnSessions === true;
    // On by default: the effective config is the source of truth for the toggle
    // state, so an unset config file still shows the feature as enabled.
    const effectiveSpawn = config?.effectiveConfig.spawnSessions !== false;
    const subsessionsOverridden = config?.envOverrides.subsessions === true;
    // On by default; also requires spawn to be enabled.
    const effectiveSubsessions = config?.effectiveConfig.subsessions === true && effectiveSpawn;
    const agentCommandOverridden = config?.envOverrides.agentCommand === true;
    const profileEditingSupported = this.agentProfileSupport.state === "supported";
    const draftCommand = agentCommandOverridden ? (config.effectiveConfig.agent?.command ?? this.agentDraft.command) : this.agentDraft.command;
    const agentDirLocked = agentDirFieldOverridden(config?.envOverrides, draftCommand);
    const effectiveAgentDirOverridden = config?.envOverrides.agentDir === true;
    const effectiveAgent = config?.effectiveConfig.agent;
    const profileActivation = agentProfileActivationState(config, this.activeAgentProfile);
    const fileSessiond = config?.config.sessiond;
    const listener = this.sessiondListener;
    const listenerActivation = activationState(fileSessiond, listener);
    const coherenceIssue = coherenceWarning(fileSessiond, config?.envOverrides.sessiondUrl === true, listener);
    return html`
      <settings-panel-frame
        heading="Session daemon"
        .description=${sessiondDescription(this.targetLabel)}
        actionLabel="Reload"
        .actionDisabled=${this.loading}
        .notices=${this.panelNotices(config)}
        .onAction=${this.onReload}
      >
        ${config === undefined ? this.renderUnavailableConfigState() : html`
          <div class="config-path-card">
            <span>Config file</span>
            <code>${config.path}</code>
          </div>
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
          <section class="listener-card" aria-label="Session daemon listener summary">
            <h3>Listener</h3>
            <dl>
              <div>
                <dt>Desired bind address</dt>
                <dd>${fileSessiond?.port === undefined ? "Unix socket" : (fileSessiond.host ?? "127.0.0.1")}</dd>
              </div>
              <div>
                <dt>Desired bind port</dt>
                <dd>${fileSessiond?.port === undefined ? "Unix socket" : String(fileSessiond.port)}</dd>
              </div>
              <div>
                <dt>Running bind address</dt>
                <dd>
                  ${listener === undefined ? html`<span class="muted">Unavailable</span>` : listener.kind === "socket" ? "Unix socket" : listener.host}
                  ${listener?.kind === "tcp" && listener.hostSource === "env" ? html`<span class="override-badge">environment override</span>` : null}
                </dd>
              </div>
              <div>
                <dt>Running bind port</dt>
                <dd>
                  ${listener === undefined ? html`<span class="muted">Unavailable</span>` : listener.kind === "socket" ? "Unix socket" : String(listener.port)}
                  ${listener?.kind === "tcp" && listener.portSource === "env" ? html`<span class="override-badge">environment override</span>` : null}
                </dd>
              </div>
              <div>
                <dt>Web/API dial target</dt>
                <dd>
                  ${config.effectiveConfig.sessiond?.url ?? "Unix socket"}
                  ${config.envOverrides.sessiondUrl === true ? html`<span class="override-badge">environment override</span>` : null}
                </dd>
              </div>
              <div>
                <dt>Listener status</dt>
                <dd>${listenerActivationLabel(listenerActivation)}</dd>
              </div>
            </dl>
            ${coherenceIssue === undefined ? null : html`<p class="listener-warning">${coherenceWarningMessage(coherenceIssue)}</p>`}
          </section>
          <form class="profile-form" aria-label="Pi-compatible agent profile" @submit=${(event: Event) => { void this.saveAgentProfile(event); }}>
            ${profileEditingSupported ? null : html`<div class="profile-support-message">${this.agentProfileSupport.message ?? "Pi-compatible agent profile editing is unavailable for this machine."}</div>`}
            <label class="field">
              <span class="field-heading">
                <span>Companion CLI command</span>
                ${agentCommandOverridden ? html`<span class="override-badge">environment override</span>` : null}
              </span>
              <input
                class="text-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                .value=${this.agentDraft.command}
                placeholder="pi"
                ?disabled=${this.loading || this.saving || !profileEditingSupported || agentCommandOverridden}
                @input=${(event: Event) => { this.updateAgentDraft({ command: inputValue(event) }); }}
              >
              <small>Set the Pi-compatible companion CLI used for doctor and update checks. The embedded session runtime remains PI WEBUI's bundled Pi SDK.</small>
            </label>
            <label class="field">
              <span class="field-heading">
                <span>Profile state directory</span>
                ${effectiveAgentDirOverridden ? html`<span class="override-badge">environment override</span>` : null}
              </span>
              <input
                class="text-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                .value=${this.agentDraft.dir}
                placeholder="~/.pi/agent or ~/agent-profiles/work"
                ?disabled=${this.loading || this.saving || !profileEditingSupported || agentDirLocked}
                @input=${(event: Event) => { this.updateAgentDraft({ dir: inputValue(event) }); }}
              >
              <small>Choose the Pi-compatible auth, models, settings, and sessions PI WEBUI reads. An alternate command and its required state directory are saved together.</small>
            </label>
            <footer class="form-actions">
              <button class="primary" type="submit" ?disabled=${this.loading || this.saving || !profileEditingSupported || (agentCommandOverridden && agentDirLocked)}>${this.saving ? "Saving…" : "Save agent profile"}</button>
            </footer>
          </form>
          <div class="field">
            <span class="field-heading">
              <span>Allow agents to start sessions</span>
              ${spawnOverridden ? html`<span class="override-badge">environment override</span>` : null}
            </span>
            <label class="toggle">
              <input
                type="checkbox"
                .checked=${effectiveSpawn}
                ?disabled=${this.loading || this.saving || spawnOverridden}
                @change=${(event: Event) => { void this.toggleSpawnSessions(event); }}
              >
              <span>Enable the <code>spawn_session</code> tool</span>
            </label>
            <small>When enabled, LLMs can start new sessions, constrained to a workspace (any worktree) of the same registered project so every spawned session stays visible here. On by default.</small>
          </div>
          <div class="field">
            <span class="field-heading">
              <span>Allow agents to start tracked subsessions</span>
              ${subsessionsOverridden ? html`<span class="override-badge">environment override</span>` : null}
            </span>
            <label class="toggle">
              <input
                type="checkbox"
                .checked=${effectiveSubsessions}
                ?disabled=${this.loading || this.saving || subsessionsOverridden || !effectiveSpawn}
                @change=${(event: Event) => { void this.toggleSubsessions(event); }}
              >
              <span>Enable the <code>spawn_subsession</code> tools</span>
            </label>
            <small>When enabled, agents can start child sessions they stay attached to (<code>spawn_subsession</code>, <code>list_subsessions</code>, <code>check_subsession</code>, <code>read_subsession</code>) and are notified when a child finishes. Requires "Allow agents to start sessions". On by default.</small>
          </div>
          <section class="effective-card" aria-label="Desired and active session daemon configuration summary">
            <h3>Desired after environment overrides</h3>
            <dl>
              <div><dt>Desired command</dt><dd>${effectiveAgent?.command ?? html`<span class="muted">Unavailable</span>`}</dd></div>
              <div><dt>Desired state</dt><dd>${effectiveAgent?.dir ?? html`<span class="muted">Unavailable</span>`}</dd></div>
              <div><dt>Active command</dt><dd>${this.activeAgentProfile?.command ?? html`<span class="muted">Unavailable</span>`}</dd></div>
              <div><dt>Active state</dt><dd>${this.activeAgentProfile?.dir ?? html`<span class="muted">Unavailable</span>`}</dd></div>
              <div><dt>Profile status</dt><dd>${profileActivationLabel(profileActivation)}</dd></div>
              <div><dt>Spawn sessions</dt><dd>${effectiveSpawn ? "Enabled" : html`<span class="muted">Disabled</span>`}</dd></div>
              <div><dt>Subsessions</dt><dd>${effectiveSubsessions ? "Enabled" : html`<span class="muted">Disabled</span>`}</dd></div>
            </dl>
          </section>
        `}
      </settings-panel-frame>
    `;
  }

  private panelNotices(config: PiWebUiConfigResponse | undefined): readonly SettingsNotice[] {
    return sessiondPanelNotices(config, {
      error: [this.namingLocalError, this.agentLocalError, this.error].filter((message) => message !== "").join("\n"),
      savedMessage: this.savedMessage,
      activeProfile: this.activeAgentProfile,
      targetLabel: this.targetLabel,
      profileEditingSupported: this.agentProfileSupport.state === "supported",
    });
  }

  private renderUnavailableConfigState(): TemplateResult {
    return html`<div class="loading-card">${this.loading ? "Loading configuration…" : "Configuration is unavailable. Reload to try again."}</div>`;
  }

  private async saveAgentProfile(event: Event): Promise<void> {
    event.preventDefault();
    this.agentLocalError = "";
    try {
      await this.onSave?.(agentProfileConfigPatchFromDraft(this.agentDraft));
    } catch (error) {
      this.agentLocalError = errorMessage(error);
    }
  }

  private updateAgentDraft(patch: Partial<AgentProfileConfigDraft>): void {
    this.agentDraft = { ...this.agentDraft, ...patch };
    this.agentDraftDirty = true;
    this.agentLocalError = "";
  }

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

  private async toggleSpawnSessions(event: Event): Promise<void> {
    const enabled = event.target instanceof HTMLInputElement && event.target.checked;
    await this.onSave?.(spawnSessionsConfigPatch(enabled));
  }

  private async toggleSubsessions(event: Event): Promise<void> {
    const enabled = event.target instanceof HTMLInputElement && event.target.checked;
    await this.onSave?.(subsessionsConfigPatch(enabled));
  }

  static override styles = css`
    :host { display: block; }
    h3 { margin: 0; font-size: 13px; line-height: 1.3; }
    button, input, textarea { font: inherit; }
    button { border: 1px solid var(--pi-border); border-radius: 8px; background: var(--pi-surface); color: var(--pi-text); padding: 7px 9px; cursor: pointer; }
    button:disabled { opacity: .55; cursor: not-allowed; }
    .loading-card, .config-path-card, .effective-card, .listener-card, .profile-support-message { border: 1px solid var(--pi-border); border-radius: 10px; background: var(--pi-surface); padding: 12px; }
    .loading-card { color: var(--pi-muted); }
    .config-path-card { display: grid; gap: 5px; }
    .profile-form { display: grid; gap: 14px; }
    .naming-form { display: grid; gap: 14px; padding: 12px; border-radius: 10px; border: 1px solid var(--pi-border); background: var(--pi-surface); min-width: 0; }
    .naming-form p { margin: 0; line-height: 1.45; color: var(--pi-muted); }
    .naming-form textarea { resize: vertical; }
    .profile-support-message { color: var(--pi-muted); line-height: 1.45; }
    .form-actions { display: flex; justify-content: flex-end; }
    .primary { border-color: var(--pi-accent); background: var(--pi-accent); color: var(--pi-accent-contrast); }
    .config-path-card span, .field-heading, dt { color: var(--pi-muted); font-size: 12px; font-weight: 700; text-transform: uppercase; }
    code { border: 1px solid var(--pi-border-muted); border-radius: 5px; background: var(--pi-bg); padding: 1px 4px; color: var(--pi-text); font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
    .field { display: grid; gap: 7px; }
    .field small { color: var(--pi-muted); line-height: 1.45; }
    .field-heading { display: flex; align-items: center; gap: 8px; }
    .toggle { display: flex; align-items: center; gap: 9px; cursor: pointer; }
    .toggle input { width: 16px; height: 16px; }
    .text-input {
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      border: 1px solid var(--pi-border);
      border-radius: 8px;
      background: var(--pi-bg);
      color: var(--pi-text);
      padding: 8px 9px;
      outline: none;
      font: var(--pi-control-font-size, 16px) var(--pi-control-monospace-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    }
    .text-input:focus { border-color: var(--pi-accent); box-shadow: 0 0 0 1px var(--pi-accent-border); }
    .text-input:disabled { opacity: .55; cursor: not-allowed; }
    .toggle input:disabled { cursor: not-allowed; }
    .override-badge { border: 1px solid var(--pi-warning-border); border-radius: 999px; color: var(--pi-warning); background: var(--pi-warning-surface); padding: 2px 7px; font-size: 11px; font-weight: 600; text-transform: none; }
    .effective-card { display: grid; gap: 10px; }
    .effective-card dl { display: grid; gap: 8px; margin: 0; }
    .effective-card dl > div { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 12px; align-items: baseline; }
    .listener-card { display: grid; gap: 10px; }
    .listener-card dl { display: grid; gap: 8px; margin: 0; }
    .listener-card dl > div { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 12px; align-items: baseline; }
    .listener-warning { margin: 0; color: var(--pi-warning); line-height: 1.45; }
    dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
    .muted { color: var(--pi-muted); }

    @media (max-width: 760px) {
      .effective-card dl > div, .listener-card dl > div { grid-template-columns: minmax(0, 1fr); gap: 3px; }
    }
  `;
}

function listenerActivationLabel(state: SessiondActivationState): string | undefined {
  if (state === "active") return "✓ daemon in sync";
  if (state === "overridden") return "⚠ one or more listener values come from the environment, so the config file cannot take full effect until the environment changes";
  if (state === "restart-required") return "⚠ restart required";
  return undefined;
}

function profileActivationLabel(state: ReturnType<typeof agentProfileActivationState>): string | TemplateResult {
  if (state === "active") return "Active";
  if (state === "restart-required") return "Restart required";
  return html`<span class="muted">Unavailable</span>`;
}

function inputValue(event: Event): string {
  return event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement ? event.target.value : "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function sessiondDescription(targetLabel: string): string {
  return `Configure the Pi-compatible agent profile, session tools, and automatic session naming for ${targetLabel}. Profile, session tool, and listener changes keep their existing restart requirements. Automatic naming changes apply to new title attempts without restarting the session daemon.`;
}

export interface SessiondPanelNoticeContext {
  readonly error: string;
  readonly savedMessage: string;
  readonly activeProfile: ActiveAgentProfileDescriptor | undefined;
  readonly targetLabel: string;
  readonly profileEditingSupported: boolean;
}

/**
 * Compute the session-daemon panel's notice stack (error, saved, and
 * profile-activation guidance) as a pure, publicly testable seam so tests assert
 * the dynamic notice logic and ordering here instead of scraping rendered
 * `TemplateResult` internals.
 */
export function sessiondPanelNotices(
  config: PiWebUiConfigResponse | undefined,
  context: SessiondPanelNoticeContext,
): readonly SettingsNotice[] {
  const notices: SettingsNotice[] = [];
  if (context.error !== "") notices.push({ type: "error", content: context.error });
  if (context.savedMessage !== "") notices.push({ type: "success", content: context.savedMessage });
  const activation = agentProfileActivationState(config, context.activeProfile);
  if (activation === "restart-required") {
    notices.push({
      type: "warning",
      title: `Pi-compatible agent profile restart required on ${context.targetLabel}`,
      content: html`The desired profile differs from the active session-daemon profile. Run <code>pi-webui restart</code> on that machine (or restart its session daemon service) to apply the command and state directory together.`,
    });
  } else if (config !== undefined && activation === "unavailable" && context.profileEditingSupported) {
    notices.push({
      type: "info",
      title: `Active Pi-compatible agent profile unavailable on ${context.targetLabel}`,
      content: "PI WEBUI cannot compare the desired profile with the running session daemon. Reload after the daemon is available.",
    });
  }
  return notices;
}
