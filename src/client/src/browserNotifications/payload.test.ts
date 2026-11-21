import { describe, expect, it } from "vitest";
import { formatBrowserNotificationPayload } from "./payload";
import { browserCompletionIdentity, type BrowserCompletionIdentity } from "./completionCandidates";

const IDENTITY: BrowserCompletionIdentity = {
  machineId: "local",
  catalogId: "catalog-a",
  sessionId: "s",
  workspacePath: "/repo",
  completionOrder: 1,
};

describe("browser notification payload", () => {
  it("payload_contains_only_names_and_idle_wording", () => {
    const payload = formatBrowserNotificationPayload(IDENTITY, {
      sessionName: "Session name",
      projectName: "Project name",
    });

    expect(payload).toEqual({
      title: "Session name — Project name",
      body: "Session is idle",
      tag: `pi-webui:browser-notifications:${browserCompletionIdentity(IDENTITY)}`,
      renotify: false,
    });
    expect(Object.keys(payload).sort()).toEqual(["body", "renotify", "tag", "title"]);

    const forbiddenMarkers = [
      "transcript",
      "severity",
      "prompt",
      "assistant response",
      "tool output",
      "extension text",
    ];
    for (const marker of forbiddenMarkers) {
      expect(JSON.stringify(payload)).not.toContain(marker);
    }
  });

  it("name_fallbacks_never_use_first_message", () => {
    const shortIdentity = {
      ...IDENTITY,
      sessionId: "短い",
      workspacePath: "C:\\",
    } satisfies BrowserCompletionIdentity;
    const longIdentity = {
      ...IDENTITY,
      sessionId: "12345678😀extra",
      workspacePath: "C:\\projects\\repo\\",
    } satisfies BrowserCompletionIdentity;

    expect(formatBrowserNotificationPayload(shortIdentity, {
      sessionName: "   \t\n",
      projectName: undefined,
    })).toEqual({
      title: "Session 短い — Project",
      body: "Session is idle",
      tag: `pi-webui:browser-notifications:${browserCompletionIdentity(shortIdentity)}`,
      renotify: false,
    });
    expect(formatBrowserNotificationPayload(longIdentity, {
      sessionName: undefined,
      projectName: "  Project\r\nname  ",
    }).title).toBe("Session 12345678 — Project name");
    expect(formatBrowserNotificationPayload({ ...IDENTITY, workspacePath: "/repo/" }, {
      sessionName: undefined,
      projectName: undefined,
    }).title).toBe("Session s — repo");
    expect(formatBrowserNotificationPayload({ ...IDENTITY, sessionId: "bad\r\n\tid", workspacePath: "C:\\projects\\bad\r\n\tname\\" }, {
      sessionName: undefined,
      projectName: undefined,
    }).title).toBe("Session bad id — bad name");
    expect(JSON.stringify(formatBrowserNotificationPayload(IDENTITY, {
      sessionName: undefined,
      projectName: undefined,
    }))).not.toContain("firstMessage");
  });
});
