import { mkdtempSync, readFileSync, rmSync, unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { guardSessionManagerWrites, type MetadataWriteResult, type SessionManagerWriteLifecycle } from "./sessionManagerWriteGuard.js";
import type { PiAgentSession, PiSessionManager } from "./piSessionService.js";

const directories: string[] = [];
const logger = { info: vi.fn() };
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const userMessage = { role: "user" as const, content: "hello", timestamp: 1 };

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "session-write-guard-"));
  directories.push(directory);
  const manager = SessionManager.create(directory, directory);
  const userId = manager.appendMessage(userMessage);
  const file = manager.getSessionFile();
  if (file === undefined) throw new Error("Expected a persisted session file");
  return { manager, userId, file };
}

const methods = [
  { name: "appendMessage", type: "message", call: (m: SessionManager) => m.appendMessage(userMessage) },
  { name: "appendThinkingLevelChange", type: "thinking_level_change", call: (m: SessionManager) => m.appendThinkingLevelChange("low") },
  { name: "appendModelChange", type: "model_change", call: (m: SessionManager) => m.appendModelChange("provider", "model") },
  { name: "appendUsage", type: "usage", call: (m: SessionManager) => m.appendUsage("test", "provider", "model", usage) },
  { name: "appendCompaction", type: "compaction", call: (m: SessionManager, id: string) => m.appendCompaction("summary", id, 0) },
  { name: "appendCustomEntry", type: "custom", call: (m: SessionManager) => m.appendCustomEntry("test", {}) },
  { name: "appendSessionInfo", type: "session_info", call: (m: SessionManager) => m.appendSessionInfo("name") },
  { name: "appendCustomMessageEntry", type: "custom_message", call: (m: SessionManager) => m.appendCustomMessageEntry("test", "message", true) },
  { name: "appendContextEdit", type: "context_edit", call: (m: SessionManager, id: string) => m.appendContextEdit(id, { content: "edited" }) },
  { name: "appendLabelChange", type: "label", call: (m: SessionManager, id: string) => m.appendLabelChange(id, "label") },
  { name: "branchWithSummary", type: "branch_summary", call: (m: SessionManager, id: string) => m.branchWithSummary(id, "summary") },
];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  logger.info.mockReset();
});

