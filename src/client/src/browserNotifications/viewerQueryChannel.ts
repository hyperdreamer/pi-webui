import {
  browserCompletionIdentity,
  type BrowserAlertSessionIdentity,
  type BrowserCompletionIdentity,
} from "./completionCandidates";

export const VIEWER_REPLY_WINDOW_MS = 250;

const CHANNEL_PREFIX = "pi-webui:browser-notifications:";

export interface BrowserNotificationViewerQuery {
  readonly kind: "viewer-query";
  readonly queryId: string;
  readonly identity: string;
}

export interface BrowserNotificationViewerReply {
  readonly kind: "viewer-reply";
  readonly queryId: string;
  readonly viewing: true;
}

export interface BrowserNotificationPreferenceChanged {
  readonly kind: "preference-changed";
  readonly enabled: boolean;
}

export type BrowserNotificationChannelMessage =
  | BrowserNotificationViewerQuery
  | BrowserNotificationViewerReply
  | BrowserNotificationPreferenceChanged;

export interface BrowserNotificationBroadcastChannel {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface BrowserNotificationClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(handle: number): void;
}

export type BrowserNotificationViewerResult = "viewing" | "not-viewing" | "cancelled";

export interface BrowserNotificationViewerChannel {
  readonly availability: "available" | "unavailable";
  query(identity: BrowserCompletionIdentity, signal: AbortSignal): Promise<BrowserNotificationViewerResult>;
  setClosing(closing: boolean): void;
  publishPreferenceChanged(enabled: boolean): void;
  close(): void;
}

export interface BrowserNotificationViewerChannelOptions {
  readonly origin: string;
  readonly createBroadcastChannel:
    (name: string) => BrowserNotificationBroadcastChannel | undefined;
  readonly clock: BrowserNotificationClock;
  readonly createQueryId: () => string;
  readonly isViewing: (identity: BrowserAlertSessionIdentity) => boolean;
  readonly onPreferenceChanged: () => void;
}

interface PendingQuery {
  readonly resolve: (result: BrowserNotificationViewerResult) => void;
  readonly signal: AbortSignal;
  readonly abortListener: () => void;
  publishedAt: number;
  timer: number;
}

interface DecodedViewerQuery {
  readonly queryId: string;
  readonly identity: BrowserCompletionIdentity;
}

export function browserNotificationChannelName(origin: string): string {
  return `${CHANNEL_PREFIX}${origin}`;
}

export function createBrowserNotificationViewerChannel(
  options: BrowserNotificationViewerChannelOptions,
): BrowserNotificationViewerChannel {
  return new BrowserNotificationViewerChannelImpl(options);
}

class BrowserNotificationViewerChannelImpl implements BrowserNotificationViewerChannel {
  private channel: BrowserNotificationBroadcastChannel | undefined;
  private available = false;
  private closing = false;
  private closed = false;
  private readonly pending = new Map<string, PendingQuery>();

  constructor(private readonly options: BrowserNotificationViewerChannelOptions) {
    try {
      const channel = options.createBroadcastChannel(browserNotificationChannelName(options.origin));
      if (channel === undefined) return;
      channel.onmessage = (event) => {
        this.handleMessage(event.data);
      };
      this.channel = channel;
      this.available = true;
    } catch {
      this.channel = undefined;
      this.available = false;
    }
  }

  get availability(): "available" | "unavailable" {
    return this.available ? "available" : "unavailable";
  }

  query(identity: BrowserCompletionIdentity, signal: AbortSignal): Promise<BrowserNotificationViewerResult> {
    if (signal.aborted) return Promise.resolve("cancelled");
    if (!this.closed && !this.closing && this.isViewing(identity)) return Promise.resolve("viewing");
    const channel = this.channel;
    if (this.closed || !this.available || channel === undefined) return Promise.resolve("not-viewing");

    const queryId = this.createUniqueQueryId();
    if (queryId === undefined) {
      this.markUnavailable();
      return Promise.resolve("not-viewing");
    }

    return new Promise<BrowserNotificationViewerResult>((resolve) => {
      const abortListener = (): void => {
        this.settle(queryId, "cancelled");
      };
      const pending: PendingQuery = {
        resolve,
        signal,
        abortListener,
        publishedAt: 0,
        timer: 0,
      };
      this.pending.set(queryId, pending);
      signal.addEventListener("abort", abortListener, { once: true });

      try {
        channel.postMessage({
          kind: "viewer-query",
          queryId,
          identity: browserCompletionIdentity(identity),
        } satisfies BrowserNotificationViewerQuery);
        const activePending = this.pending.get(queryId);
        if (activePending === undefined) return;
        activePending.publishedAt = this.options.clock.now();
        activePending.timer = this.options.clock.setTimeout(() => {
          this.handleDeadline(queryId);
        }, VIEWER_REPLY_WINDOW_MS);
      } catch {
        this.markUnavailable();
      }
    });
  }

  setClosing(closing: boolean): void {
    if (this.closed) return;
    this.closing = closing;
    if (closing) this.cancelPending();
  }

