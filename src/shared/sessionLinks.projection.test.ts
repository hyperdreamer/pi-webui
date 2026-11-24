import { describe, expect, it } from "vitest";
import { extractSessionLinks, projectLiveEvent, projectLiveVisibleParts, projectVisibleParts, projectVisibleText } from "./sessionLinks";

export const rawToolResultString = {
  role: "toolResult",
  toolCallId: "read-1",
  toolName: "read",
  content: "See [graph](/tmp/graph.txt)",
  details: { diff: "-old\n+new" },
};

export const rawToolResultArray = {
  role: "toolResult",
  toolCallId: "read-2",
  toolName: "read",
  content: [
    { type: "text", text: "[graph](/tmp/graph.txt)" },
    { type: "thinking", thinking: "[ignored](/tmp/thinking.txt)" },
    { type: "image", data: "[ignored](/tmp/image.txt)" },
  ],
  details: { source: "details must not be projected" },
};

export const bashExecution = {
  role: "bashExecution",
  command: "npm test",
  excludeFromContext: true,
  output: "ok",
  exitCode: 0,
  cancelled: false,
  truncated: true,
  fullOutputPath: "/tmp/full-output.log",
};

const F = "f".repeat(64);
const D = "d".repeat(64);
export const pmFullRenderMessage = {
  role: "assistant",
  content: `[Progress graph](</abs/state/reports/progress-12-main-${F}-${D}.txt>)\nFingerprint: sha256:${F}\nRender: #12 | boundary: ready | mode: full`,
};
export const pmCitationMessage = {
  role: "assistant",
  content: `[graph](/abs/state/reports/progress-12-main-${F}-${D}.txt)\nFingerprint: sha256:${F}`,
};

