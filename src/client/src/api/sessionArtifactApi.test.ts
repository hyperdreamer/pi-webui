import { beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalSessionLinkTarget, extractSessionLinks } from "../../../shared/sessionLinks";
import type { PluginSessionLink } from "../plugins/types";
import { sessionsApi } from "./clients";
import { requestJson } from "./http";

vi.mock("./http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./http")>();
  return { ...actual, requestJson: vi.fn() };
});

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

const link = (input: { target: string; kind: "file" | "url"; filePath?: string }): PluginSessionLink => ({
  id: `${input.kind}\u0000${input.target}`,
  target: input.target,
  ...(input.filePath === undefined ? {} : { filePath: input.filePath }),
  kind: input.kind,
  occurrences: 1,
  firstOrdinal: { message: 1, part: 0, match: 0 },
  lastOrdinal: { message: 1, part: 0, match: 0 },
  sessionId: "session-1",
  branchEpoch: 1,
  source: { kind: "assistant" },
});

const lastArtifactRequestPath = (): string => String(vi.mocked(requestJson).mock.calls.at(-1)?.[0]);

describe("sessionsApi session artifacts", () => {
  beforeEach(() => {
    vi.mocked(requestJson).mockReset();
  });

  it("uses canonical file paths and preserves the original display target", async () => {
    vi.mocked(requestJson).mockResolvedValue({ status: 200, body: successBody });
    const fileLink = link({ target: "file://localhost/tmp/a.txt", kind: "file" });

    await sessionsApi.artifactRead(fileLink, "local", "/repo with spaces", false);
    expect(requestJson).toHaveBeenCalledWith(
      "api/machines/local/session-artifacts/session-1?cwd=%2Frepo+with+spaces&path=%2Ftmp%2Fa.txt",
      expect.anything(),
    );

    const fragmentLink = link({ target: "/tmp/a.txt#section", kind: "file" });
    await sessionsApi.artifactRead(fragmentLink, "local", "/repo", false);
    expect(lastArtifactRequestPath()).toContain("path=%2Ftmp%2Fa.txt");
    expect(fragmentLink.target).toBe("/tmp/a.txt#section");

    const encodedLocal = extractSessionLinks("/tmp/a%23b.txt")[0];
    expect(encodedLocal).toMatchObject({ target: "/tmp/a#b.txt", filePath: "/tmp/a#b.txt", kind: "file" });
    if (encodedLocal === undefined) throw new Error("Expected an encoded local file link");
    const encodedLocalLink = link(encodedLocal);
    expect(canonicalSessionLinkTarget(encodedLocalLink.target, encodedLocalLink.filePath)?.path).toBe("/tmp/a#b.txt");
    await sessionsApi.artifactRead(encodedLocalLink, "local", "/repo", false);
    expect(lastArtifactRequestPath()).toContain("path=%2Ftmp%2Fa%23b.txt");

    const extracted = extractSessionLinks("file:///tmp/a%252520b.txt")[0];
    expect(extracted).toMatchObject({ target: "file:///tmp/a%2520b.txt", kind: "file" });
    if (extracted === undefined) throw new Error("Expected an extracted file link");
    const encodedLink = link(extracted);
    expect(canonicalSessionLinkTarget(encodedLink.target)?.path).toBe("/tmp/a%2520b.txt");
    await sessionsApi.artifactRead(encodedLink, "local", "/repo", false);
    expect(lastArtifactRequestPath()).toContain("path=%2Ftmp%2Fa%252520b.txt");
    await sessionsApi.artifactProbe(encodedLink, "local", "/repo", 8192);
    expect(lastArtifactRequestPath()).toContain("path=%2Ftmp%2Fa%252520b.txt");
  });

  it("rejects a truncated artifact read and retains truncation for probes", async () => {
    vi.mocked(requestJson).mockResolvedValue({ status: 200, body: { ...successBody, truncated: true } });
    const fileLink = link({ target: "/tmp/a.txt", kind: "file" });

    await expect(sessionsApi.artifactRead(fileLink, "local", "/repo", false)).resolves.toMatchObject({
      ok: false,
      error: { code: "unavailable", status: 200 },
    });
    await expect(sessionsApi.artifactProbe(fileLink, "local", "/repo", 8192)).resolves.toMatchObject({
      ok: true,
      text: successBody.content,
      truncated: true,
    });
  });

  it("preserves nested errors and maps transport failures", async () => {
    vi.mocked(requestJson).mockResolvedValueOnce({ status: 403, body: deniedBody });
    await expect(sessionsApi.artifactRead(link({ target: "/outside/denied.txt", kind: "file" }), "local", "/repo", false)).resolves.toMatchObject({
      ok: false,
      error: { code: "denied", status: 403 },
    });

    vi.mocked(requestJson).mockRejectedValueOnce(new Error("network down"));
    await expect(sessionsApi.artifactRead(link({ target: "/tmp/a.txt", kind: "file" }), "local", "/repo", false)).resolves.toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
  });

  it("does not request malformed file targets and uses URL targets directly", async () => {
    vi.mocked(requestJson).mockResolvedValue({ status: 200, body: successBody });
    const malformed = await sessionsApi.artifactRead(link({ target: "file://other-host/tmp/a.txt", kind: "file" }), "local", "/repo", false);
    expect(malformed).toMatchObject({ ok: false, error: { code: "malformed", message: "The link is not a valid file or URL target." } });
    expect(requestJson).not.toHaveBeenCalled();

    await sessionsApi.artifactProbe(link({ target: "https://example.test/a.txt#section", kind: "url" }), "local", "/repo", 8192);
    expect(lastArtifactRequestPath()).toContain("path=https%3A%2F%2Fexample.test%2Fa.txt%23section");
  });
});