  publishPreferenceChanged(enabled: boolean): void {
    if (this.closed || this.closing || !this.available || this.channel === undefined) return;
    const channel = this.channel;
    try {
      channel.postMessage({ kind: "preference-changed", enabled } satisfies BrowserNotificationPreferenceChanged);
    } catch {
      this.markUnavailable();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing = true;
    this.cancelPending();
    const channel = this.channel;
    this.channel = undefined;
    this.available = false;
    if (channel === undefined) return;
    channel.onmessage = null;
    try {
      channel.close();
    } catch {
      // Closing is terminal even if the browser boundary rejects the close call.
    }
  }

  private handleMessage(message: unknown): void {
    if (this.closed) return;
    const query = decodeViewerQuery(message);
    if (query !== undefined) {
      this.handleViewerQuery(query);
      return;
    }
    const reply = decodeViewerReply(message);
    if (reply !== undefined) {
      const pending = this.pending.get(reply.queryId);
      if (pending === undefined) return;
      if (this.options.clock.now() - pending.publishedAt >= VIEWER_REPLY_WINDOW_MS) {
        this.settle(reply.queryId, "not-viewing");
        return;
      }
      this.settle(reply.queryId, "viewing");
      return;
    }
    if (isPreferenceChanged(message)) {
      try {
        this.options.onPreferenceChanged();
      } catch {
        // Preference invalidation cannot make a channel message valid or authoritative.
      }
    }
  }

  private handleViewerQuery(query: DecodedViewerQuery): void {
    const channel = this.channel;
    if (this.closing || !this.available || channel === undefined) return;
    if (!this.isViewing(query.identity)) return;
    try {
      channel.postMessage({
        kind: "viewer-reply",
        queryId: query.queryId,
        viewing: true,
      } satisfies BrowserNotificationViewerReply);
    } catch {
      this.markUnavailable();
    }
  }

  private isViewing(identity: BrowserCompletionIdentity): boolean {
    try {
      return this.options.isViewing({
        machineId: identity.machineId,
        sessionId: identity.sessionId,
        workspacePath: identity.workspacePath,
      });
    } catch {
      return false;
    }
  }

  private createUniqueQueryId(): string | undefined {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      let queryId: string;
      try {
        queryId = this.options.createQueryId();
      } catch {
        return undefined;
      }
      if (typeof queryId === "string" && queryId.length > 0 && !this.pending.has(queryId)) return queryId;
    }
    return undefined;
  }

  private handleDeadline(queryId: string): void {
    const pending = this.pending.get(queryId);
    if (pending === undefined) return;
    const remaining = VIEWER_REPLY_WINDOW_MS - (this.options.clock.now() - pending.publishedAt);
    if (remaining > 0) {
      pending.timer = this.options.clock.setTimeout(() => {
        this.handleDeadline(queryId);
      }, remaining);
      return;
    }
    this.settle(queryId, "not-viewing");
  }

  private markUnavailable(): void {
    this.available = false;
    this.cancelPending("not-viewing");
  }

  private cancelPending(result: BrowserNotificationViewerResult = "cancelled"): void {
    for (const queryId of [...this.pending.keys()]) this.settle(queryId, result);
  }

  private settle(queryId: string, result: BrowserNotificationViewerResult): void {
    const pending = this.pending.get(queryId);
    if (pending === undefined) return;
    this.pending.delete(queryId);
    this.options.clock.clearTimeout(pending.timer);
    pending.signal.removeEventListener("abort", pending.abortListener);
    pending.resolve(result);
  }
}

function decodeViewerQuery(value: unknown): DecodedViewerQuery | undefined {
  if (!hasExactKeys(value, ["kind", "queryId", "identity"])) return undefined;
  if (value["kind"] !== "viewer-query" || !isNonemptyString(value["queryId"]) || typeof value["identity"] !== "string") {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value["identity"]);
  } catch {
    return undefined;
  }
  if (!isUnknownArray(parsed) || parsed.length !== 5) return undefined;
  const machineId = parsed[0];
  const catalogId = parsed[1];
  const sessionId = parsed[2];
  const workspacePath = parsed[3];
  const completionOrder = parsed[4];
  if (
    !isNonemptyString(machineId)
    || !isNonemptyString(catalogId)
    || !isNonemptyString(sessionId)
    || !isNonemptyString(workspacePath)
    || typeof completionOrder !== "number"
    || !Number.isSafeInteger(completionOrder)
    || completionOrder <= 0
    || JSON.stringify(parsed) !== value["identity"]
  ) {
    return undefined;
  }
  return {
    queryId: value["queryId"],
    identity: { machineId, catalogId, sessionId, workspacePath, completionOrder },
  };
}

function decodeViewerReply(value: unknown): BrowserNotificationViewerReply | undefined {
  if (!hasExactKeys(value, ["kind", "queryId", "viewing"])) return undefined;
  if (!isNonemptyString(value["queryId"])) return undefined;
  if (value["kind"] !== "viewer-reply" || value["viewing"] !== true) return undefined;
  return { kind: "viewer-reply", queryId: value["queryId"], viewing: true };
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isPreferenceChanged(value: unknown): value is BrowserNotificationPreferenceChanged {
  return hasExactKeys(value, ["kind", "enabled"])
    && value["kind"] === "preference-changed"
    && typeof value["enabled"] === "boolean";
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const actualKeys = Object.keys(value);
  return actualKeys.length === keys.length && keys.every((key) => actualKeys.includes(key));
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
