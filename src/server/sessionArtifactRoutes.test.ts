import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, stat as fileStat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PiWebUiConfigService } from "./configRoutes.js";
import { ProjectService } from "./projects/projectService.js";
import { ProjectStore } from "./storage/projectStore.js";
import { WorkspaceService } from "./workspaces/workspaceService.js";
import type { PiWebUiConfigResponse, PiWebUiPathAccessConfig, SessionLocatorResponse } from "../shared/apiTypes.js";
import { canonicalSessionLinkTarget, extractSessionLinks } from "../shared/sessionLinks.js";
import { sessionsApi } from "../client/src/api/clients.js";
import type { PluginSessionLink } from "../client/src/plugins/types.js";
import { registerSessionArtifactRoutes } from "./sessionArtifactRoutes.js";
import {
  AbortedError,
  readExactSessionArtifact,
  readSessionArtifactPrefix,
  readWithInjectedOpen,
  type ArtifactReadHandle,
} from "./sessionArtifactReader.js";
import type { SessionProxyDaemon } from "./sessiond/sessionProxyRoutes.js";
import { PathAccessRootError, type ResolvedPathAccessTarget } from "./workspaces/pathAccessPolicy.js";

const utf8Graph = "PROGRESS 2/3\n├─ contracts done\n└─ tests pending\n";
const unsupportedMessage = "This target cannot be displayed as a text graph.";
const deniedMessage = "PI WEBUI is not allowed to read this path. Add its root under Settings → General → External path access.";

let tempRoot: string;
let workspaceRoot: string;
let externalRoot: string;
let deniedRoot: string;
let app: FastifyInstance | undefined;

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "pi-webui-session-artifacts-"));
  workspaceRoot = join(tempRoot, "workspace");
  externalRoot = join(tempRoot, "external");
  deniedRoot = join(tempRoot, "denied");
  await mkdir(workspaceRoot);
  await mkdir(externalRoot);
  await mkdir(deniedRoot);
  await writeFile(join(workspaceRoot, "extensionless-graph"), Buffer.from("\ufeff" + utf8Graph, "utf8"));
  await writeFile(join(workspaceRoot, "nul.txt"), Buffer.from([0x67, 0x00, 0x72, 0x61, 0x70, 0x68]));
  await writeFile(join(workspaceRoot, "invalid-utf8.txt"), Buffer.from([0xc3, 0x28]));
  await mkdir(join(workspaceRoot, "directory"));
  await writeFile(join(externalRoot, "allowed.txt"), Buffer.from("allowed", "utf8"));
  await writeFile(join(externalRoot, "space file.txt"), Buffer.from("space", "utf8"));
  await writeFile(join(externalRoot, "a%20b.txt"), Buffer.from("encoded target", "utf8"));
  await writeFile(join(deniedRoot, "denied.txt"), Buffer.from("denied", "utf8"));
  await writeFile(join(deniedRoot, "outside.txt"), Buffer.from("outside secret", "utf8"));
  await writeFile(join(workspaceRoot, "fullOutputPath"), Buffer.from("ordinary file-shaped link", "utf8"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  if (app !== undefined) await app.close();
  app = undefined;
  await rm(tempRoot, { recursive: true, force: true });
});

