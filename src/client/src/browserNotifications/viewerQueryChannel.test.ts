import { describe, expect, it } from "vitest";
import {
  browserCompletionIdentity,
  type BrowserAlertSessionIdentity,
  type BrowserCompletionIdentity,
} from "./completionCandidates";
import {
  createBrowserNotificationViewerChannel,
  type BrowserNotificationBroadcastChannel,
  type BrowserNotificationChannelMessage,
  type BrowserNotificationClock,
  type BrowserNotificationViewerChannel,
} from "./viewerQueryChannel";

const IDENTITY: BrowserCompletionIdentity = {
  machineId: "local",
  catalogId: "catalog-a",
  sessionId: "s",
  workspacePath: "/repo",
  completionOrder: 1,
};

class FakeClock implements BrowserNotificationClock {
  private currentTime = 0;
  private nextHandle = 1;
  private readonly timers = new Map<number, { readonly dueAt: number; readonly callback: () => void }>();
  beforeSetTimeout: (() => void) | undefined;

  now = (): number => this.currentTime;

  setTimeout = (callback: () => void, delayMs: number): number => {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.beforeSetTimeout?.();
    this.timers.set(handle, { dueAt: this.currentTime + delayMs, callback });
    return handle;
  };

  clearTimeout = (handle: number): void => {
    this.timers.delete(handle);
  };

  advanceBy(milliseconds: number): void {
    this.currentTime += milliseconds;
    while (this.timers.size > 0) {
      const dueTimers = [...this.timers.entries()]
        .filter(([, timer]) => timer.dueAt <= this.currentTime)
        .sort(([, left], [, right]) => left.dueAt - right.dueAt);
      if (dueTimers.length === 0) return;
      const due = dueTimers.shift();
      if (due === undefined) return;
      const [handle, timer] = due;
      this.timers.delete(handle);
      timer.callback();
    }
  }

  advanceWithoutRunningTimers(milliseconds: number): void {
    this.currentTime += milliseconds;
  }

  get activeTimerCount(): number {
    return this.timers.size;
  }
}