describe("session manager write guard", () => {
  it("guards every installed SDK append method after retirement", () => {
    const inventory = Object.getOwnPropertyNames(SessionManager.prototype).filter((name) => name.startsWith("append") || name === "branchWithSummary");
    expect(inventory.sort()).toEqual(methods.map(({ name }) => name).sort());
    for (const method of methods) {
      const live = fixture();
      const before = readFileSync(live.file);
      guardSessionManagerWrites(live.manager, () => undefined, logger);
      method.call(live.manager, live.userId);
      const after = readFileSync(live.file);
      expect(after, method.name).not.toEqual(before);
      const lastLine = after.toString().trim().split("\n").at(-1) ?? "";
      const entry: unknown = JSON.parse(lastLine);
      expect(entry, method.name).toMatchObject({ type: method.type });

      const retired = fixture();
      const retiredBytes = readFileSync(retired.file);
      const prototype: unknown = Object.getPrototypeOf(retired.manager);
      guardSessionManagerWrites(retired.manager, () => "retired", logger);
      method.call(retired.manager, retired.userId);
      expect(readFileSync(retired.file), method.name).toEqual(retiredBytes);
      expect(retired.manager).toBeInstanceOf(SessionManager);
      expect(Object.getPrototypeOf(retired.manager)).toBe(prototype);
      unlinkSync(retired.file);
      method.call(retired.manager, retired.userId);
      expect(existsSync(retired.file), method.name).toBe(false);
    }
  });

  it("guards every installed SDK append method during archive admission", () => {
    for (const method of methods) {
      const { manager, userId, file } = fixture();
      let archiving = true;
      const before = readFileSync(file);
      guardSessionManagerWrites(manager, () => archiving ? "archiving" : undefined, logger);
      method.call(manager, userId);
      expect(readFileSync(file), method.name).toEqual(before);
      archiving = false;
      method.call(manager, userId);
      const after = readFileSync(file);
      expect(after, method.name).not.toEqual(before);
      const lastLine = after.toString().trim().split("\n").at(-1) ?? "";
      const entry: unknown = JSON.parse(lastLine);
      expect(entry, method.name).toMatchObject({ type: method.type });
    }
  });

  it("preserves SDK instance identity and forwards non-appending methods", () => {
    expectTypeOf<SessionManagerWriteLifecycle>().toEqualTypeOf<{
      decorate(manager: PiSessionManager): void;
      register(session: PiAgentSession): void;
    }>();
    const { manager, userId, file } = fixture();
    const prototype: unknown = Object.getPrototypeOf(manager);
    const id = manager.getSessionId();
    const header = manager.getHeader();
    guardSessionManagerWrites(manager, () => "retired", logger);
    expect(manager).toBeInstanceOf(SessionManager);
    expect(Object.getPrototypeOf(manager)).toBe(prototype);
    expect(manager.getSessionId()).toBe(id);
    expect(manager.getSessionFile()).toBe(file);
    expect(manager.getHeader()).toEqual(header);
    expect(manager.getEntries()).toHaveLength(1);
    expect(manager.getBranch().map((entry) => entry.id)).toEqual([userId]);
    manager.resetLeaf();
    expect(manager.getBranch()).toEqual([]);
    manager.branch(userId);
    expect(manager.getLeafId()).toBe(userId);
  });

  it("installs one wrapper when a manager is decorated repeatedly", () => {
    const { manager, file } = fixture();
    const original = vi.spyOn(manager, "_persist");
    const oldPredicate = vi.fn(() => "retired" as const);
    const predicate = vi.fn((): "archiving" | undefined => undefined);
    const latestLogger = { info: vi.fn() };
    guardSessionManagerWrites(manager, oldPredicate, logger);
    const wrapper: unknown = Reflect.get(manager, "_appendEntry");
    guardSessionManagerWrites(manager, predicate, latestLogger);
    expect(Reflect.get(manager, "_appendEntry")).toBe(wrapper);
    manager.appendSessionInfo("live");
    expect(original).toHaveBeenCalledTimes(1);
    expect(oldPredicate).not.toHaveBeenCalled();
    expect(predicate).toHaveBeenCalledTimes(1);
    const bytes = readFileSync(file);
    predicate.mockReturnValue("archiving");
    manager.appendSessionInfo("suppressed");
    expect(original).toHaveBeenCalledTimes(1);
    expect(readFileSync(file)).toEqual(bytes);
    expect(latestLogger.info).toHaveBeenCalledExactlyOnceWith({ sessionId: manager.getSessionId(), reason: "archiving", description: "SDK append session_info" }, "suppressed session metadata write");
  });

  it("propagates a genuine SDK append exception unchanged", () => {
    const { manager } = fixture();
    const entries = manager.getEntries();
    const leaf = manager.getLeafId();
    const failure = new Error("persist failed");
    vi.spyOn(manager, "_persist").mockImplementation(() => { throw failure; });
    guardSessionManagerWrites(manager, () => undefined, logger);
    expect(() => manager.appendSessionInfo("name")).toThrow(failure);
    try { manager.appendSessionInfo("name"); } catch (error) { expect(error).toBe(failure); }
    expect(manager.getEntries()).toEqual(entries);
    expect(manager.getLeafId()).toBe(leaf);
  });

  it("fails explicitly when the real SDK append choke point is unavailable", () => {
    const { manager } = fixture();
    Reflect.set(manager, "_appendEntry", undefined);
    expect(() => { guardSessionManagerWrites(manager, () => undefined, logger); }).toThrow("Cannot guard SDK session writes because SessionManager._appendEntry is unavailable");
  });

  it("retains public append return shapes when an append is suppressed", () => {
    expectTypeOf<MetadataWriteResult>().toEqualTypeOf<
      | { status: "written" }
      | { status: "suppressed"; reason: "retired" | "archiving" }
    >();
    for (const method of methods) {
      const { manager, userId, file } = fixture();
      const before = readFileSync(file);
      guardSessionManagerWrites(manager, () => "retired", logger);
      const result = method.call(manager, userId);
      if (method.name === "appendUsage") {
        expect(result).toMatchObject({ type: "usage", kind: "test", provider: "provider", model: "model", usage });
        expect(typeof result).toBe("object");
        if (typeof result !== "object") throw new Error("Expected a usage entry");
        expect(typeof result.id).toBe("string");
      } else {
        expect(typeof result, method.name).toBe("string");
      }
      expect(readFileSync(file), method.name).toEqual(before);
    }
  });
});
