import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { ACTIVITY_RAIL_DESKTOP_MEDIA_QUERY } from "../appShell/appShellController";
import type { NotificationPresentation } from "../notificationPresentation";
import { notificationInboxTotalCount } from "../sessionNotifications";
import { DEFAULT_RAIL_ORDER, type ReorderableRailItem } from "../activityRailOrder";
import type { ActivityRailDisplayItem } from "../plugins/activityRail";
import type { QualifiedContributionId } from "../plugins/types";

const REORDERABLE_IDS: readonly string[] = ["terminal", "git-update-manager", "theme", "system-prompt", "history", "info"];

function isReorderableItem(value: string): value is ReorderableRailItem {
  return REORDERABLE_IDS.includes(value);
}

function isActivityRailButtonTarget(value: EventTarget | null): value is HTMLElement {
  return typeof HTMLElement !== "undefined" && value instanceof HTMLElement;
}

@customElement("activity-rail")
export class ActivityRail extends LitElement {
  @property({ attribute: false }) onOpenTerminal?: () => void;
  @property({ attribute: false }) onOpenGitUpdateManager?: () => void;
  @property({ attribute: false }) onOpenTheme?: () => void;
  @property({ attribute: false }) onOpenSystemPrompt?: () => void;
  @property({ attribute: false }) onOpenHistory?: () => void;
  @property({ attribute: false }) onOpenInfo?: () => void;
  @property({ attribute: false }) onOpenSettings?: () => void;
  @property({ type: Number }) terminalCount = 0;
  @property({ type: Number }) gitUpdateManagerCount = 0;
  @property({ type: Boolean }) systemPromptEnabled = false;
  @property({ type: Boolean }) historyEnabled = false;
  @property({ attribute: false }) railOrder: ReorderableRailItem[] = [...DEFAULT_RAIL_ORDER];
  @property({ attribute: false }) onRailOrderChange?: (order: ReorderableRailItem[]) => void;
  @property({ attribute: false }) pluginItems: readonly ActivityRailDisplayItem[] = [];
  @property({ attribute: false }) onOpenPluginActivity?: (id: QualifiedContributionId, source: HTMLElement) => void;
  @property({ type: Boolean }) compactOpen = false;
  @property({ attribute: false }) onCloseCompact?: () => void;
  @property({ attribute: false }) onReload?: () => void;
  @property({ type: Boolean }) showReload = false;
  @property({ attribute: false }) notificationPresentation: NotificationPresentation = { kind: "ineligible" };
  @property() notificationSessionTitle = "Selected session";
  @property({ type: Boolean }) notificationSurfaceOpen = false;
  @property({ attribute: false }) notificationSurface?: HTMLElement;
  @property({ attribute: false }) onToggleNotifications?: (source: HTMLButtonElement, event: MouseEvent) => void;
  @property({ attribute: false }) onCompactDialogChange?: (dialog: HTMLElement | undefined) => void;

  private desktopMedia: MediaQueryList | undefined;
  private dragItem: ReorderableRailItem | undefined;

