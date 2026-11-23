import { describe, expect, it } from "vitest";
import { parseSessionLinksResponse } from "../../client/src/api/parsers";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, testModelRuntime } from "./piSessionService.testSupport.js";

const F = "f".repeat(64);
const D = "d".repeat(64);
const progressPath = `/abs/state/reports/progress-12-main-${F}-${D}.txt`;
const pmFullRenderMessage = {
  role: "assistant",
  content: `[Progress graph](<${progressPath}>)\nFingerprint: sha256:${F}\nRender: #12 | boundary: ready | mode: full`,
};
const pmCitationMessage = {
  role: "assistant",
  content: `[graph](${progressPath})\nFingerprint: sha256:${F}`,
};
const rawToolResult = {
  role: "toolResult",
  toolCallId: "read-1",
  toolName: "read",
  content: [{ type: "text", text: "[tool graph](/tmp/tool-graph.txt)" }],
  details: { diff: "must not be scanned" },
};
const bashExecution = {
  role: "bashExecution",
  command: "cat /tmp/full-output.log",
  excludeFromContext: false,
  output: "",
  exitCode: 0,
  cancelled: false,
  truncated: false,
  fullOutputPath: "/tmp/full-output.log",
};

function message(value: unknown, id: string): unknown {
  return { type: "message", id, message: value };
}

function assistant(content: unknown, id = "assistant"): unknown {
  return message({ role: "assistant", content }, id);
}

