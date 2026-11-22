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
const generatedString: unknown = expect.any(String);

function objectPrototype(value: object): object | null {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || typeof prototype === "object" ? prototype : null;
}

function appendMethodNames(manager: SessionManager): string[] {
  const names = new Set<string>();
  let prototype: object | null = manager;
  while (prototype !== null) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (!name.startsWith("append") && name !== "branchWithSummary") continue;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      if (typeof descriptor?.value === "function") names.add(name);
    }
    prototype = objectPrototype(prototype);
  }
  return [...names].sort();
}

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
  {
    name: "appendMessage",
    call: (m: SessionManager) => m.appendMessage(userMessage),
    expectedEntry: () => ({ type: "message", message: { role: "user", content: "hello", timestamp: 1 } }),
  },
  {
    name: "appendThinkingLevelChange",
    call: (m: SessionManager) => m.appendThinkingLevelChange("low"),
    expectedEntry: () => ({ type: "thinking_level_change", thinkingLevel: "low" }),
  },
  {
    name: "appendModelChange",
    call: (m: SessionManager) => m.appendModelChange("provider", "model"),
    expectedEntry: () => ({ type: "model_change", provider: "provider", modelId: "model" }),
  },
  {
    name: "appendUsage",
    call: (m: SessionManager) => m.appendUsage("test", "provider", "model", usage),
    expectedEntry: () => ({
      type: "usage",
      kind: "test",
      provider: "provider",
      model: "model",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    }),
  },
  {
    name: "appendCompaction",
    call: (m: SessionManager, id: string) => m.appendCompaction("summary", id, 0),
    expectedEntry: (id: string) => ({ type: "compaction", summary: "summary", firstKeptEntryId: id, tokensBefore: 0 }),
  },
  {
    name: "appendCustomEntry",
    call: (m: SessionManager) => m.appendCustomEntry("test", {}),
    expectedEntry: () => ({ type: "custom", customType: "test", data: {} }),
  },
  {
    name: "appendSessionInfo",
    call: (m: SessionManager) => m.appendSessionInfo("name"),
    expectedEntry: () => ({ type: "session_info", name: "name" }),
  },
  {
    name: "appendCustomMessageEntry",
    call: (m: SessionManager) => m.appendCustomMessageEntry("test", "message", true),
    expectedEntry: () => ({ type: "custom_message", customType: "test", content: "message", display: true }),
  },
  {
    name: "appendContextEdit",
    call: (m: SessionManager, id: string) => m.appendContextEdit(id, { content: "edited" }),
    expectedEntry: (id: string) => ({ type: "context_edit", targetId: id, replacement: { content: "edited" } }),
  },
  {
    name: "appendLabelChange",
    call: (m: SessionManager, id: string) => m.appendLabelChange(id, "label"),
    expectedEntry: (id: string) => ({ type: "label", targetId: id, label: "label" }),
  },
  {
    name: "branchWithSummary",
    call: (m: SessionManager, id: string) => m.branchWithSummary(id, "summary"),
    expectedEntry: (id: string) => ({ type: "branch_summary", fromId: id, summary: "summary" }),
  },
];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  logger.info.mockReset();
});

describe("session manager write guard", () => {
  it("guards every installed SDK append method after retirement", () => {
    const inventory = appendMethodNames(fixture().manager);
    expect(inventory).toEqual(methods.map(({ name }) => name).sort());
    for (const method of methods) {
      const live = fixture();
      const before = readFileSync(live.file);
      guardSessionManagerWrites(live.manager, () => undefined, logger);
      method.call(live.manager, live.userId);
      const after = readFileSync(live.file);
      expect(after, method.name).not.toEqual(before);
      const lastLine = after.toString().trim().split("\n").at(-1) ?? "";
      const entry: unknown = JSON.parse(lastLine);
      expect(entry, method.name).toEqual({
        ...method.expectedEntry(live.userId),
        id: generatedString,
        parentId: live.userId,
        timestamp: generatedString,
      });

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

  it("guards an inherited SDK append method discovered through an intermediate prototype", () => {
    const { manager, userId, file } = fixture();
    const inheritedPrototype: Record<string, unknown> = {};
    Object.setPrototypeOf(inheritedPrototype, objectPrototype(manager));
    Object.defineProperty(inheritedPrototype, "appendAuditInherited", {
      value(this: SessionManager): string {
        return this.appendSessionInfo(`inherited-${userId}`);
      },
      configurable: true,
    });
    Object.setPrototypeOf(manager, inheritedPrototype);

    expect(appendMethodNames(manager)).toContain("appendAuditInherited");
    const before = readFileSync(file);
    guardSessionManagerWrites(manager, () => "retired", logger);
    const appendInherited: unknown = Reflect.get(manager, "appendAuditInherited");
    if (typeof appendInherited !== "function") throw new Error("Expected inherited append method");
    appendInherited.call(manager);
    expect(readFileSync(file)).toEqual(before);
    expect(manager.getEntries()).toHaveLength(1);
  });

  it("guards every installed SDK append method during archive admission", () => {
    for (const method of methods) {
      const { manager, userId, file } = fixture();
      const originalManager = manager;
      const prototype: unknown = Object.getPrototypeOf(manager);
      let archiving = true;
      const before = readFileSync(file);
      guardSessionManagerWrites(manager, () => archiving ? "archiving" : undefined, logger);
      method.call(manager, userId);
      expect(readFileSync(file), method.name).toEqual(before);
      expect(manager, method.name).toBe(originalManager);
      expect(manager, method.name).toBeInstanceOf(SessionManager);
      expect(Object.getPrototypeOf(manager), method.name).toBe(prototype);
      archiving = false;
      method.call(manager, userId);
      const after = readFileSync(file);
      expect(after, method.name).not.toEqual(before);
      const lastLine = after.toString().trim().split("\n").at(-1) ?? "";
      const entry: unknown = JSON.parse(lastLine);
      expect(entry, method.name).toEqual({
        ...method.expectedEntry(userId),
        id: generatedString,
        parentId: userId,
        timestamp: generatedString,
      });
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
    expect(() => { guardSessionManagerWrites(manager, () => undefined, logger); }).toThrow(new Error("Cannot guard SDK session writes because SessionManager._appendEntry is unavailable"));
  });

  it("retains public append return shapes when an append is suppressed", () => {
    expectTypeOf<MetadataWriteResult>().toEqualTypeOf<
      | { status: "written" }
      | { status: "suppressed"; reason: "retired" | "archiving" }
    >();
    for (const method of methods) {
      const { manager, userId, file } = fixture();
      const originalManager = manager;
      const prototype: unknown = Object.getPrototypeOf(manager);
      const before = readFileSync(file);
      guardSessionManagerWrites(manager, () => "retired", logger);
      const result = method.call(manager, userId);
      expect(manager, method.name).toBe(originalManager);
      expect(manager, method.name).toBeInstanceOf(SessionManager);
      expect(Object.getPrototypeOf(manager), method.name).toBe(prototype);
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