class FakeBroadcastChannel implements BrowserNotificationBroadcastChannel {
  readonly messages: unknown[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  beforePostMessage: (() => void) | undefined;
  closed = false;

  constructor(public name: string) {}

  postMessage(message: unknown): void {
    if (this.closed) throw new Error("channel is closed");
    this.beforePostMessage?.();
    this.messages.push(message);
  }

  close(): void {
    this.closed = true;
  }

  emit(message: unknown): void {
    this.onmessage?.(new MessageEvent<unknown>("message", { data: message }));
  }
}

class ThrowingPostChannel extends FakeBroadcastChannel {
  override postMessage(): void {
    throw new Error("post failed");
  }
}

function viewerQuery(queryId: string, identity: BrowserCompletionIdentity = IDENTITY): BrowserNotificationChannelMessage {
  return {
    kind: "viewer-query",
    queryId,
    identity: browserCompletionIdentity(identity),
  };
}

function viewerReply(queryId: string): BrowserNotificationChannelMessage {
  return { kind: "viewer-reply", queryId, viewing: true };
}

function createTestChannel(options: {
  readonly clock?: FakeClock;
  readonly channel?: FakeBroadcastChannel;
  readonly createQueryId?: () => string;
  readonly isViewing?: (identity: BrowserAlertSessionIdentity) => boolean;
  readonly onPreferenceChanged?: () => void;
} = {}): {
  readonly channel: BrowserNotificationViewerChannel;
  readonly clock: FakeClock;
  readonly broadcast: FakeBroadcastChannel;
} {
  const clock = options.clock ?? new FakeClock();
  const broadcast = options.channel ?? new FakeBroadcastChannel("pi-webui:browser-notifications:https://pi.example.test");
  const channel = createBrowserNotificationViewerChannel({
    origin: "https://pi.example.test",
    createBroadcastChannel: () => broadcast,
    clock,
    createQueryId: options.createQueryId ?? (() => "query-1"),
    isViewing: options.isViewing ?? (() => false),
    onPreferenceChanged: options.onPreferenceChanged ?? (() => undefined),
  });
  return { channel, clock, broadcast };
}

describe("browser notification viewer query channel", () => {
  it("viewer_query_message_and_origin_channel_are_exact", async () => {
    const root = new FakeBroadcastChannel("");
    const nested = new FakeBroadcastChannel("");
    const otherOrigin = new FakeBroadcastChannel("");
    let rootQueryId = 0;
    const rootChannel = createBrowserNotificationViewerChannel({
      origin: "https://pi.example.test",
      createBroadcastChannel: (name) => {
        root.name = name;
        return root;
      },
      clock: new FakeClock(),
      createQueryId: () => `root-${String(++rootQueryId)}`,
      isViewing: () => false,
      onPreferenceChanged: () => undefined,
    });
    const nestedChannel = createBrowserNotificationViewerChannel({
      origin: "https://pi.example.test",
      createBroadcastChannel: (name) => {
        nested.name = name;
        return nested;
      },
      clock: new FakeClock(),
      createQueryId: () => "nested-1",
      isViewing: () => false,
      onPreferenceChanged: () => undefined,
    });
    const otherOriginChannel = createBrowserNotificationViewerChannel({
      origin: "https://other.example.test",
      createBroadcastChannel: (name) => {
        otherOrigin.name = name;
        return otherOrigin;
      },
      clock: new FakeClock(),
      createQueryId: () => "other-1",
      isViewing: () => false,
      onPreferenceChanged: () => undefined,
    });

    const rootRequest = rootChannel.query(IDENTITY, new AbortController().signal);
    const nestedRequest = nestedChannel.query(IDENTITY, new AbortController().signal);
    const otherRequest = otherOriginChannel.query(IDENTITY, new AbortController().signal);

    expect(root.name).toBe("pi-webui:browser-notifications:https://pi.example.test");
    expect(nested.name).toBe(root.name);
    expect(otherOrigin.name).toBe("pi-webui:browser-notifications:https://other.example.test");
    expect(root.messages).toEqual([{
      kind: "viewer-query",
      queryId: "root-1",
      identity: browserCompletionIdentity(IDENTITY),
    }]);

    rootChannel.close();
    nestedChannel.close();
    otherOriginChannel.close();
    await expect(rootRequest).resolves.toBe("cancelled");
    await expect(nestedRequest).resolves.toBe("cancelled");
    await expect(otherRequest).resolves.toBe("cancelled");
  });

  it("viewer_reply_window_is_two_hundred_fifty_milliseconds", async () => {
    const clock = new FakeClock();
    const subject = createTestChannel({ clock, createQueryId: () => "query-1" });
    let settled = false;
    const request = subject.channel.query(IDENTITY, new AbortController().signal).then((result) => {
      settled = true;
      return result;
    });

    await Promise.resolve();
    clock.advanceBy(249);
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(clock.activeTimerCount).toBe(1);

    clock.advanceBy(1);
    await expect(request).resolves.toBe("not-viewing");
    expect(clock.activeTimerCount).toBe(0);
    subject.channel.close();
  });

  it("late_viewer_reply_after_deadline_is_not_accepted", async () => {
    const clock = new FakeClock();
    const subject = createTestChannel({ clock, createQueryId: () => "query-1" });
    const request = subject.channel.query(IDENTITY, new AbortController().signal);

    clock.advanceWithoutRunningTimers(251);
    subject.broadcast.emit(viewerReply("query-1"));

    await expect(request).resolves.toBe("not-viewing");
    expect(clock.activeTimerCount).toBe(0);
    subject.channel.close();
  });

  it("viewer_reply_deadline_starts_after_query_publication", async () => {
    const clock = new FakeClock();
    const broadcast = new FakeBroadcastChannel("viewer-channel");
    const events: string[] = [];
    clock.beforeSetTimeout = () => {
      events.push("timer-registration");
      clock.advanceWithoutRunningTimers(200);
    };
    broadcast.beforePostMessage = () => {
      events.push("publication");
    };
    const subject = createTestChannel({ clock, channel: broadcast });

    const request = subject.channel.query(IDENTITY, new AbortController().signal);

    expect(events).toEqual(["publication", "timer-registration"]);
    clock.advanceBy(250);
    await expect(request).resolves.toBe("not-viewing");
    subject.channel.close();
  });

  it("viewer_reply_deadline_is_anchored_after_query_publication", async () => {
    const clock = new FakeClock();
    const broadcast = new FakeBroadcastChannel("viewer-channel");
    broadcast.beforePostMessage = () => {
      clock.advanceWithoutRunningTimers(200);
    };
    const subject = createTestChannel({ clock, channel: broadcast });

    const request = subject.channel.query(IDENTITY, new AbortController().signal);
    clock.advanceBy(249);
    subject.broadcast.emit(viewerReply("query-1"));

    await expect(request).resolves.toBe("viewing");
    expect(clock.activeTimerCount).toBe(0);
    subject.channel.close();
  });

  it("positive_viewer_reply_settles_only_matching_query", async () => {
    const clock = new FakeClock();
    const queryIds = ["query-1", "query-2"];
    const subject = createTestChannel({
      clock,
      createQueryId: () => {
        const queryId = queryIds.shift();
        if (queryId === undefined) throw new Error("No query ID available");
        return queryId;
      },
    });
    const first = subject.channel.query(IDENTITY, new AbortController().signal);
    const second = subject.channel.query(IDENTITY, new AbortController().signal);

    subject.broadcast.emit({ kind: "viewer-reply", queryId: "query-1", viewing: false });
    subject.broadcast.emit({ kind: "viewer-reply", queryId: "query-1", viewing: true, extra: true });
    subject.broadcast.emit(viewerReply("other-query"));
    subject.broadcast.emit(viewerReply("query-1"));

    await expect(first).resolves.toBe("viewing");
    subject.broadcast.emit(viewerReply("query-1"));
    clock.advanceBy(250);
    await expect(second).resolves.toBe("not-viewing");
    subject.channel.close();
  });

  it("viewer_replies_use_current_state_after_blur", () => {
    let viewing = true;
    const subject = createTestChannel({ isViewing: () => viewing });

    viewing = false;
    subject.broadcast.emit(viewerQuery("foreign-1"));
    expect(subject.broadcast.messages).toEqual([]);

    viewing = true;
    subject.broadcast.emit(viewerQuery("foreign-2"));
    expect(subject.broadcast.messages).toEqual([viewerReply("foreign-2")]);
    subject.channel.close();
  });

  it("closing_channel_never_replies", () => {
    const subject = createTestChannel({ isViewing: () => true });
    const messageHandler = subject.broadcast.onmessage;
    expect(messageHandler).toBeTypeOf("function");

    subject.channel.setClosing(true);
    expect(subject.broadcast.closed).toBe(false);
    subject.broadcast.emit(viewerQuery("foreign-1"));
    // A message queued when closing begins still observes the closing flag.
    messageHandler?.(new MessageEvent<unknown>("message", { data: viewerQuery("already-queued") }));
    expect(subject.broadcast.messages).toEqual([]);

    subject.channel.setClosing(false);
    expect(subject.broadcast.onmessage).toBe(messageHandler);
    subject.broadcast.emit(viewerQuery("foreign-2"));
    expect(subject.broadcast.messages).toEqual([viewerReply("foreign-2")]);
    subject.channel.close();
  });

  it("responder_survives_its_own_suppression", async () => {
    const subject = createTestChannel({ isViewing: () => true });

    await expect(subject.channel.query(IDENTITY, new AbortController().signal)).resolves.toBe("viewing");
    expect(subject.broadcast.messages).toEqual([]);

    subject.broadcast.emit(viewerQuery("foreign-1"));
    subject.broadcast.emit(viewerQuery("foreign-2"));
    expect(subject.broadcast.messages).toEqual([viewerReply("foreign-1"), viewerReply("foreign-2")]);
    subject.channel.close();
  });

  it("disabled_or_cancelled_queries_cannot_suppress", async () => {
    const subject = createTestChannel({ isViewing: () => false });
    subject.broadcast.emit(viewerQuery("foreign-1"));
    expect(subject.broadcast.messages).toEqual([]);

    const controller = new AbortController();
    const request = subject.channel.query(IDENTITY, controller.signal);
    controller.abort();

    await expect(request).resolves.toBe("cancelled");
    expect(subject.clock.activeTimerCount).toBe(0);
    subject.channel.close();
  });

  it("broadcast_channel_failure_preserves_claim_path", async () => {
    const absent = createBrowserNotificationViewerChannel({
      origin: "https://pi.example.test",
      createBroadcastChannel: () => undefined,
      clock: { now: () => 0, setTimeout: () => 1, clearTimeout: () => undefined },
      createQueryId: () => "query-1",
      isViewing: () => false,
      onPreferenceChanged: () => undefined,
    });
    const throwingConstructor = createBrowserNotificationViewerChannel({
      origin: "https://pi.example.test",
      createBroadcastChannel: () => {
        throw new Error("construction failed");
      },
      clock: new FakeClock(),
      createQueryId: () => "query-2",
      isViewing: () => false,
      onPreferenceChanged: () => undefined,
    });
    const throwingPost = createTestChannel({ channel: new ThrowingPostChannel("throwing") });

    expect(absent.availability).toBe("unavailable");
    expect(throwingConstructor.availability).toBe("unavailable");
    await expect(absent.query(IDENTITY, new AbortController().signal)).resolves.toBe("not-viewing");
    await expect(throwingConstructor.query(IDENTITY, new AbortController().signal)).resolves.toBe("not-viewing");
    await expect(throwingPost.channel.query(IDENTITY, new AbortController().signal)).resolves.toBe("not-viewing");
    expect(throwingPost.channel.availability).toBe("unavailable");

    absent.close();
    throwingConstructor.close();
    throwingPost.channel.close();
  });

  it("preference_broadcast_is_invalidation_only", () => {
    let storedPreference = false;
    let freshReads = 0;
    const subject = createTestChannel({
      isViewing: () => storedPreference,
      onPreferenceChanged: () => {
        freshReads += 1;
        storedPreference = false;
      },
    });

    subject.broadcast.emit({ kind: "preference-changed", enabled: true });
    expect(freshReads).toBe(1);
    expect(storedPreference).toBe(false);
    subject.broadcast.emit(viewerQuery("foreign-1"));
    expect(subject.broadcast.messages).toEqual([]);

    subject.channel.publishPreferenceChanged(true);
    expect(subject.broadcast.messages).toEqual([{ kind: "preference-changed", enabled: true }]);
    subject.channel.close();
  });

  it("malformed_channel_messages_are_ignored", async () => {
    const clock = new FakeClock();
    let viewing = true;
    const subject = createTestChannel({
      clock,
      createQueryId: () => "query-1",
      isViewing: () => viewing,
    });

    const canonicalIdentity = browserCompletionIdentity(IDENTITY);
    const malformedQueries: unknown[] = [
      { kind: "unknown", queryId: "foreign-1", identity: canonicalIdentity },
      { kind: "viewer-query", queryId: "", identity: canonicalIdentity },
      { kind: "viewer-query", queryId: "foreign-2", identity: canonicalIdentity, extra: true },
      { kind: "viewer-query", queryId: "foreign-3", identity: `[${canonicalIdentity.slice(1, -1)} ]` },
      { kind: "viewer-query", queryId: "foreign-4", identity: JSON.stringify(["local", "catalog-a", "s", "/repo", 0]) },
      { kind: "viewer-query", queryId: "foreign-5", identity: JSON.stringify(["local", "catalog-a", "s", "/repo", 1.5]) },
    ];
    for (const message of malformedQueries) subject.broadcast.emit(message);

    expect(subject.broadcast.messages).toEqual([]);

    subject.broadcast.emit(viewerQuery("valid-query"));
    expect(subject.broadcast.messages).toEqual([viewerReply("valid-query")]);

    viewing = false;
    const pending = subject.channel.query(IDENTITY, new AbortController().signal);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    const malformedReplies: unknown[] = [
      { kind: "viewer-reply", queryId: "", viewing: true },
      { kind: "viewer-reply", queryId: "inactive", viewing: true },
      { kind: "viewer-reply", queryId: "query-1", viewing: false },
      { kind: "viewer-reply", queryId: "query-1", viewing: "true" },
      { kind: "viewer-reply", queryId: "query-1", viewing: true, extra: true },
    ];
    for (const message of malformedReplies) subject.broadcast.emit(message);

    await Promise.resolve();
    expect(subject.broadcast.messages).toEqual([
      viewerReply("valid-query"),
      { kind: "viewer-query", queryId: "query-1", identity: canonicalIdentity },
    ]);
    expect(settled).toBe(false);

    clock.advanceBy(250);
    await expect(pending).resolves.toBe("not-viewing");
    subject.channel.close();
  });

});