describe("session link projection", () => {
  it("projects and recognizes the full-render and citation fixtures", () => {
    for (const message of [pmFullRenderMessage, pmCitationMessage]) {
      expect(projectVisibleText(message)).toBe(message.content);
      expect(extractSessionLinks(projectVisibleText(message))).toEqual([expect.objectContaining({ target: `/abs/state/reports/progress-12-main-${F}-${D}.txt` })]);
    }
  });

  it("does not emit tool result message events after tool completion", () => {
    const accumulator = {};
    expect(projectLiveEvent({ type: "tool.end", toolName: "read", toolCallId: "t1", text: "hello", isError: false }, accumulator)?.ordinalUnit).toBe("tool:t1");
    expect(projectLiveEvent({ type: "message.end", message: rawToolResultString }, accumulator)).toBeUndefined();
    expect(projectLiveEvent({ type: "message.append", message: rawToolResultString }, accumulator)).toBeUndefined();
  });

  it("preserves structured tool text part boundaries", () => {
    const content = [{ type: "text", text: "first" }, { type: "thinking", thinking: "hidden" }, { type: "text", text: "second" }];
    const restored = projectVisibleParts({ role: "toolResult", toolName: "read", content });
    expect(projectLiveVisibleParts({ type: "tool.end", toolName: "read", toolCallId: "t1", text: "first hidden second", content, isError: false }, {})).toEqual(restored);
  });

  it("does not project assistant deltas into a later completion", () => {
    const accumulator = {};
    projectLiveEvent({ type: "assistant.delta", text: "[file](/tmp/live.txt)" }, accumulator);
    expect(projectLiveEvent({ type: "message.end" }, accumulator)).toBeUndefined();
    expect(projectLiveEvent({ type: "message.append", message: { role: "assistant", content: "done" } }, accumulator)?.completedText).toBe("done");
  });

  it("keeps partial assistant deltas inert across unrelated message events", () => {
    const accumulator = {};
    projectLiveEvent({ type: "assistant.delta", text: "[file](/tmp/preserved.txt)" }, accumulator);
    expect(projectLiveEvent({ type: "message.append", message: { role: "user", content: "unrelated" } }, accumulator)).toBeUndefined();
    expect(projectLiveEvent({ type: "message.end" }, accumulator)).toBeUndefined();
  });

  it("preserves empty-output shell completion fields", () => {
    const accumulator = {};
    projectLiveEvent({ type: "shell.start", command: "true", excludeFromContext: false }, accumulator);
    const live = projectLiveEvent({ type: "shell.end", output: "", exitCode: 0, cancelled: false, truncated: true, fullOutputPath: "/tmp/output.log" }, accumulator);
    expect(live?.completedText).toBe(projectVisibleText({ role: "bashExecution", command: "true", output: "", exitCode: 0, cancelled: false, truncated: true, fullOutputPath: "/tmp/output.log" }));
  });


  it("omits empty tool array parts and empty tool names in restored and live projections", () => {
    const content = [
      ...Array.from({ length: 1000 }, () => ({ type: "text", text: "" })),
      { type: "text", text: "[graph](/tmp/graph.txt)" },
    ];
    const expected = [{ text: "[graph](/tmp/graph.txt)", source: { kind: "tool" } }];
    expect(projectVisibleParts({ role: "toolResult", toolName: "", content })).toEqual(expected);
    expect(projectLiveVisibleParts({ type: "tool.end", toolName: "", toolCallId: "t1", text: "", content, isError: false }, {})).toEqual(expected);
  });

  it("projects toolResult string and array content while excluding details and non-text parts", () => {
    expect(projectVisibleParts(rawToolResultString)).toEqual([
      { text: "See [graph](/tmp/graph.txt)", source: { kind: "tool" }, toolName: "read" },
    ]);
    expect(projectVisibleParts(rawToolResultArray)).toEqual([
      { text: "[graph](/tmp/graph.txt)", source: { kind: "tool" }, toolName: "read" },
    ]);
  });

  it("uses the exact shared-field bash discovery projection", () => {
    expect(projectVisibleText(bashExecution)).toBe([
      "excluded from context", "", "$ npm test", "", "ok", "", "exit 0", "", "output truncated", "", "full output: /tmp/full-output.log",
    ].join("\n"));
    expect(projectVisibleText({ ...bashExecution, output: "", isError: true })).not.toContain("(no output)");
    expect(projectVisibleText({ ...bashExecution, output: "", isError: true })).not.toContain("Bash command failed");
  });

  it("makes projectVisibleText the newline join of projectVisibleParts", () => {
    const parts = projectVisibleParts({ role: "assistant", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] });
    expect(projectVisibleText({ role: "assistant", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] })).toBe(parts.map((part) => part.text).join("\n"));
  });

  it("projects live tool and shell units only on completion and preserves metadata", () => {
    const accumulator = {};
    expect(projectLiveEvent({ type: "tool.start", toolName: "read", toolCallId: "t1", summary: "read" }, accumulator)).toBeUndefined();
    expect(projectLiveEvent({ type: "tool.update", toolName: "read", toolCallId: "t1", text: "partial" }, accumulator)).toBeUndefined();
    expect(projectLiveVisibleParts({ type: "tool.end", toolName: "read", toolCallId: "t1", text: "[tool](/tmp/tool.txt)", isError: true }, accumulator)).toEqual([
      { text: "[tool](/tmp/tool.txt)", source: { kind: "tool" }, toolName: "read" },
    ]);
    expect(projectLiveEvent({ type: "shell.start", command: "printf ''", excludeFromContext: false }, accumulator)).toBeUndefined();
    expect(projectLiveEvent({ type: "shell.chunk", chunk: "" }, accumulator)).toBeUndefined();
    expect(projectLiveEvent({ type: "shell.end", output: "", exitCode: 0, cancelled: false, truncated: false, isError: true }, accumulator)).toEqual({ completedText: "$ printf ''\n\nexit 0", ordinalUnit: "shell" });
  });

  it("projects matching restored and live bash fields identically", () => {
    const restored = projectVisibleText(bashExecution);
    const accumulator = {};
    projectLiveEvent({ type: "shell.start", command: "npm test", excludeFromContext: true }, accumulator);
    const live = projectLiveEvent({ type: "shell.end", output: "ok", exitCode: 0, cancelled: false, truncated: true, fullOutputPath: "/tmp/full-output.log" }, accumulator);
    expect(live?.completedText).toBe(restored);
  });

  it("projects assistant strings, custom display entries, compaction, branch summaries, and excludes thinking/signatures", () => {
    expect(projectVisibleText({ role: "assistant", content: "[assistant](/tmp/a.txt)" })).toBe("[assistant](/tmp/a.txt)");
    expect(projectVisibleText({ role: "custom", content: [{ type: "text", text: "[custom](/tmp/c.txt)" }], details: "ignored" })).toBe("[custom](/tmp/c.txt)");
    expect(projectVisibleText({ role: "system", source: "compaction", content: "[compaction](/tmp/c.txt)" })).toBe("[compaction](/tmp/c.txt)");
    expect(projectVisibleText({ role: "system", source: "branch_summary", content: "[branch](/tmp/b.txt)" })).toBe("[branch](/tmp/b.txt)");
    expect(projectVisibleText({ role: "assistant", content: [{ type: "thinking", thinking: "[hidden](/tmp/h.txt)" }, { type: "text", text: "[shown](/tmp/s.txt)" }], signature: "ignored" })).toBe("[shown](/tmp/s.txt)");
  });
});