  constructor() {
    super();
    if (typeof window !== "undefined" && "matchMedia" in window) {
      this.desktopMedia = window.matchMedia(ACTIVITY_RAIL_DESKTOP_MEDIA_QUERY);
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.desktopMedia?.addEventListener("change", this.onDesktopMediaChange);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.desktopMedia?.removeEventListener("change", this.onDesktopMediaChange);
  }

  protected override updated(changed: PropertyValues<this>): void {
    const dialog = this.renderRoot.querySelector<HTMLElement>(".compact-rail-dialog");
    this.onCompactDialogChange?.(dialog?.isConnected === true ? dialog : undefined);
    const surface = this.notificationSurface?.isConnected === true ? [this.notificationSurface] : null;
    const button = this.renderRoot.querySelector<HTMLButtonElement>("button.notifications-button");
    if (button !== null && button.ariaControlsElements !== surface) button.ariaControlsElements = surface;
    if (!changed.has("compactOpen") || !this.compactOpen || this.isDesktopRailLayout()) return;
    this.renderRoot.querySelector<HTMLButtonElement>(".compact-rail-close")?.focus();
  }

  private onDesktopMediaChange = (event: MediaQueryListEvent): void => {
    if (event.matches && this.compactOpen) this.onCloseCompact?.();
    this.requestUpdate();
  };

  private isDesktopRailLayout(): boolean {
    return this.desktopMedia?.matches ?? true;
  }

  // -- Click handlers --

  private closeCompactBeforeAction(): void {
    if (!this.isDesktopRailLayout()) this.onCloseCompact?.();
  }

  private invokeCoreAction(action: (() => void) | undefined): void {
    this.closeCompactBeforeAction();
    action?.();
  }

  private readonly openTerminal = (): void => { this.invokeCoreAction(this.onOpenTerminal); };
  private readonly openGitUpdateManager = (): void => { this.invokeCoreAction(this.onOpenGitUpdateManager); };
  private readonly openTheme = (): void => { this.invokeCoreAction(this.onOpenTheme); };
  private readonly openSystemPrompt = (): void => { this.invokeCoreAction(this.onOpenSystemPrompt); };
  private readonly openHistory = (): void => { this.invokeCoreAction(this.onOpenHistory); };
  private readonly openInfo = (): void => { this.invokeCoreAction(this.onOpenInfo); };
  private readonly openSettings = (): void => { this.invokeCoreAction(this.onOpenSettings); };
  private readonly reloadApp = (): void => { this.invokeCoreAction(this.onReload); };
  private readonly toggleNotifications = (event: MouseEvent): void => {
    const source = event.currentTarget;
    if (typeof HTMLButtonElement === "undefined" || !(source instanceof HTMLButtonElement) || source.disabled) return;
    this.onToggleNotifications?.(source, event);
  };

  private notificationAccessibleName(): string {
    const presentation = this.notificationPresentation;
    const state = presentation.kind === "fresh"
      ? `${String(notificationInboxTotalCount(presentation.view))} notifications`
      : presentation.kind === "ineligible"
        ? "unavailable for this session"
        : presentation.kind === "offline"
          ? "unavailable while the machine is offline"
          : presentation.kind === "unsupported"
            ? "unsupported by this runtime"
            : presentation.kind === "capability-unavailable"
              ? "notification support unavailable"
              : presentation.kind === "loading"
                ? "notifications loading"
                : "notifications unavailable";
    return `${this.notificationSessionTitle}: ${state}. ${this.notificationSurfaceOpen ? "Close notifications" : "Open notifications"}`;
  }

  private renderNotificationButton(): TemplateResult {
    const presentation = this.notificationPresentation;
    const count = presentation.kind === "fresh" ? notificationInboxTotalCount(presentation.view) : undefined;
    const label = this.notificationAccessibleName();
    return html`
      <button type="button" class="icon-button notifications-button" title=${label} aria-label=${label} aria-expanded=${String(this.notificationSurfaceOpen)} ?disabled=${presentation.kind === "ineligible"} @click=${this.toggleNotifications}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path>
          <path d="M10 21h4"></path>
        </svg>
        ${count === undefined || count === 0 ? nothing : html`<span class="rail-badge" aria-hidden="true">${count > 99 ? "99+" : String(count)}</span>`}
      </button>
    `;
  }

  private readonly openPluginActivity = (id: QualifiedContributionId, source: EventTarget | null): void => {
    this.closeCompactBeforeAction();
    if (!isActivityRailButtonTarget(source)) return;
    this.onOpenPluginActivity?.(id, source);
  };

  private readonly closeCompact = (): void => {
    this.onCloseCompact?.();
  };

  private readonly handleCompactBackdropMouseDown = (event: MouseEvent): void => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this.closeCompact();
  };