function serviceWith(
  sessionId: string,
  branch: unknown[],
  options: { now?: () => Date; resolvedId?: string } = {},
) {
  const resolvedId = options.resolvedId ?? sessionId;
  const hub = new CapturingSessionEventHub();
  hub.setSeq(sessionId, 17);
  const fake = fakeRuntime(resolvedId, {
    sessionManager: fakeSessionManager("/canonical/session/root", {
      getSessionId: () => resolvedId,
      getBranch: () => branch,
    }),
  });
  return {
    service: new PiSessionService(hub, {
      agentDir: "/tmp/pi-webui-test-agent",
      modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(fake.runtime),
      sessionManager: sessionGateway([sessionRecord(resolvedId, "/repo")]),
      heartbeatIntervalMs: 60_000,
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    hub,
  };
}

describe("PiSessionService session links", () => {
  it("preserves decoded delimiter paths through the daemon response parser", async () => {
    const { service } = serviceWith("decoded-session", [assistant("[hash](file:///tmp/a%23b.txt) [percent](file:///tmp/a%2523b.txt) [fragment](/tmp/a#b.txt)")]);
    try {
      const response = parseSessionLinksResponse(await service.sessionLinks({ id: "decoded-session", cwd: "/repo" }));
      expect(response.links).toHaveLength(3);
      expect(response.links).toEqual(expect.arrayContaining([
        expect.objectContaining({ target: "file:///tmp/a#b.txt", filePath: "/tmp/a#b.txt" }),
        expect.objectContaining({ target: "file:///tmp/a%23b.txt" }),
        expect.objectContaining({ target: "/tmp/a#b.txt" }),
      ]));
      expect(new Set(response.links.map((link) => link.id)).size).toBe(3);
    } finally {
      await service.dispose();
    }
  });

  it("indexes visible links in reverse history order, canonicalizes targets, and preserves evidence", async () => {
    const branch = [
      assistant("[older](/tmp/graph.txt)", "older-graph"),
      message(rawToolResult, "tool"),
      message(bashExecution, "bash"),
      assistant(pmFullRenderMessage.content, "full-render"),
      assistant(pmCitationMessage.content, "citation"),
      { type: "custom_message", id: "custom", display: true, customType: "display", content: "[custom](/tmp/custom.txt)" },
      { type: "compaction", summary: "[compaction](/tmp/compaction.txt)" },
      { type: "branch_summary", summary: "[branch](/tmp/branch.txt)" },
      assistant("[graph](/tmp/graph.txt) /tmp/a.txt#one /tmp/a.txt#two file://localhost/tmp/a.txt https://EXAMPLE.test:443/graph https://example.test/graph relative.txt ../outside.txt", "links"),
    ];
    const { service } = serviceWith("full-session-id", branch);

    const response = await service.sessionLinks({ id: "full-session-id", cwd: "/repo" });
    expect(response.contractVersion).toBe(1);
    expect(response.sessionId).toBe("full-session-id");
    expect(response.cwd).toBe("/canonical/session/root");
    expect(response.seq).toBe(17);
    expect(typeof response.messageCount).toBe("number");
    expect(Array.isArray(response.links)).toBe(true);
    expect(response.truncated).toBe(false);
    expect(typeof response.oldestScannedIndex).toBe("number");
    expect(Object.keys(response).sort()).toEqual([
      "contractVersion",
      "cwd",
      "links",
      "messageCount",
      "oldestScannedIndex",
      "readRevision",
      "seq",
      "sessionId",
      "truncated",
    ]);
    const progressLink = response.links.find((link) => link.target === progressPath);
    expect(progressLink).toMatchObject({

      occurrences: 2,
      firstOrdinal: { message: 3, part: 0, match: 0 },
      lastOrdinal: { message: 4, part: 0, match: 0 },
      label: "graph",
      source: { kind: "assistant" },
      verification: {
        digest: D,
        fingerprint: F,
        ordinal: { message: 4, part: 0, match: 0 },
      },
    });
    const graphLink = response.links.find((link) => link.target === "/tmp/graph.txt");
    expect(graphLink).toMatchObject({
      occurrences: 2,
      firstOrdinal: { message: 0, part: 0, match: 0 },
      lastOrdinal: { message: 8, part: 0, match: 0 },
      label: "graph",
      source: { kind: "assistant" },
    });
    expect(response.links).toEqual([...response.links].sort((left, right) =>
      left.lastOrdinal.message - right.lastOrdinal.message
      || left.lastOrdinal.part - right.lastOrdinal.part
      || left.lastOrdinal.match - right.lastOrdinal.match
      || left.id.localeCompare(right.id),
    ));
    expect(response.links.find((link) => link.target === "file://localhost/tmp/a.txt")?.occurrences).toBe(3);
    expect(response.links.filter((link) => link.kind === "url" && link.target === "https://example.test/graph")).toHaveLength(1);
    expect(response.links.map((link) => link.target)).toEqual(expect.arrayContaining(["relative.txt", "../outside.txt", "/tmp/tool-graph.txt", "/tmp/full-output.log", "/tmp/custom.txt", "/tmp/compaction.txt", "/tmp/branch.txt"]));
    expect(response.links.find((link) => link.target === "/tmp/tool-graph.txt")?.source).toMatchObject({ kind: "tool", toolName: "read" });
    expect((await service.sessionLinks({ id: "full-session-id", cwd: "/repo" })).readRevision).toBe(2);
    await service.dispose();
  });

  it("reports -1 for an empty branch watermark", async () => {
    const { service } = serviceWith("empty-branch", []);
    try {
      const response = await service.sessionLinks({ id: "empty-branch", cwd: "/repo" });
      expect(response.messageCount).toBe(0);
      expect(response.oldestScannedIndex).toBe(-1);
    } finally {
      await service.dispose();
    }
  });

  it("round-trips producer message ordinals at and beyond the first thousand messages through the client parser", async () => {
    const branch = [
      ...Array.from({ length: 1000 }, (_, index) => assistant("history", `history-${String(index)}`)),
      assistant(pmCitationMessage.content, "citation-at-message-1000"),
    ];
    const { service } = serviceWith("producer-parser-boundary", branch);

    try {
      const produced = await service.sessionLinks({ id: "producer-parser-boundary", cwd: "/repo" });
      const parsed = parseSessionLinksResponse(produced);
      const progressLink = parsed.links.find((link) => link.target === progressPath);
      expect(produced.messageCount).toBe(1001);
      expect(progressLink).toMatchObject({
        firstOrdinal: { message: 1000, part: 0, match: 0 },
        lastOrdinal: { message: 1000, part: 0, match: 0 },
        verification: { ordinal: { message: 1000, part: 0, match: 0 } },
      });
    } finally {
      await service.dispose();
    }
  });

  it("preserves assistant evidence across later tool citations and replaces it with newer assistant evidence", async () => {
    const citation = `[graph](${progressPath})\nFingerprint: sha256:${F}`;
    const toolCitation = {
      role: "toolResult",
      toolName: "read",
      content: [{ type: "text", text: `[read](${progressPath})` }],
    };
    const throughTool = serviceWith("tool-evidence", [assistant(citation), message(toolCitation, "tool")]);
    const retained = await throughTool.service.sessionLinks({ id: "tool-evidence", cwd: "/repo" });
    expect(retained.links[0]).toMatchObject({
      occurrences: 2,
      source: { kind: "tool", toolName: "read" },
      verification: { digest: D, fingerprint: F, ordinal: { message: 0, part: 0, match: 0 } },
    });
    await throughTool.service.dispose();

    const newerFingerprint = "a".repeat(64);
    const updated = serviceWith("newer-evidence", [
      assistant(citation),
      message(toolCitation, "tool"),
      assistant(`[graph](${progressPath})\nFingerprint: sha256:${newerFingerprint}`, "newer-assistant"),
    ]);
    const replaced = await updated.service.sessionLinks({ id: "newer-evidence", cwd: "/repo" });
    expect(replaced.links[0]?.verification).toEqual({
      digest: D,
      fingerprint: newerFingerprint,
      ordinal: { message: 2, part: 0, match: 0 },
    });
    await updated.service.dispose();
  });

  it("joins assistant visible parts before extracting adjacent fingerprint evidence", async () => {
    const citation = [
      { type: "text", text: `[graph](${progressPath})` },
      { type: "text", text: `Fingerprint: sha256:${F}` },
    ];
    const { service } = serviceWith("split-evidence", [assistant(citation)]);
    try {
      const response = await service.sessionLinks({ id: "split-evidence", cwd: "/repo" });
      expect(response.links[0]?.verification).toEqual({
        digest: D,
        fingerprint: F,
        ordinal: { message: 0, part: 0, match: 0 },
      });
    } finally {
      await service.dispose();
    }
  });

  it("rejects prefix lookups when the resolved id is not byte-equal", async () => {
    const { service } = serviceWith("prefix", [], { resolvedId: "prefix-session-id" });
    await expect(service.sessionLinks({ id: "prefix", cwd: "/repo" })).rejects.toMatchObject({ code: "session-mismatch" });
    await expect(service.sessionLocator({ id: "prefix", cwd: "/repo" })).rejects.toMatchObject({ code: "session-mismatch" });
    await service.dispose();
  });

  it("enforces the 400-row bound", async () => {
    const branch = Array.from({ length: 401 }, (_, index) => assistant(`[x](/tmp/row-${String(index)}.txt)`, `m${String(index)}`));
    const { service } = serviceWith("row-bound", branch);
    const response = await service.sessionLinks({ id: "row-bound", cwd: "/repo" });
    expect(response.links).toHaveLength(400);
    expect(response.truncated).toBe(true);
    expect(response.oldestScannedIndex).toBe(0);
    await service.dispose();
  });

  it("enforces the 256 KiB per-message UTF-8 bound", async () => {
    const content = `/tmp/kept.txt ${"x".repeat(256 * 1024)} /tmp/after-limit.txt`;
    const { service } = serviceWith("message-bound", [assistant(content)]);
    const response = await service.sessionLinks({ id: "message-bound", cwd: "/repo" });
    expect(response.truncated).toBe(true);
    expect(response.oldestScannedIndex).toBe(0);
    expect(response.links.map((link) => link.target)).toEqual(["/tmp/kept.txt"]);
    await service.dispose();
  });

  it("enforces the 64 MiB total projected-byte bound", async () => {
    const content = `/tmp/total.txt ${"x".repeat(256 * 1024 - 15)}`;
    const branch = Array.from({ length: 258 }, (_, index) => assistant(content, `m${String(index)}`));
    const { service } = serviceWith("total-bound", branch);
    const response = await service.sessionLinks({ id: "total-bound", cwd: "/repo" });
    expect(response.truncated).toBe(true);
    expect(response.oldestScannedIndex).toBe(1);
    await service.dispose();
  }, 15_000);

  it("enforces the 1,000 visible-part bound", async () => {
    const content = Array.from({ length: 1001 }, () => ({ type: "text", text: "/tmp/repeated-part.txt" }));
    const { service } = serviceWith("parts-bound", [message({ role: "assistant", content }, "parts")]);
    const response = await service.sessionLinks({ id: "parts-bound", cwd: "/repo" });
    expect(response.truncated).toBe(true);
    expect(response.oldestScannedIndex).toBe(0);
    expect(response.links.every((link) => link.firstOrdinal.part < 1000)).toBe(true);
    expect(response.links[0]?.occurrences).toBe(1000);
    await service.dispose();
  });

  it("enforces the 1,000 matches-per-part bound", async () => {
    const content = Array.from({ length: 1001 }, () => "/tmp/repeated-match.txt").join(" ");
    const { service } = serviceWith("matches-bound", [assistant(content)]);
    const response = await service.sessionLinks({ id: "matches-bound", cwd: "/repo" });
    expect(response.truncated).toBe(true);
    expect(response.oldestScannedIndex).toBe(0);
    expect(response.links.every((link) => link.firstOrdinal.match < 1000)).toBe(true);
    expect(response.links[0]?.occurrences).toBe(1000);
    await service.dispose();
  });

  it("stops when the injected clock reaches the 60-second deadline", async () => {
    let clockCalls = 0;
    const now = () => {
      clockCalls += 1;
      return new Date(clockCalls < 4 ? 0 : 60_000);
    };
    const { service } = serviceWith("deadline", [assistant("/tmp/old.txt"), assistant("/tmp/new.txt")], { now });
    const response = await service.sessionLinks({ id: "deadline", cwd: "/repo" });
    expect(response.truncated).toBe(true);
    expect(response.oldestScannedIndex).toBe(0);
    await service.dispose();
  });

  it("rejects cancellation while a large scan is yielding", async () => {
    const content = `/tmp/repeated.txt ${"x".repeat(100_000)}`;
    const branch = Array.from({ length: 256 }, (_, index) => assistant(content, `large-${String(index)}`));
    const aborted = new AbortController();
    let scheduled = false;
    const now = () => {
      if (!scheduled) {
        scheduled = true;
        setImmediate(() => { aborted.abort(new Error("scan stopped during scan")); });
      }
      return new Date(0);
    };
    const { service } = serviceWith("yielding-cancellation", branch, { now });
    const scan = service.sessionLinks({ id: "yielding-cancellation", cwd: "/repo" }, aborted.signal);
    await expect(scan).rejects.toThrow("scan stopped during scan");
    await service.dispose();
  }, 15_000);

  it("continues after per-part and per-message limits", async () => {
    const repeated = Array.from({ length: 1001 }, () => "/tmp/repeated-limit.txt").join(" ");
    const newest = message({
      role: "assistant",
      content: [
        { type: "text", text: repeated },
        { type: "text", text: "/tmp/next-part.txt" },
      ],
    }, "newest");
    const byteLimited = assistant(`/tmp/newest-kept.txt ${"x".repeat(256 * 1024)} /tmp/newest-after.txt`, "byte-limited");
    const { service: partService } = serviceWith("part-limit", [assistant("/tmp/older.txt", "older"), newest]);
    const partResponse = await partService.sessionLinks({ id: "part-limit", cwd: "/repo" });
    expect(partResponse.truncated).toBe(true);
    expect(partResponse.links.find((link) => link.target === "/tmp/repeated-limit.txt")?.occurrences).toBe(1000);
    expect(partResponse.links.map((link) => link.target)).toEqual(expect.arrayContaining(["/tmp/next-part.txt", "/tmp/older.txt"]));
    await partService.dispose();

    const { service: byteService } = serviceWith("message-limit", [assistant("/tmp/older-after-message.txt", "older"), byteLimited]);
    const byteResponse = await byteService.sessionLinks({ id: "message-limit", cwd: "/repo" });
    expect(byteResponse.truncated).toBe(true);
    expect(byteResponse.links.map((link) => link.target)).toEqual(expect.arrayContaining(["/tmp/newest-kept.txt", "/tmp/older-after-message.txt"]));
    expect(byteResponse.links.map((link) => link.target)).not.toContain("/tmp/newest-after.txt");
    expect(byteResponse.oldestScannedIndex).toBe(0);
    await byteService.dispose();

    const { service: partsService } = serviceWith("parts-limit", [
      assistant("/tmp/older-after-parts.txt", "older"),
      message({
        role: "assistant",
        content: Array.from({ length: 1001 }, () => ({ type: "text", text: "/tmp/repeated-part-limit.txt" })),
      }, "parts"),
    ]);
    const partsResponse = await partsService.sessionLinks({ id: "parts-limit", cwd: "/repo" });
    expect(partsResponse.truncated).toBe(true);
    expect(partsResponse.links.map((link) => link.target)).toEqual(expect.arrayContaining(["/tmp/repeated-part-limit.txt", "/tmp/older-after-parts.txt"]));
    expect(partsResponse.links.find((link) => link.target === "/tmp/repeated-part-limit.txt")?.occurrences).toBe(1000);
    expect(partsResponse.oldestScannedIndex).toBe(0);
    await partsService.dispose();
  });

  it("carries assistant evidence across visible text parts", async () => {
    const { service } = serviceWith("split-evidence", [assistant([
      { type: "text", text: `[graph](${progressPath})\n` },
      { type: "text", text: `Fingerprint: sha256:${F}` },
    ])]);
    const response = await service.sessionLinks({ id: "split-evidence", cwd: "/repo" });
    expect(response.links[0]).toMatchObject({
      verification: { digest: D, fingerprint: F, ordinal: { message: 0, part: 0, match: 0 } },
    });
    await service.dispose();
  });

  it("rejects a pre-aborted empty scan", async () => {
    const { service } = serviceWith("empty-aborted", []);
    const aborted = new AbortController();
    aborted.abort(new Error("empty scan stopped"));
    await expect(service.sessionLinks({ id: "empty-aborted", cwd: "/repo" }, aborted.signal)).rejects.toThrow("empty scan stopped");
    await service.dispose();
  });
});