describe("session artifact reader", () => {
  it("reads exact UTF-8 bytes including a BOM and hashes those bytes", async () => {
    const response = await readExactSessionArtifact(workspaceRoot, "extensionless-graph", undefined);
    const bytes = Buffer.from("\ufeff" + utf8Graph, "utf8");

    expect(response).toMatchObject({
      path: "extensionless-graph",
      content: "\ufeff" + utf8Graph,
      size: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      truncated: false,
      mediaType: "text/plain",
    });
  });

  it("rejects binary, malformed, non-regular, and oversized full reads", async () => {
    await expect(readExactSessionArtifact(workspaceRoot, "nul.txt", undefined)).rejects.toThrow("unsupported");
    await expect(readExactSessionArtifact(workspaceRoot, "invalid-utf8.txt", undefined)).rejects.toThrow(unsupportedMessage);
    await expect(readExactSessionArtifact(workspaceRoot, "directory", undefined)).rejects.toThrow("not a regular file");

    await writeFile(join(workspaceRoot, "large.txt"), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    await expect(readExactSessionArtifact(workspaceRoot, "large.txt", undefined)).rejects.toThrow("too-large");
    await expect(readSessionArtifactPrefix(workspaceRoot, "large.txt", undefined, 1_048_576)).resolves.toMatchObject({
      size: 1_048_576,
      truncated: true,
      content: "a".repeat(1_048_576),
    });
  });

  it("rejects an opened handle whose identity changed outside the authorized target", async () => {
    const swappedHandle = await open(join(deniedRoot, "outside.txt"), "r");

    await expect(readWithInjectedOpen(workspaceRoot, "extensionless-graph", undefined, undefined, swappedHandle)).rejects.toThrow("denied");
  });

  it("trims an incomplete trailing UTF-8 sequence from a probe", async () => {
    const maxBytes = 1_048_576;
    const completeBytes = Buffer.alloc(maxBytes - 1, 0x61);
    await writeFile(join(workspaceRoot, "straddled.txt"), Buffer.concat([completeBytes, Buffer.from("é", "utf8"), Buffer.from("tail", "utf8")]));

    const response = await readSessionArtifactPrefix(workspaceRoot, "straddled.txt", undefined, maxBytes);

    expect(response).toMatchObject({
      content: "a".repeat(maxBytes - 1),
      size: maxBytes - 1,
      sha256: createHash("sha256").update(completeBytes).digest("hex"),
      truncated: true,
    });
  });

  it("reads the exact cited file when delimiters and escapes differ", async () => {
    const files = new Map([
      ["a#b.txt", "hash"], ["a?b.txt", "question"], ["a%23b.txt", "percent-hash"],
      ["a%3Fb.txt", "percent-question"], ["a%23b%FF.txt", "invalid-utf8"], ["a", "fragment-base"],
    ]);
    for (const [name, content] of files) await writeFile(join(workspaceRoot, name), content);
    const cases = [
      [`file://${workspaceRoot}/a%23b.txt`, "hash"],
      [`file://${workspaceRoot}/a%3Fb.txt`, "question"],
      [`file://${workspaceRoot}/a%2523b.txt`, "percent-hash"],
      [`file://${workspaceRoot}/a%253Fb.txt`, "percent-question"],
      [`${workspaceRoot}/a%23b.txt`, "hash"],
      [`${workspaceRoot}/a?b.txt`, "question"],
      [`${workspaceRoot}/a#b.txt`, "fragment-base"],
      [`${workspaceRoot}/a%23b%FF.txt`, "invalid-utf8"],
    ];
    for (const [citation, expected] of cases) {
      if (citation === undefined) throw new Error("missing citation");
      const match = extractSessionLinks(citation)[0];
      if (match === undefined) throw new Error(`No match for ${citation}`);
      const canonical = canonicalSessionLinkTarget(match.target);
      if (canonical === undefined) throw new Error(`No canonical target for ${citation}`);
      const response = await readExactSessionArtifact(workspaceRoot, canonical.path.slice(workspaceRoot.length + 1), undefined);
      expect(response.content, citation).toBe(expected);
    }
  });

  it("uses the opened size and detects growth during a full read", async () => {
    const path = join(workspaceRoot, "growing.txt");
    await writeFile(path, "a");
    const opened = await open(path, "r");
    let statCalls = 0;
    const growingBeforeStat: ArtifactReadHandle = {
      stat: async () => {
        statCalls += 1;
        if (statCalls === 1) await writeFile(path, Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
        return opened.stat();
      },
      read: opened.read.bind(opened),
      close: opened.close.bind(opened),
    };
    await expect(readWithInjectedOpen(workspaceRoot, "growing.txt", undefined, undefined, growingBeforeStat)).rejects.toThrow("too-large");

    await writeFile(path, "abc");
    const second = await open(path, "r");
    const growingDuringRead: ArtifactReadHandle = {
      stat: second.stat.bind(second),
      read: async (buffer, offset, length, position) => {
        const result = await second.read(buffer, offset, length, position);
        await writeFile(path, "abcdef");
        return result;
      },
      close: second.close.bind(second),
    };
    await expect(readWithInjectedOpen(workspaceRoot, "growing.txt", undefined, undefined, growingDuringRead)).rejects.toThrow("unavailable");
    await expect(readExactSessionArtifact(workspaceRoot, "growing.txt", undefined)).resolves.toMatchObject({ content: "abcdef", size: 6, truncated: false });
  });

  it("closes an opened handle when cancellation is observed after an asynchronous read", async () => {
    const aborted = new AbortController();
    const handleClose = vi.fn(() => Promise.resolve());
    const fileStats = await fileStat(join(workspaceRoot, "extensionless-graph"));
    const handle: ArtifactReadHandle = {
      stat: vi.fn(() => Promise.resolve(fileStats)),
      read: vi.fn(() => {
        aborted.abort();
        return Promise.resolve({ bytesRead: 1 });
      }),
      close: handleClose,
    };

    await expect(readWithInjectedOpen(workspaceRoot, "extensionless-graph", undefined, aborted.signal, handle)).rejects.toBeInstanceOf(AbortedError);
    expect(handleClose).toHaveBeenCalledOnce();
  });
});

describe("session artifact route", () => {
  it("reads discovered space-bearing and delimiter-bearing destinations through the file adapter", async () => {
    await mkdir(join(workspaceRoot, "relative dir"));
    await writeFile(join(workspaceRoot, "relative dir", "a.txt"), utf8Graph);
    for (const [name, content] of [["a#b.txt", "hash"], ["a?b.txt", "question"], ["a%23b.txt", "percent-hash"], ["a%3Fb.txt", "percent-question"], ["a", "fragment-base"]]) {
      if (name === undefined || content === undefined) throw new Error("Missing delimiter file");
      await writeFile(join(externalRoot, name), content);
    }
    const routeApp = Fastify();
    app = routeApp;
    registerSessionArtifactRoutes(
      routeApp,
      new ProjectService(new ProjectStore(join(tempRoot, "projects.json"))),
      new WorkspaceService(),
      createDaemon(() => Promise.resolve({ contractVersion: 1, sessionId: "session-full", cwd: workspaceRoot })),
      artifactConfig(),
      ["/api", "/api/machines/local"],
    );
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/" });
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      const response = await routeApp.inject({ method: "GET", url: url.pathname + url.search });
      return new Response(response.body, { status: response.statusCode, headers: { "content-type": "application/json" } });
    });
    const absolutePath = join(externalRoot, "space file.txt");
    const encodedPath = absolutePath.replaceAll(" ", "%20");
    const cases = [
      [`[graph](<${absolutePath}>)`, "space"],
      [`[graph](<${encodedPath}>)`, "space"],
      [encodedPath, "space"],
      ["[graph](<relative dir/a.txt>)", utf8Graph],
      [`file://${externalRoot}/a%23b.txt`, "hash"],
      [`file://${externalRoot}/a%3Fb.txt`, "question"],
      [`file://${externalRoot}/a%2523b.txt`, "percent-hash"],
      [`file://${externalRoot}/a%253Fb.txt`, "percent-question"],
      [`${externalRoot}/a%23b.txt`, "hash"],
      [`${externalRoot}/a#b.txt`, "fragment-base"],
    ] as const;
    for (const [citation, content] of cases) {
      const matches = extractSessionLinks(citation);
      expect(matches, citation).toHaveLength(1);
      const match = matches[0];
      if (match === undefined) throw new Error(`No discovered link for ${citation}`);
      const link: PluginSessionLink = {
        ...match,
        id: `file\u0000${match.target}`,
        sessionId: "session-full",
        branchEpoch: 1,
        occurrences: 1,
        firstOrdinal: { message: 0, part: 0, match: 0 },
        lastOrdinal: { message: 0, part: 0, match: 0 },
        source: { kind: "assistant" },
      };
      const response = await sessionsApi.artifactRead(link, "local", workspaceRoot, false);
      expect(response, citation).toMatchObject({
        ok: true,
        text: content,
        size: Buffer.byteLength(content),
        sha256: createHash("sha256").update(content).digest("hex"),
      });
    }
  });

  it("uses the locator cwd before path policy or any file read", async () => {
    const order: string[] = [];
    const locator = vi.fn(() => {
      order.push("locator");
      return Promise.resolve({ contractVersion: 1 as const, sessionId: "session-full", cwd: workspaceRoot });
    });
    const resolve = vi.fn((cwd: string, path: string, pathAccess: PiWebUiPathAccessConfig | undefined): Promise<ResolvedPathAccessTarget> => {
      order.push("resolve");
      void pathAccess;
      return Promise.resolve({ kind: "workspace", root: cwd, target: join(cwd, path), displayPath: path });
    });
    const readExact = vi.fn((cwd: string, path: string, pathAccess: PiWebUiPathAccessConfig | undefined, signal?: AbortSignal) => {
      void signal;
      return resolve(cwd, path, pathAccess).then((target) => ({ path: target.displayPath, content: "ok", size: 2, modifiedAt: new Date(0).toISOString(), sha256: "a".repeat(64), truncated: false }));
    });
    app = createRouteApp({ locator, readExact });

    const response = await app.inject({
      method: "GET",
      url: "/api/session-artifacts/session-full?cwd=%2Funtrusted%2Fhint&path=extensionless-graph",
    });

    expect(order).toEqual(["locator", "resolve"]);
    expect(locator).toHaveBeenCalledOnce();
    expect(readExact).toHaveBeenCalledWith(workspaceRoot, "extensionless-graph", expect.objectContaining({ allowedPaths: [externalRoot] }), expect.any(AbortSignal));
    expect(response.statusCode).toBe(200);
  });

  it("canonicalizes local file targets before requesting the artifact route", async () => {
    await writeFile(join(workspaceRoot, "a%20b.txt"), Buffer.from("encoded workspace target", "utf8"));
    app = createRouteApp({ locator: vi.fn(() => Promise.resolve({ contractVersion: 1 as const, sessionId: "session-full", cwd: workspaceRoot })) });

    const rawTargets = [
      `file://localhost${workspaceRoot}/extensionless-graph`,
      `${workspaceRoot}/extensionless-graph#section`,
    ];
    for (const rawTarget of rawTargets) {
      const canonical = canonicalSessionLinkTarget(rawTarget);
      if (canonical === undefined) throw new Error(`Expected a local target: ${rawTarget}`);
      const response = await app.inject({
        method: "GET",
        url: `/api/session-artifacts/session-full?cwd=%2Funtrusted-hint&path=${encodeURIComponent(canonical.path.startsWith(`${workspaceRoot}/`) ? canonical.path.slice(workspaceRoot.length + 1) : canonical.path)}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ path: "extensionless-graph", content: "\ufeff" + utf8Graph, truncated: false });
      expect(canonical.target).toBe(rawTarget);
    }

    const encodedTarget = `file://${workspaceRoot}/a%2520b.txt`;
    const adapterPath = canonicalSessionLinkTarget(decodeURIComponent(encodedTarget))?.path;
    expect(adapterPath).toBe(join(workspaceRoot, "a%20b.txt"));
    const encodedRoutePath = adapterPath === undefined
      ? ""
      : adapterPath.startsWith(`${workspaceRoot}/`)
        ? adapterPath.slice(workspaceRoot.length + 1)
        : adapterPath;
    const encodedResponse = await app.inject({
      method: "GET",
      url: `/api/session-artifacts/session-full?cwd=%2Funtrusted-hint&path=${encodeURIComponent(encodedRoutePath)}`,
    });
    expect(encodedResponse.statusCode).toBe(200);
    expect(encodedResponse.json()).toMatchObject({ path: "a%20b.txt", content: "encoded workspace target" });
  });

  it("aborts an in-flight route read when the browser closes the reply", async () => {
    const locatorResult = deferred<SessionLocatorResponse>();
    const readStarted = deferred<undefined>();
    let capturedReply: FastifyReply | undefined;
    let daemonSignal: AbortSignal | undefined;
    let readSignal: AbortSignal | undefined;
    let sends = 0;
    const handleClose = vi.fn(() => Promise.resolve());
    const fileStats = await fileStat(join(workspaceRoot, "extensionless-graph"));
    const handle: ArtifactReadHandle = {
      stat: vi.fn(() => Promise.resolve(fileStats)),
      read: vi.fn(() => new Promise<{ bytesRead: number }>((resolve) => {
        readStarted.resolve(undefined);
        const signal = readSignal;
        if (signal?.aborted === true) {
          resolve({ bytesRead: 0 });
          return;
        }
        signal?.addEventListener("abort", () => { resolve({ bytesRead: 0 }); }, { once: true });
      })),
      close: handleClose,
    };
    const readExact = vi.fn(async (cwd: string, path: string, pathAccess: PiWebUiPathAccessConfig | undefined, signal?: AbortSignal) => {
      readSignal = signal;
      return readWithInjectedOpen(cwd, path, pathAccess, signal, handle);
    });
    app = createRouteApp({
      locator: () => locatorResult.promise,
      readExact,
      onRequest: (reply) => { capturedReply = reply; },
      onDaemonSignal: (signal) => { daemonSignal = signal; },
      onSend: () => { sends += 1; },
    });

    const responsePromise = app.inject({ method: "GET", url: "/api/session-artifacts/session-full?cwd=%2Funtrusted-hint&path=extensionless-graph" }).catch(() => undefined);
    await vi.waitFor(() => { expect(capturedReply).toBeDefined(); });
    locatorResult.resolve({ contractVersion: 1, sessionId: "session-full", cwd: workspaceRoot });
    await readStarted.promise;
    capturedReply?.raw.emit("close");

    await vi.waitFor(() => { expect(daemonSignal?.aborted).toBe(true); });
    await vi.waitFor(() => { expect(handleClose).toHaveBeenCalledOnce(); });
    await responsePromise;
    expect(sends).toBe(0);
  });

  it("rejects a prefix or mismatched id before any file read", async () => {
    const readFile = vi.fn(readExactSessionArtifact);
    app = createRouteApp({ locator: vi.fn(() => Promise.resolve({ contractVersion: 1 as const, sessionId: "session-full", cwd: workspaceRoot })), readExact: readFile });

    const response = await app.inject({
      method: "GET",
      url: "/api/session-artifacts/session?cwd=%2Fworkspace&path=extensionless-graph",
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: { code: "session-mismatch", message: "This link belongs to a session that is no longer selected." } });
    expect(readFile).not.toHaveBeenCalled();
  });

  it.each(["ENOENT", "ENOTDIR"])("prioritizes a root error carrying %s", async (code) => {
    const error = Object.assign(new PathAccessRootError("root unavailable"), { code });
    app = createRouteApp({
      locator: () => Promise.resolve({ contractVersion: 1, sessionId: "session-full", cwd: workspaceRoot }),
      readExact: () => Promise.reject(error),
    });
    await expectArtifact("path=extensionless-graph", 500, { code: "unavailable", message: "The session or file service is unavailable." });
  });

  it("maps policy, binary, malformed, oversize, and prefix results exactly", async () => {
    app = createRouteApp({ locator: vi.fn(() => Promise.resolve({ contractVersion: 1 as const, sessionId: "session-full", cwd: workspaceRoot })) });

    await expectArtifact("path=" + encodeURIComponent(join(deniedRoot, "denied.txt")), 403, { code: "denied", message: deniedMessage });
    await expectArtifact("path=../outside.txt", 403, { code: "denied", message: deniedMessage });
    await expectArtifact("path=" + encodeURIComponent("bad\u0000path"), 400, { code: "malformed", message: "The request is malformed." });
    await expectArtifact("path=nul.txt", 415, { code: "unsupported", message: unsupportedMessage });
    await expectArtifact("path=invalid-utf8.txt", 415, { code: "unsupported", message: unsupportedMessage });
    await expectArtifact("path=directory", 415, { code: "unsupported", message: unsupportedMessage });
    await expectArtifact("path=missing.txt", 404, { code: "not-found", message: "The linked file was not found." });
    await expectArtifact("path=extensionless-graph&mode=read&maxBytes=1048576", 400, { code: "malformed", message: "The request is malformed." });
    await expectArtifact("path=extensionless-graph&mode=probe", 400, { code: "malformed", message: "The request is malformed." });
    await expectArtifact("path=extensionless-graph&mode=probe&maxBytes=0", 400, { code: "malformed", message: "The request is malformed." });
    await expectArtifact("path=extensionless-graph&mode=probe&maxBytes=not-an-integer", 400, { code: "malformed", message: "The request is malformed." });
    await expectArtifact("path=extensionless-graph&unknown=value", 400, { code: "malformed", message: "The request is malformed." });
    await expectArtifact("path=extensionless-graph&path=other", 400, { code: "malformed", message: "The request is malformed." });

    const full = await app.inject({ method: "GET", url: "/api/session-artifacts/session-full?cwd=%2Frejected-hint&path=extensionless-graph" });
    expect(full.statusCode).toBe(200);
    expect(full.json()).toMatchObject({ path: "extensionless-graph", content: "\ufeff" + utf8Graph, truncated: false });

    const allowed = await app.inject({ method: "GET", url: `/api/session-artifacts/session-full?cwd=%2Frejected-hint&path=${encodeURIComponent(join(externalRoot, "allowed.txt"))}` });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toMatchObject({ path: join(externalRoot, "allowed.txt"), content: "allowed" });

    const encodedTarget = await app.inject({ method: "GET", url: `/api/session-artifacts/session-full?cwd=%2Frejected-hint&path=${encodeURIComponent(join(externalRoot, "a%20b.txt"))}` });
    expect(encodedTarget.statusCode).toBe(200);
    expect(encodedTarget.json()).toMatchObject({ path: join(externalRoot, "a%20b.txt"), content: "encoded target" });

    await writeFile(join(workspaceRoot, "large.txt"), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    await expectArtifact("path=large.txt", 413, { code: "too-large", message: "The linked file is larger than the 2 MiB readable limit." });
    const prefix = await app.inject({ method: "GET", url: "/api/session-artifacts/session-full?cwd=%2Frejected-hint&path=large.txt&mode=probe&maxBytes=1048576" });
    expect(prefix.statusCode).toBe(200);
    expect(prefix.json()).toMatchObject({ size: 1_048_576, truncated: true, content: "a".repeat(1_048_576) });

    const ordinary = await app.inject({ method: "GET", url: "/api/session-artifacts/session-full?cwd=%2Frejected-hint&path=fullOutputPath" });
    expect(ordinary.statusCode).toBe(200);
    expect(ordinary.json()).toMatchObject({ content: "ordinary file-shaped link" });
  });

  it("supports both local aliases and publishes the federated route", async () => {
    const daemon = createDaemon(vi.fn(() => Promise.resolve({ contractVersion: 1 as const, sessionId: "session-full", cwd: workspaceRoot })));
    const projects = new ProjectService(new ProjectStore(join(tempRoot, "projects.json")));
    const workspaces = new WorkspaceService();
    const config = artifactConfig();
    app = Fastify();
    registerSessionArtifactRoutes(app, projects, workspaces, daemon, config, ["/api", "/api/machines/local"]);

    const root = await app.inject({ method: "GET", url: "/api/session-artifacts/session-full?cwd=%2Frejected&path=extensionless-graph" });
    const local = await app.inject({ method: "GET", url: "/api/machines/local/session-artifacts/session-full?cwd=%2Frejected&path=extensionless-graph" });
    expect(root.statusCode).toBe(200);
    expect(local.statusCode).toBe(200);

    const { FEDERATED_HTTP_ROUTES } = await import("../shared/federatedRoutes.js");
    expect(FEDERATED_HTTP_ROUTES).toContainEqual({ method: "GET", path: "/session-artifacts/:sessionId" });
  });

  it("maps missing and unavailable locator results without exposing daemon errors", async () => {
    app = createRouteApp({ locator: vi.fn(() => Promise.reject(new Error("connect ECONNREFUSED secret"))) });
    await expectArtifact("path=extensionless-graph", 502, { code: "unavailable", message: "The session or file service is unavailable." });

    await app.close();
    app = undefined;
    app = createRouteApp({ locator: vi.fn(() => Promise.resolve({ contractVersion: 1 as const, sessionId: "session-full", cwd: workspaceRoot })), locatorStatus: 404 });
    await expectArtifact("path=extensionless-graph", 404, { code: "not-found", message: "The session was not found." });
  });
});

interface RouteOptions {
  locator: () => Promise<SessionLocatorResponse>;
  readExact?: typeof readExactSessionArtifact;
  locatorStatus?: number;
  onRequest?: (reply: FastifyReply) => void;
  onDaemonSignal?: (signal: AbortSignal | undefined) => void;
  onSend?: () => void;
}

function createRouteApp(options: RouteOptions): FastifyInstance {
  const projects = new ProjectService(new ProjectStore(join(tempRoot, "projects.json")));
  const workspaces = new WorkspaceService();
  const daemon = createDaemon(options.locator, options.locatorStatus, options.onDaemonSignal);
  const instance = Fastify();
  if (options.onRequest !== undefined) {
    instance.addHook("onRequest", (_request, reply, done) => {
      options.onRequest?.(reply);
      done();
    });
  }
  if (options.onSend !== undefined) {
    instance.addHook("onSend", () => { options.onSend?.(); });
  }
  registerSessionArtifactRoutes(instance, projects, workspaces, daemon, artifactConfig(), "/api", options.readExact === undefined ? {} : { readExact: options.readExact });
  return instance;
}

function createDaemon(
  locator: () => Promise<SessionLocatorResponse>,
  statusCode = 200,
  onSignal?: (signal: AbortSignal | undefined) => void,
): SessionProxyDaemon {
  return {
    request: vi.fn(async (_method: string, _path: string, _body: unknown, signal?: AbortSignal) => {
      onSignal?.(signal);
      return {
        statusCode,
        headers: { "content-type": "application/json" },
        body: statusCode === 200 ? JSON.stringify(await locator()) : JSON.stringify({ error: { code: "not-found", message: "The session was not found." } }),
      };
    }),
    connectWebSocket: () => { throw new Error("WebSocket is not used by artifact route tests"); },
  };
}

function artifactConfig(): Pick<PiWebUiConfigService, "read"> {
  const response = {
    path: join(tempRoot, "config.json"),
    exists: true,
    config: { pathAccess: { allowedPaths: [externalRoot] } },
    effectiveConfig: { pathAccess: { allowedPaths: [externalRoot] } },
    envOverrides: {
      host: false,
      port: false,
      allowedHosts: false,
      spawnSessions: false,
      subsessions: false,
      agentCommand: false,
      agentDir: false,
      agentSessionDir: false,
    },
  } satisfies PiWebUiConfigResponse;
  return { read: vi.fn(() => Promise.resolve(response)) };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
}

async function expectArtifact(query: string, statusCode: number, error: { code: string; message: string }): Promise<void> {
  const currentApp = app;
  if (currentApp === undefined) throw new Error("Test app is not initialized");
  const response = await currentApp.inject({ method: "GET", url: `/api/session-artifacts/session-full?cwd=%2Frejected-hint&${query}` });
  expect(response.statusCode).toBe(statusCode);
  expect(response.json()).toEqual({ error });
}