  private readonly handleCompactKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.closeCompact();
  };

  // -- Drag-and-drop (reorderable items only) --

  private readonly onDragStart = (item: ReorderableRailItem, event: DragEvent): void => {
    this.dragItem = item;
    if (event.dataTransfer !== null) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", item);
    }
    requestAnimationFrame(() => {
      const el = this.renderRoot.querySelector(`[data-rail-item="${item}"]`);
      el?.classList.add("dragging");
    });
  };

  private readonly onDragEnd = (item: ReorderableRailItem): void => {
    this.dragItem = undefined;
    const el = this.renderRoot.querySelector(`[data-rail-item="${item}"]`);
    el?.classList.remove("dragging");
    this.renderRoot.querySelectorAll(".drag-over").forEach((el) => { el.classList.remove("drag-over"); });
  };

  private readonly onRailDragOver = (event: DragEvent): void => {
    event.preventDefault();
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "move";
    if (this.dragItem === undefined) return;

    const target = this.resolveDragTarget(event.target);
    this.renderRoot.querySelectorAll(".drag-over").forEach((el) => { el.classList.remove("drag-over"); });
    if (target !== null && target.dataset["railItem"] !== this.dragItem) {
      target.classList.add("drag-over");
    }
  };

  private readonly onRailDrop = (event: DragEvent): void => {
    event.preventDefault();
    this.renderRoot.querySelectorAll(".drag-over").forEach((el) => { el.classList.remove("drag-over"); });

    if (this.dragItem === undefined) return;
    const target = this.resolveDragTarget(event.target);
    if (target === null || target.dataset["railItem"] === this.dragItem) {
      this.dragItem = undefined;
      return;
    }

    const targetId = target.dataset["railItem"];
    if (targetId === undefined || !isReorderableItem(targetId)) {
      this.dragItem = undefined;
      return;
    }

    const current = [...this.railOrder];
    const fromIndex = current.indexOf(this.dragItem);
    const toIndex = current.indexOf(targetId);
    if (fromIndex === -1 || toIndex === -1) {
      this.dragItem = undefined;
      return;
    }

    current.splice(fromIndex, 1);
    current.splice(toIndex, 0, this.dragItem);
    this.railOrder = current;
    this.onRailOrderChange?.(current);
    this.dragItem = undefined;
  };

  private resolveDragTarget(target: EventTarget | null): HTMLElement | null {
    if (target === null || !(target instanceof HTMLElement)) return null;
    const el = target.closest("[data-rail-item]");
    return el instanceof HTMLElement ? el : null;
  }

  // -- Button rendering --

  /** Returns drag attributes for reorderable items only (settings is fixed). */
  private dndProps(item: ReorderableRailItem) {
    return {
      draggable: "true",
      "data-rail-item": item,
    };
  }

  private renderReorderableButton(item: ReorderableRailItem): TemplateResult {
    switch (item) {
      case "terminal": return this.renderTerminalButton();
      case "git-update-manager": return this.renderGitUpdateManagerButton();
      case "theme": return this.renderThemeButton();
      case "system-prompt": return this.renderSystemPromptButton();
      case "history": return this.renderHistoryButton();
      case "info": return this.renderInfoButton();
    }
  }

  private renderTerminalButton(): TemplateResult {
    const p = this.dndProps("terminal");
    const badge = this.terminalCount > 0 ? this.terminalCount : undefined;
    const badgeLabel = badge === undefined ? "" : `${String(badge)} active terminal${badge === 1 ? "" : "s"}`;
    return html`
      <button
        type="button"
        class="icon-button terminal-button"
        title="Terminal"
        aria-label=${`Open terminal${badgeLabel === "" ? "" : `, ${badgeLabel}`}`}
        @click=${this.openTerminal}
        draggable=${p.draggable}
        data-rail-item=${p["data-rail-item"]}
        @dragstart=${(event: DragEvent) => { this.onDragStart("terminal", event); }}
        @dragend=${() => { this.onDragEnd("terminal"); }}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <rect x="3" y="5" width="18" height="14" rx="2"/>
          <path d="m7 10 3 3-3 3"/>
          <path d="M12 16h5"/>
        </svg>
        ${badge === undefined ? nothing : html`<span class="rail-badge" aria-hidden="true">${badge}</span>`}
      </button>
    `;
  }

  private renderGitUpdateManagerButton(): TemplateResult {
    const p = this.dndProps("git-update-manager");
    const badge = this.gitUpdateManagerCount > 0 ? this.gitUpdateManagerCount : undefined;
    const badgeLabel = badge === undefined ? "" : `${String(badge)} changed file${badge === 1 ? "" : "s"}`;
    return html`
      <button
        type="button"
        class="icon-button git-update-manager-button"
        title="Git Update Manager"
        aria-label=${`Open Git Update Manager${badgeLabel === "" ? "" : `, ${badgeLabel}`}`}
        @click=${this.openGitUpdateManager}
        draggable=${p.draggable}
        data-rail-item=${p["data-rail-item"]}
        @dragstart=${(event: DragEvent) => { this.onDragStart("git-update-manager", event); }}
        @dragend=${() => { this.onDragEnd("git-update-manager"); }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <circle cx="6" cy="5" r="2"/>
          <circle cx="18" cy="7" r="2"/>
          <circle cx="18" cy="19" r="2"/>
          <path d="M6 7v8a4 4 0 0 0 4 4h6"/>
          <path d="M10 5h6"/>
        </svg>
        ${badge === undefined ? nothing : html`<span class="rail-badge" aria-hidden="true">${badge}</span>`}
      </button>
    `;
  }

  private renderThemeButton(): TemplateResult {
    const p = this.dndProps("theme");
    return html`
      <button
        type="button"
        class="icon-button theme-button"
        title="Theme"
        aria-label="Open theme picker"
        @click=${this.openTheme}
        draggable=${p.draggable}
        data-rail-item=${p["data-rail-item"]}
        @dragstart=${(event: DragEvent) => { this.onDragStart("theme", event); }}
        @dragend=${() => { this.onDragEnd("theme"); }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5Z"/>
        </svg>
      </button>
    `;
  }

  private renderSystemPromptButton(): TemplateResult {
    const p = this.dndProps("system-prompt");
    return html`
      <button
        type="button"
        class="icon-button system-prompt-button"
        title="System prompt"
        aria-label="Open system prompt"
        ?disabled=${!this.systemPromptEnabled}
        @click=${this.openSystemPrompt}
        draggable=${p.draggable}
        data-rail-item=${p["data-rail-item"]}
        @dragstart=${(event: DragEvent) => { this.onDragStart("system-prompt", event); }}
        @dragend=${() => { this.onDragEnd("system-prompt"); }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
          <line x1="8" y1="13" x2="16" y2="13"/>
          <line x1="8" y1="17" x2="13" y2="17"/>
        </svg>
      </button>
    `;
  }

  private renderHistoryButton(): TemplateResult {
    const p = this.dndProps("history");
    return html`
      <button
        type="button"
        class="icon-button history-button"
        title="Full history"
        aria-label="Open full history"
        ?disabled=${!this.historyEnabled}
        @click=${this.openHistory}
        draggable=${p.draggable}
        data-rail-item=${p["data-rail-item"]}
        @dragstart=${(event: DragEvent) => { this.onDragStart("history", event); }}
        @dragend=${() => { this.onDragEnd("history"); }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>
          <path d="M3 3v5h5"/>
          <path d="M12 7v5l3 2"/>
        </svg>
      </button>
    `;
  }

  private renderInfoButton(): TemplateResult {
    const p = this.dndProps("info");
    return html`
      <button
        type="button"
        class="icon-button info-button"
        title="System Info"
        aria-label="Open system info"
        @click=${this.openInfo}
        draggable=${p.draggable}
        data-rail-item=${p["data-rail-item"]}
        @dragstart=${(event: DragEvent) => { this.onDragStart("info", event); }}
        @dragend=${() => { this.onDragEnd("info"); }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <rect x="2" y="3" width="20" height="14" rx="2"/>
          <path d="M8 21h8"/>
          <path d="M12 17v4"/>
        </svg>
      </button>
    `;
  }

  private renderReloadButton(): TemplateResult {
    return html`
      <button
        type="button"
        class="icon-button rail-reload-button"
        title="Full page reload"
        aria-label="Full page reload"
        @click=${this.reloadApp}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="M20 6v5h-5"/>
          <path d="M4 18v-5h5"/>
          <path d="M18.2 9A7 7 0 0 0 6.1 6.8L4 9"/>
          <path d="M5.8 15a7 7 0 0 0 12.1 2.2L20 15"/>
        </svg>
      </button>
    `;
  }

  focusSettingsButton(): void {
    this.renderRoot.querySelector<HTMLButtonElement>(".settings-button")?.focus();
  }

  private renderSettingsButton(): TemplateResult {
    return html`
      <button
        type="button"
        class="icon-button settings-button"
        title="Settings"
        aria-label="Open settings"
        @click=${this.openSettings}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
      </button>
    `;
  }

  private pluginAriaLabel(item: ActivityRailDisplayItem): string {
    if (item.badge === undefined) return item.title;
    const accessibleBadgeLabel = item.badgeLabel?.trim();
    const badge = accessibleBadgeLabel !== undefined && accessibleBadgeLabel.length > 0
      ? accessibleBadgeLabel
      : typeof item.badge === "string" || typeof item.badge === "number" ? String(item.badge).trim() : "";
    return badge === "" ? item.title : `${item.title}, ${badge}`;
  }

  private renderPluginButton(item: ActivityRailDisplayItem): TemplateResult {
    return html`
      <button
        type="button"
        class="icon-button plugin-rail-button"
        title=${item.title}
        aria-label=${this.pluginAriaLabel(item)}
        @click=${(event: MouseEvent) => { this.openPluginActivity(item.id, event.currentTarget); }}
      >
        <span class="plugin-rail-icon" aria-hidden="true">${item.icon}</span>
        ${item.badge === undefined ? nothing : html`<span class="rail-badge" aria-hidden="true">${item.badge}</span>`}
      </button>
    `;
  }

  private renderRailContents(): TemplateResult {
    const order = this.railOrder.length === 0 ? [...DEFAULT_RAIL_ORDER] : this.railOrder;
    return html`
      ${order.map((item) => this.renderReorderableButton(item))}
      ${this.pluginItems.length === 0 ? nothing : html`
        <div class="rail-plugin-separator" role="separator"></div>
        ${this.pluginItems.map((item) => this.renderPluginButton(item))}
      `}
      <div class="rail-spacer"></div>
      ${this.showReload ? this.renderReloadButton() : nothing}
      ${this.renderNotificationButton()}
      ${this.renderSettingsButton()}
    `;
  }

  private renderCompactCloseButton(): TemplateResult {
    return html`
      <button
        type="button"
        class="icon-button compact-rail-close"
        title="Close activity rail"
        aria-label="Close activity rail"
        @click=${this.closeCompact}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <path d="m6 6 12 12M18 6 6 18"/>
        </svg>
      </button>
    `;
  }

  private renderRailNavigation(prefix?: TemplateResult): TemplateResult {
    return html`
      <nav
        class="rail"
        aria-label="Activity rail"
        @dragover=${this.onRailDragOver}
        @drop=${this.onRailDrop}
      >
        ${prefix ?? nothing}
        ${this.renderRailContents()}
      </nav>
    `;
  }

  override render() {
    if (this.isDesktopRailLayout()) return this.renderRailNavigation();
    if (!this.compactOpen) return html``;

    return html`
      <div class="compact-rail-backdrop" @mousedown=${this.handleCompactBackdropMouseDown}>
        <section
          class="compact-rail-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Activity rail"
          tabindex="-1"
          @keydown=${this.handleCompactKeyDown}
        >
          ${this.renderRailNavigation(this.renderCompactCloseButton())}
        </section>
      </div>
    `;
  }

  static override styles = css`
    :host {
      display: block;
      flex: 0 0 auto;
      min-height: 0;
    }
    .rail {
      display: flex;
      flex-direction: column;
      align-items: center;
      width: 44px;
      height: 100%;
      border-right: 1px solid var(--pi-border);
      background: var(--pi-bg);
      gap: 8px;
      padding-top: 12px;
      box-sizing: border-box;
    }
    .icon-button {
      position: relative;
      display: grid;
      place-items: center;
      width: 34px;
      height: 34px;
      padding: 0;
      border: 1px solid var(--pi-border);
      border-radius: 8px;
      background: var(--pi-surface);
      color: var(--pi-muted);
      cursor: pointer;
      transition: opacity 0.15s ease, box-shadow 0.15s ease;
    }
    .plugin-rail-button { border-radius: 50%; }
    .plugin-rail-icon { display: grid; place-items: center; width: 20px; height: 20px; }
    .plugin-rail-icon > svg { width: 20px; height: 20px; }
    .rail-badge {
      position: absolute;
      top: -3px;
      right: -3px;
      display: inline-block;
      min-width: 14px;
      border: 1px solid var(--pi-success-border);
      border-radius: 999px;
      background: var(--pi-success-surface);
      color: var(--pi-success);
      padding: 0 5px;
      font-size: 11px;
      line-height: 16px;
      text-align: center;
      pointer-events: none;
    }
    .rail-badge:has(.activity-rail-availability-dot) {
      min-width: 0;
      width: 8px;
      height: 8px;
      border: 0;
      border-radius: 50%;
      background: transparent;
      padding: 0;
      font-size: 0;
      line-height: 0;
    }
    .activity-rail-availability-dot {
      display: block;
      width: 8px;
      height: 8px;
      box-sizing: border-box;
      border: 1px solid var(--pi-accent);
      border-radius: 50%;
      background: var(--pi-success-surface);
    }
    .icon-button:not(:disabled):hover {
      background: var(--pi-surface-hover);
      color: var(--pi-text);
    }
    .icon-button:disabled { color: var(--pi-dim); cursor: default; opacity: .6; }
    .icon-button:focus-visible {
      outline: 2px solid var(--pi-accent);
      outline-offset: 2px;
    }
    .icon-button.dragging { opacity: 0.4; }
    .icon-button.drag-over {
      box-shadow: 0 -2px 0 0 var(--pi-accent);
    }
    .rail-spacer { flex: 1 1 auto; min-height: 0; }
    .rail-plugin-separator { width: 24px; border-top: 1px solid var(--pi-border); margin: 2px 0; }
    .settings-button { margin-bottom: 12px; }
    .compact-rail-backdrop { position: fixed; inset: 0; z-index: 60; display: flex; align-items: stretch; background: var(--pi-overlay); }
    .compact-rail-dialog { height: 100%; }
    .compact-rail-dialog .rail { box-shadow: 8px 0 24px var(--pi-shadow); }
    .compact-rail-close { margin-bottom: 2px; }
  `;
}
