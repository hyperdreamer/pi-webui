import { describe, expect, it } from "vitest";
import type { PluginSessionLink } from "../plugins/types";
import { parseSessionArtifactProbeResponse, parseSessionArtifactResponse, parseSessionLinksResponse } from "./parsers";
import { parseSessionArtifactResponse as parsePublicSessionArtifactResponse } from "../api";

const successBody = {
  path: "extensionless-graph",
  content: "PROGRESS 1/2\n├─ build done\n",
  size: 30,
  modifiedAt: "2026-11-22T00:00:00.000Z",
  sha256: "a".repeat(64),
  mediaType: "text/plain",
  truncated: false,
};

const deniedBody = {
  error: {
    code: "denied",
    message: "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.",
  },
};

const malformedPlainBody = { error: "plain text is not accepted" };

const link = (input: { target: string; kind: "file" | "url" }): PluginSessionLink => ({
  id: `${input.kind}\u0000${input.target}`,
  target: input.target,
  kind: input.kind,
  occurrences: 1,
  firstOrdinal: { message: 1, part: 0, match: 0 },
  lastOrdinal: { message: 1, part: 0, match: 0 },
  sessionId: "session-1",
  branchEpoch: 1,
  source: { kind: "assistant" },
});

describe("parseSessionArtifactResponse", () => {
  it("parses nested success and error responses", () => {
    const fileLink = link({ target: "/tmp/a.txt", kind: "file" });

    expect(parseSessionArtifactResponse(successBody, fileLink, 200)).toMatchObject({
      ok: true,
      link: fileLink,
      text: successBody.content,
      size: successBody.size,
      sha256: successBody.sha256,
      modifiedAt: successBody.modifiedAt,
      mediaType: successBody.mediaType,
    });
    const success = parseSessionArtifactResponse(successBody, fileLink, 200);
    expect(success.ok).toBe(true);
    if (success.ok) expect(typeof success.fetchedAt).toBe("string");
    expect(parseSessionArtifactResponse(deniedBody, fileLink, 403)).toEqual({
      ok: false,
      link: fileLink,
      error: {
        code: "denied",
        message: deniedBody.error.message,
        status: 403,
      },
    });
    expect(parseSessionArtifactResponse(malformedPlainBody, fileLink, 502)).toEqual({
      ok: false,
      link: fileLink,
      error: { code: "unavailable", message: "The session or file service is unavailable.", status: 502 },
    });
  });

  it.each([
    ["full read", parseSessionArtifactResponse],
    ["probe", parseSessionArtifactProbeResponse],
  ] as const)("accepts optional media metadata for a %s", (_mode, parse) => {
    const fileLink = link({ target: "/tmp/a.txt", kind: "file" });
    const body: Record<string, unknown> = { ...successBody };
    delete body["mediaType"];

    const result = parse(body, fileLink, 200);
    expect(result).toMatchObject({ ok: true, text: successBody.content });
    expect(result).not.toHaveProperty("mediaType");
    expect(parse(successBody, fileLink, 200)).toMatchObject({ ok: true, mediaType: "text/plain" });
    for (const mediaType of [null, 42, false, {}, []]) {
      expect(parse({ ...successBody, mediaType }, fileLink, 200)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    }
  });

  it("rejects a truncated full-read body while accepting the same probe prefix", () => {
    const fileLink = link({ target: "/tmp/a.txt", kind: "file" });
    const prefix = { ...successBody, truncated: true };

    expect(parseSessionArtifactResponse(prefix, fileLink, 200)).toEqual({
      ok: false,
      link: fileLink,
      error: { code: "unavailable", message: "The session or file service is unavailable.", status: 200 },
    });
    expect(parseSessionArtifactProbeResponse(prefix, fileLink, 200)).toMatchObject({
      ok: true,
      text: prefix.content,
      truncated: true,
    });
  });

  it("fills omitted nested status and rejects malformed success bodies", () => {
    const fileLink = link({ target: "/tmp/a.txt", kind: "file" });

    expect(parseSessionArtifactResponse({ error: { code: "not-found", message: "Missing" } }, fileLink, 404)).toEqual({
      ok: false,
      link: fileLink,
      error: { code: "not-found", message: "Missing", status: 404 },
    });
    expect(parseSessionArtifactResponse({ ...successBody, sha256: "bad" }, fileLink, 200)).toEqual({
      ok: false,
      link: fileLink,
      error: { code: "unavailable", message: "The session or file service is unavailable.", status: 200 },
    });
  });

  it("accepts producer message ordinals at and beyond the first thousand messages", () => {
    const producerResponse = {
      contractVersion: 1,
      sessionId: "session-1",
      cwd: "/repo",
      seq: 1,
      readRevision: 1,
      messageCount: 1001,
      links: [{
        id: "file\u0000/tmp/a.txt",
        target: "/tmp/a.txt",
        kind: "file" as const,
        occurrences: 1,
        firstOrdinal: { message: 1000, part: 0, match: 0 },
        lastOrdinal: { message: 1000, part: 0, match: 0 },
        sessionId: "session-1",
        source: { kind: "assistant" as const },
        verification: {
          digest: "a".repeat(64),
          ordinal: { message: 1000, part: 0, match: 0 },
        },
      }],
      truncated: false,
      oldestScannedIndex: 0,
    };

    const parsed = parseSessionLinksResponse(producerResponse);
    expect(parsed.links[0]).toMatchObject({
      firstOrdinal: { message: 1000 },
      verification: { ordinal: { message: 1000 } },
    });
  });

  it("exports the artifact parser through the client API barrel", () => {
    const fileLink = link({ target: "/tmp/a.txt", kind: "file" });
    expect(parsePublicSessionArtifactResponse(successBody, fileLink, 200)).toMatchObject({
      ok: true,
      link: fileLink,
      text: successBody.content,
    });
    expect(parsePublicSessionArtifactResponse(deniedBody, fileLink, 403)).toMatchObject({
      ok: false,
      link: fileLink,
      error: { code: "denied", status: 403 },
    });
  });
});
