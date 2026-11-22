import { createHash } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultSessionArchiveFilePath,
  SessionArchiveMutationError,
  SessionArchiveStore,
  type ArchivedSessionRecord,
  type SessionArchiveDiagnostic,
} from "./sessionArchiveStore.js";
import { ArchiveOrphanIntegrityError } from "./sessionArchiveOrphan.js";
import { SESSION_CREATION_SOURCE_CUSTOM_TYPE, serializeSessionCreationSource } from "./sessionCreationSource.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    link: vi.fn(actual.link),
    unlink: vi.fn(actual.unlink),
    rename: vi.fn(actual.rename),
  };
});

const tempRoots: string[] = [];
let actualFs: typeof fs;

beforeEach(async () => {
  actualFs = await vi.importActual<typeof fs>("node:fs/promises");
});

function resetFileMocks(): void {
  vi.restoreAllMocks();
  vi.mocked(fs.lstat).mockReset().mockImplementation(actualFs.lstat);
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  vi.mocked(fs.link).mockReset().mockImplementation(actualFs.link);
  vi.mocked(fs.unlink).mockReset().mockImplementation(actualFs.unlink);
  vi.mocked(fs.rename).mockReset().mockImplementation(actualFs.rename);
}

afterEach(async () => {
  resetFileMocks();
  vi.unstubAllEnvs();
  await Promise.all(tempRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("defaultSessionArchiveFilePath", () => {
  it("uses PI_WEBUI_DATA_DIR when configured", () => {
    expect(defaultSessionArchiveFilePath({ PI_WEBUI_DATA_DIR: "managed-state" }, "/tmp/pi-webui")).toBe(resolve("/tmp/pi-webui", "managed-state", "archived-sessions.json"));
  });

  it("preserves the ~/.pi-webui default when PI_WEBUI_DATA_DIR is unset", () => {
    expect(defaultSessionArchiveFilePath({}, "/tmp/pi-webui")).toBe(join(homedir(), ".pi-webui", "archived-sessions.json"));
  });
});

describe("SessionArchiveStore", () => {
  it("stores its default index and archived files under PI_WEBUI_DATA_DIR", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-data-dir-"));
    tempRoots.push(root);
    const dataDir = join(root, "managed-state");
    const activeDir = join(root, "active");
    await mkdir(activeDir, { recursive: true });
    const sourcePath = join(activeDir, "2026-01-01_managed.jsonl");
    await writeFile(sourcePath, "session contents\n", "utf8");
    vi.stubEnv("PI_WEBUI_DATA_DIR", dataDir);

    const store = new SessionArchiveStore();
    const record = await store.archive({
      sessionId: "managed",
      cwd: "/workspace",
      path: sourcePath,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:01:00.000Z",
      messageCount: 1,
      firstMessage: "hello",
    });

    const archivePath = join(dataDir, "archived-sessions", "2026-01-01_managed.jsonl");
    expect(record.archivePath).toBe(archivePath);
    await expect(readFile(archivePath, "utf8")).resolves.toBe("session contents\n");
    await expect(readFile(join(dataDir, "archived-sessions.json"), "utf8")).resolves.toContain('"sessionId": "managed"');
  });

  it("moves archived session files out of the active session directory and restores them", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-"));
    tempRoots.push(root);
    const activeDir = join(root, "active");
    await mkdir(activeDir, { recursive: true });
    const sourcePath = join(activeDir, "2026-01-01_s1.jsonl");
    await writeFile(sourcePath, "session contents\n", "utf8");

    const store = new SessionArchiveStore(join(root, "archived-sessions.json"), join(root, "archived-files"));
    const record = await store.archive({
      sessionId: "s1",
      cwd: "/workspace",
      path: sourcePath,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:01:00.000Z",
      messageCount: 2,
      firstMessage: "hello",
    });

    expect(await exists(sourcePath)).toBe(false);
    expect(record.originalPath).toBe(sourcePath);
    expect(record.archivePath).toBeDefined();
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    expect(await readFile(record.archivePath, "utf8")).toBe("session contents\n");
    await expect(store.list()).resolves.toMatchObject([{ sessionId: "s1", originalPath: sourcePath, archivePath: record.archivePath, messageCount: 2 }]);

    await store.restore("s1");

    expect(await readFile(sourcePath, "utf8")).toBe("session contents\n");
    expect(await exists(record.archivePath)).toBe(false);
    await expect(store.list()).resolves.toEqual([]);
  });

  it("round trips creation source through the archive index and preserves its JSONL marker on restore", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-source-"));
    tempRoots.push(root);
    const activeDir = join(root, "active");
    await mkdir(activeDir, { recursive: true });
    const sourcePath = join(activeDir, "2026-01-01_plus.jsonl");
    const contents = [
      JSON.stringify({ type: "session", version: 3, id: "plus", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/workspace" }),
      JSON.stringify({ type: "custom", id: "source-1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", customType: SESSION_CREATION_SOURCE_CUSTOM_TYPE, data: serializeSessionCreationSource("session-list-plus") }),
      "",
    ].join("\n");
    await writeFile(sourcePath, contents, "utf8");

    const archiveFile = join(root, "archived-sessions.json");
    const store = new SessionArchiveStore(archiveFile, join(root, "archived-files"));
    const record = await store.archive({
      sessionId: "plus",
      cwd: "/workspace",
      path: sourcePath,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:01:00.000Z",
      messageCount: 0,
      firstMessage: "",
      creationSource: "session-list-plus",
    });

    expect(record.creationSource).toBe("session-list-plus");
    await expect(store.list()).resolves.toMatchObject([
      { sessionId: "plus", creationSource: "session-list-plus" },
    ]);
    await expect(readFile(archiveFile, "utf8")).resolves.toContain(
      '"creationSource": "session-list-plus"'
    );

    await store.restore("plus");

    await expect(readFile(sourcePath, "utf8")).resolves.toBe(contents);
  });

  it("does not project an unknown creation source from the archive index", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-invalid-source-"));
    tempRoots.push(root);
    const archiveFile = join(root, "archived-sessions.json");
    await writeFile(archiveFile, JSON.stringify({
      sessions: [{
        sessionId: "legacy",
        cwd: "/workspace",
        archivedAt: "2026-01-01T00:00:00.000Z",
        creationSource: "unknown",
      }],
    }), "utf8");
    const store = new SessionArchiveStore(archiveFile, join(root, "archived-files"));

    const [record] = await store.list();
    expect(record).toBeDefined();
    expect(record).not.toHaveProperty("creationSource");
  });

  it("permanently deletes archived session files and records", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-delete-"));
    tempRoots.push(root);
    const activeDir = join(root, "active");
    await mkdir(activeDir, { recursive: true });
    const sourcePath = join(activeDir, "2026-01-01_s1.jsonl");
    await writeFile(sourcePath, "session contents\n", "utf8");

    const store = new SessionArchiveStore(join(root, "archived-sessions.json"), join(root, "archived-files"));
    const record = await store.archive({
      sessionId: "s1",
      cwd: "/workspace",
      path: sourcePath,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:01:00.000Z",
      messageCount: 2,
      firstMessage: "hello",
    });

    if (record.archivePath === undefined) throw new Error("Expected archive path");
    await store.deleteArchived("s1");

    expect(await exists(sourcePath)).toBe(false);
    expect(await exists(record.archivePath)).toBe(false);
    await expect(store.list()).resolves.toEqual([]);
  });

  it("archives and permanently deletes sessions in batches", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-batch-"));
    tempRoots.push(root);
    const activeDir = join(root, "active");
    await mkdir(activeDir, { recursive: true });
    const sourceA = join(activeDir, "2026-01-01_a.jsonl");
    const sourceB = join(activeDir, "2026-01-01_b.jsonl");
    await writeFile(sourceA, "a\n", "utf8");
    await writeFile(sourceB, "b\n", "utf8");

    const store = new SessionArchiveStore(join(root, "archived-sessions.json"), join(root, "archived-files"));
    const records = await store.archiveMany([
      {
        sessionId: "a",
        cwd: "/workspace",
        path: sourceA,
        created: "2026-01-01T00:00:00.000Z",
        modified: "2026-01-01T00:01:00.000Z",
        messageCount: 1,
        firstMessage: "a",
      },
      {
        sessionId: "b",
        cwd: "/workspace",
        path: sourceB,
        created: "2026-01-01T00:00:00.000Z",
        modified: "2026-01-01T00:02:00.000Z",
        messageCount: 2,
        firstMessage: "b",
      },
    ]);

    expect(records.map((record) => record.sessionId)).toEqual(["a", "b"]);
    expect(await exists(sourceA)).toBe(false);
    expect(await exists(sourceB)).toBe(false);
    await expect(store.list()).resolves.toMatchObject([{ sessionId: "a" }, { sessionId: "b" }]);

    const archivePaths = records.map((record) => record.archivePath);
    if (archivePaths.some((path) => path === undefined)) throw new Error("Expected archive paths");
    await expect(store.deleteArchivedMany(["a", "b", "missing"])).resolves.toEqual(["a", "b"]);
    for (const archivePath of archivePaths) {
      if (archivePath === undefined) throw new Error("Expected archive path");
      expect(await exists(archivePath)).toBe(false);
    }
    await expect(store.list()).resolves.toEqual([]);
  });

  it("prefers exact persisted session IDs over prefix matches and canonicalizes stored cwd", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-webui-archive-prefix-"));
    tempRoots.push(root);
    const archiveFile = join(root, "archived-sessions.json");
    const rawCwd = join(root, "workspace", "..", "workspace");
    await writeFile(archiveFile, JSON.stringify({
      sessions: [
        {
          sessionId: "abc123",
          cwd: rawCwd,
          archivedAt: "2026-01-01T00:00:00.000Z",
          originalPath: "/sessions/abc123.jsonl",
          archivePath: "/archive/abc123.jsonl",
          messageCount: 3,
          firstMessage: "prefix",
          name: "Prefix match",
          parentSessionPath: "/sessions/root.jsonl",
        },
        {
          sessionId: "abc",
          cwd: rawCwd,
          archivedAt: "2026-01-01T00:00:00.000Z",
          originalPath: "/sessions/abc.jsonl",
          archivePath: "/archive/abc.jsonl",
          messageCount: 1,
          firstMessage: "exact",
        },
      ],
    }), "utf8");

    const store = new SessionArchiveStore(archiveFile, join(root, "archived-files"));

    await expect(store.get("abc")).resolves.toMatchObject({
      sessionId: "abc",
      cwd: resolve(rawCwd),
      firstMessage: "exact",
    });
    await expect(store.get("abc1")).resolves.toMatchObject({
      sessionId: "abc123",
      cwd: resolve(rawCwd),
      firstMessage: "prefix",
      name: "Prefix match",
      parentSessionPath: "/sessions/root.jsonl",
    });
    await expect(store.isArchived("abc1")).resolves.toBe(true);
    await expect(store.isArchived("missing")).resolves.toBe(false);
  });
});

describe("durable archive and conservative restore", () => {
  it("restores an archive when its original path is absent", async () => {
    const fixture = await archiveFixture();
    await fixture.store.restore(fixture.record.sessionId);
    await expectRestored(fixture);
    await expect(actualFs.lstat(fixture.archivePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("quarantines the historical metadata orphan before restoring its archive", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    await fixture.store.restore(fixture.record.sessionId);
    await expectRestored(fixture);
    const [quarantinePath] = await quarantinePaths(fixture);
    if (quarantinePath === undefined) throw new Error("Expected a quarantined orphan");
    expect(dirname(dirname(quarantinePath))).toBe(fixture.orphanDirectory);
    await expect(actualFs.readFile(quarantinePath)).resolves.toEqual(fixture.orphanBytes);
    expect(fixture.diagnostics).toEqual([expect.objectContaining({
      code: "orphan-quarantined", sessionId: fixture.record.sessionId,
      originalPath: fixture.originalPath, quarantinePath,
      byteLength: fixture.orphanBytes.length,
    })]);
    await expect(actualFs.lstat(fixture.archivePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses restore over a valid session for another id", async () => {
    const fixture = await archiveFixture();
    await expectPreservedOccupant(fixture, Buffer.from('{"type":"session","id":"other"}\n'), "candidate-wrong-type");
  });

  it("refuses restore over a valid session for the archived id", async () => {
    const fixture = await archiveFixture();
    await expectPreservedOccupant(fixture, Buffer.from('{"type":"session","id":"session-race"}\n'), "candidate-wrong-type");
  });

  it("refuses restore over unrelated valid JSONL", async () => {
    const fixture = await archiveFixture();
    await expectPreservedOccupant(fixture, Buffer.from('{"unrelated":true}\n'), "candidate-wrong-type");
  });

  it("refuses restore over a byte-identical archive copy", async () => {
    const fixture = await archiveFixture();
    await expectPreservedOccupant(fixture, fixture.archiveBytes, "candidate-line-shape");
    expect(fs.link).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
  });

  it("refuses restore over malformed unknown empty and multiline content", async () => {
    const fixture = await archiveFixture();
    const cases = [
      { bytes: Buffer.from([0xff, 0x0a]), reason: "candidate-invalid-utf8" },
      { bytes: Buffer.from("not json\n"), reason: "candidate-invalid-json" },
      { bytes: Buffer.from("null\n"), reason: "candidate-not-object" },
      { bytes: Buffer.alloc(0), reason: "candidate-line-shape" },
      { bytes: Buffer.concat([fixture.orphanBytes, fixture.orphanBytes]), reason: "candidate-line-shape" },
    ];
    for (const candidate of cases) await expectPreservedOccupant(fixture, candidate.bytes, candidate.reason);
  });

  it("refuses restore over an unknown-key metadata stub", async () => {
    const fixture = await archiveFixture();
    const metadata: unknown = JSON.parse(fixture.orphanBytes.toString("utf8"));
    await expectPreservedOccupant(fixture, Buffer.from(`${JSON.stringify({ ...asRecord(metadata), extra: true })}\n`), "candidate-unknown-key");
  });

  it("refuses restore over a metadata stub with an unbound parent", async () => {
    const fixture = await archiveFixture();
    const metadata: unknown = JSON.parse(fixture.orphanBytes.toString("utf8"));
    await expectPreservedOccupant(fixture, Buffer.from(`${JSON.stringify({ ...asRecord(metadata), parentId: "missing" })}\n`), "archive-parent-id-mismatch");
  });

  it("refuses restore over symlinks directories FIFOs and sockets", async () => {
    const fixture = await archiveFixture();
    const target = join(fixture.root, "target.jsonl");
    await actualFs.writeFile(target, fixture.archiveBytes);
    await actualFs.symlink(target, fixture.originalPath);
    await expectConflict(fixture, "candidate-not-regular");
    await expect(actualFs.readlink(fixture.originalPath)).resolves.toBe(target);
    await expect(actualFs.readFile(target)).resolves.toEqual(fixture.archiveBytes);
    await actualFs.unlink(fixture.originalPath);

    await actualFs.mkdir(fixture.originalPath);
    await expectConflict(fixture, "candidate-not-regular");
    expect((await actualFs.lstat(fixture.originalPath)).isDirectory()).toBe(true);
    await actualFs.rmdir(fixture.originalPath);

    const fifo = spawnSync("mkfifo", [fixture.originalPath]);
    expect(fifo.status, "mkfifo must create the disposable FIFO control").toBe(0);
    await expectConflict(fixture, "candidate-not-regular");
    expect((await actualFs.lstat(fixture.originalPath)).isFIFO()).toBe(true);
    await actualFs.unlink(fixture.originalPath);

    const server = createServer();
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(fixture.originalPath, resolveListen);
    });
    try {
      await expectConflict(fixture, "candidate-not-regular");
      expect((await actualFs.lstat(fixture.originalPath)).isSocket()).toBe(true);
    } finally {
      await new Promise<void>((resolveClose, reject) => {
        server.close((error) => { if (error === undefined) resolveClose(); else reject(error); });
      });
    }
  });

  it("refuses restore over a broken symlink", async () => {
    const fixture = await archiveFixture();
    const target = join(fixture.root, "absent.jsonl");
    await actualFs.symlink(target, fixture.originalPath);
    await expectConflict(fixture, "candidate-not-regular");
    await expect(actualFs.readlink(fixture.originalPath)).resolves.toBe(target);
    await expect(actualFs.lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves a destination created after orphan quarantine", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const competingBytes = Buffer.from("concurrent session\n");
    vi.mocked(fs.link).mockImplementation(async (from, to) => {
      if (to === fixture.originalPath) await actualFs.writeFile(to, competingBytes, { flag: "wx" });
      await actualFs.link(from, to);
    });
    await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow(conflictMessage(fixture.originalPath));
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(competingBytes);
    await expectArchiveRetained(fixture);
    const paths = await quarantinePaths(fixture);
    expect(paths).toHaveLength(1);
    await expect(actualFs.readFile(paths[0] ?? "")).resolves.toEqual(fixture.orphanBytes);
  });

  it("preserves all bytes when quarantine identity verification fails", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const replacedPath = join(fixture.root, "inspected-orphan.jsonl");
    const replacementBytes = Buffer.from("replacement\n");
    vi.mocked(fs.link).mockImplementation(async (from, to) => {
      await actualFs.link(from, to);
      if (String(to).endsWith("/session-info.jsonl")) {
        await actualFs.rename(fixture.originalPath, replacedPath);
        await actualFs.writeFile(fixture.originalPath, replacementBytes);
      }
    });
    const error: unknown = await fixture.store.restore(fixture.record.sessionId).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ArchiveOrphanIntegrityError);
    if (!(error instanceof ArchiveOrphanIntegrityError)) throw new Error("Expected orphan integrity error");
    expect(error.reason).toBe("candidate-identity-changed");
    expect(error.message).toBe(`Archived session orphan integrity check failed at ${fixture.originalPath}; preserved quarantine at ${error.quarantinePath} (candidate-identity-changed)`);
    await expect(actualFs.readFile(error.quarantinePath)).resolves.toEqual(fixture.orphanBytes);
    await expect(actualFs.readFile(replacedPath)).resolves.toEqual(fixture.orphanBytes);
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(replacementBytes);
    await expectArchiveRetained(fixture);
    expect(vi.mocked(fs.link).mock.calls.some(([, to]) => to === fixture.originalPath)).toBe(false);
  });

  it("reports the existing conflict when quarantine IO fails", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const failure = new Error("quarantine link failed");
    vi.mocked(fs.link).mockRejectedValue(failure);
    await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow(conflictMessage(fixture.originalPath));
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.orphanBytes);
    await expectArchiveRetained(fixture);
    expect(fixture.diagnostics).toContainEqual({
      code: "orphan-preserved", sessionId: fixture.record.sessionId,
      originalPath: fixture.originalPath, reason: "quarantine-io-failed", error: failure,
    });
  });

  it("reports ordinary quarantine verification IO failures as restore conflicts", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const quarantinePath = join(
      fixture.orphanDirectory,
      `session-race-${createHash("sha256").update(fixture.orphanBytes).digest("hex")}-1`,
      "session-info.jsonl",
    );
    const failure = new Error("quarantine verification read failed");
    let quarantineReads = 0;
    installOpenObserver((handle, path, flags) => {
      if (path !== quarantinePath || flags !== (constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)) return;
      const readFile = handle.readFile.bind(handle);
      vi.spyOn(handle, "readFile").mockImplementation(async () => {
        quarantineReads += 1;
        if (quarantineReads === 2) throw failure;
        return readFile();
      });
    });

    await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow(conflictMessage(fixture.originalPath));
    expect(fixture.diagnostics).toContainEqual({
      code: "orphan-preserved", sessionId: fixture.record.sessionId,
      originalPath: fixture.originalPath, reason: "quarantine-io-failed", error: failure,
    });
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.orphanBytes);
    await expectArchiveRetained(fixture);
  });

  it("reports an ordinary final candidate identity IO failure as a restore conflict", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const failure = new Error("candidate identity stat failed");
    let candidateStats = 0;
    vi.mocked(fs.lstat).mockImplementation(async (path, options) => {
      if (String(path) === fixture.originalPath && options !== undefined) {
        candidateStats += 1;
        if (candidateStats === 2) throw failure;
      }
      return actualFs.lstat(path, { bigint: true });
    });

    await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow(conflictMessage(fixture.originalPath));
    expect(fixture.diagnostics).toContainEqual({
      code: "orphan-preserved", sessionId: fixture.record.sessionId,
      originalPath: fixture.originalPath, reason: "quarantine-io-failed", error: failure,
    });
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.orphanBytes);
    await expectArchiveRetained(fixture);
  });

  it("leaves no partial destination after temp write verification or sync fails", async () => {
    for (const fault of ["write", "verification", "sync"] as const) {
      resetFileMocks();
      const fixture = await archiveFixture();
      const failure = new Error(`restore temp ${fault} failed`);
      installOpenObserver((handle, path, flags) => {
        if (!path.startsWith(`${fixture.originalPath}.pi-webui-`)) return;
        if (flags === "wx" && fault === "write") vi.spyOn(handle, "writeFile").mockRejectedValue(failure);
        if (flags === "wx" && fault === "sync") vi.spyOn(handle, "sync").mockRejectedValue(failure);
        if (flags !== "wx" && fault === "verification") vi.spyOn(handle, "readFile").mockResolvedValue(Buffer.from("corrupted"));
      });
      const result: unknown = await fixture.store.restore(fixture.record.sessionId).catch((caught: unknown) => caught);
      if (fault === "verification") expect(result).toMatchObject({ name: "SessionFileIntegrityError", reason: "publication-bytes-mismatch" });
      else expect(result).toBe(failure);
      await expect(actualFs.lstat(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
      await expectArchiveRetained(fixture);
      await expect(actualFs.readdir(fixture.activeDir)).resolves.toEqual([]);
    }
  });

  it("syncs restored bytes and their directory before removing the archive record", async () => {
    const fixture = await archiveFixture();
    const events: string[] = [];
    installOpenObserver((handle, path) => {
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        await sync();
        if (path === fixture.originalPath) events.push("destination-sync");
        if (path === fixture.activeDir) events.push("destination-directory-sync");
      });
    });
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      if (to === fixture.indexPath) {
        expect(events).toEqual(["destination-sync", "destination-directory-sync"]);
        events.push("record-rename");
      }
      await actualFs.rename(from, to);
    });
    await fixture.store.restore(fixture.record.sessionId);
    await expectRestored(fixture);
    expect(events).toEqual(["destination-sync", "destination-directory-sync", "record-rename"]);
  });

  it("preserves a durable restored destination when record removal fails", async () => {
    const fixture = await archiveFixture();
    const failure = failIndexRename(fixture);
    const error: unknown = await fixture.store.restore(fixture.record.sessionId).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionArchiveMutationError);
    if (!(error instanceof SessionArchiveMutationError)) throw new Error("Expected mutation error");
    expect(error.changedCwds).toEqual([fixture.cwd]);
    expect(error.cause).toMatchObject({
      name: "SessionArchiveRestoreRecordError",
      message: `Restored session is durable at ${fixture.originalPath}, but the archive record could not be removed from ${fixture.indexPath}: index rename failed`,
      cause: { name: "SessionArchiveIndexWriteError", operation: "restore", observedIndexState: "previous", cause: failure },
    });
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
    await expectArchiveRetained(fixture);
  });

  it("returns the ordinary conflict when retrying a restore whose record write failed", async () => {
    const fixture = await archiveFixture();
    failIndexRename(fixture);
    await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow("index rename failed");
    resetFileMocks();
    await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow(conflictMessage(fixture.originalPath));
    expect(fs.link).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
    await expectArchiveRetained(fixture);
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
  });

  it("succeeds with an unreferenced archive warning when source removal fails", async () => {
    const fixture = await archiveFixture();
    const failure = failArchiveRemoval(fixture);
    const store = new SessionArchiveStore(fixture.indexPath, fixture.archiveDir, {
      onDiagnostic: (diagnostic) => { fixture.diagnostics.push(diagnostic); throw new Error("logger failed"); },
    });
    await expect(store.restore(fixture.record.sessionId)).resolves.toBeUndefined();
    await expectRestored(fixture);
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
    expect(fixture.diagnostics).toEqual([{
      code: "restore-unreferenced-archive", sessionId: fixture.record.sessionId,
      originalPath: fixture.originalPath, archivePath: fixture.archivePath, error: failure,
    }]);
  });

  it("does not relink or delete an unreferenced source on a later restore", async () => {
    const fixture = await archiveFixture();
    failArchiveRemoval(fixture);
    await fixture.store.restore(fixture.record.sessionId);
    resetFileMocks();
    await fixture.store.restore(fixture.record.sessionId);
    expect(fs.link).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
    expect(fs.lstat).not.toHaveBeenCalled();
    await expectRestored(fixture);
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
  });

  it("preserves an archive source replaced before its final unlink", async () => {
    const fixture = await archiveFixture();
    const retainedPath = join(fixture.root, "old-archive.jsonl");
    const replacementBytes = Buffer.from("replacement archive\n");
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      await actualFs.rename(from, to);
      if (to === fixture.indexPath) {
        await actualFs.rename(fixture.archivePath, retainedPath);
        await actualFs.writeFile(fixture.archivePath, replacementBytes);
      }
    });
    await fixture.store.restore(fixture.record.sessionId);
    await expectRestored(fixture);
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(replacementBytes);
    await expect(actualFs.readFile(retainedPath)).resolves.toEqual(fixture.archiveBytes);
    const diagnostic = fixture.diagnostics[0];
    expect(fixture.diagnostics).toHaveLength(1);
    if (diagnostic?.code !== "restore-unreferenced-archive") throw new Error("Expected an unreferenced archive diagnostic");
    expect(diagnostic.error).toMatchObject({ name: "SessionFileIntegrityError", reason: "source-identity-changed" });
  });

  it("restores a legacy record without archivePath by removing only its index entry", async () => {
    const fixture = await archiveFixture();
    const record: ArchivedSessionRecord = { ...fixture.record };
    delete record.archivePath;
    await expectLegacyRestore(fixture, record);
  });

  it("restores a legacy record without originalPath by removing only its index entry", async () => {
    const fixture = await archiveFixture();
    const record: ArchivedSessionRecord = { ...fixture.record };
    delete record.originalPath;
    await expectLegacyRestore(fixture, record);
  });

  it("restores a legacy record with equal paths by removing only its index entry", async () => {
    const fixture = await archiveFixture();
    await expectLegacyRestore(fixture, { ...fixture.record, archivePath: fixture.originalPath });
  });

  it("publishes archive copies exclusively and preserves a colliding file", async () => {
    const fixture = await activeFixture();
    const competingBytes = Buffer.from("different archive\n");
    vi.mocked(fs.link).mockImplementation(async (from, to) => {
      if (to === fixture.archivePath) await actualFs.writeFile(to, competingBytes, { flag: "wx" });
      await actualFs.link(from, to);
    });
    const message = `Cannot archive session because a different file already exists at ${fixture.archivePath}`;
    await expect(fixture.store.archive(fixture.input)).rejects.toThrow(message);
    expect(fs.link).toHaveBeenCalledWith(expect.stringContaining(`${fixture.archivePath}.pi-webui-`), fixture.archivePath);
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(competingBytes);
    await expect(fixture.store.list()).resolves.toEqual([]);
    resetFileMocks();
    await expect(fixture.store.archive(fixture.input)).rejects.toThrow(message);
    expect(fs.unlink).not.toHaveBeenCalled();
  });

  it("reuses a verified archive copy after a pre-commit failure", async () => {
    const fixture = await activeFixture();
    failIndexRename(fixture);
    await expect(fixture.store.archive(fixture.input)).rejects.toThrow("index rename failed");
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
    const identity = await actualFs.lstat(fixture.archivePath, { bigint: true });
    resetFileMocks();
    await expect(fixture.store.archiveMany([fixture.input, fixture.input])).resolves.toHaveLength(2);
    expect(fs.link).not.toHaveBeenCalled();
    expect((await actualFs.lstat(fixture.archivePath, { bigint: true })).ino).toBe(identity.ino);
    await expect(actualFs.lstat(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fixture.store.list()).resolves.toMatchObject([{ sessionId: fixture.record.sessionId }]);
  });

  it("reuses a committed archive whose active source is already absent", async () => {
    const fixture = await archiveFixture();
    await expect(fixture.store.archive({ ...fixture.input, firstMessage: "changed input" })).resolves.toEqual(fixture.record);
    await expectArchiveRetained(fixture);
    await expect(actualFs.lstat(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(fs.link).not.toHaveBeenCalled();
  });

  it("syncs the archive index and directory before removing active files", async () => {
    const fixture = await activeFixture();
    const events: string[] = [];
    installOpenObserver((handle, path, flags) => {
      const write = handle.writeFile.bind(handle);
      const sync = handle.sync.bind(handle);
      const close = handle.close.bind(handle);
      if (isIndexTemp(path, fixture)) {
        expect(flags).toBe("wx");
        events.push("index-open");
        vi.spyOn(handle, "writeFile").mockImplementation(async (data) => {
          expect(data).toBe(`${JSON.stringify({ sessions: [fixture.record] }, null, 2)}\n`);
          await write(data);
          events.push("index-write");
        });
        vi.spyOn(handle, "close").mockImplementation(async () => { await close(); events.push("index-close"); });
      }
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        await sync();
        if (isIndexTemp(path, fixture)) events.push("index-sync");
        if (path === dirname(fixture.indexPath)) events.push("index-directory-sync");
        if (path === fixture.activeDir) events.push("active-directory-sync");
      });
    });
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      await actualFs.rename(from, to);
      if (to === fixture.indexPath) events.push("index-rename");
    });
    vi.mocked(fs.unlink).mockImplementation(async (path) => {
      if (path === fixture.originalPath) {
        expect(events).toEqual(["index-open", "index-write", "index-sync", "index-close", "index-rename", "index-directory-sync"]);
        events.push("active-unlink");
      }
      await actualFs.unlink(path);
    });
    vi.setSystemTime(new Date(fixture.record.archivedAt));
    try {
      await fixture.store.archive(fixture.input);
    } finally {
      vi.useRealTimers();
    }
    expect(events.at(-1)).toBe("active-directory-sync");
    await expect(actualFs.lstat(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("includes the moved session path in a single archive index failure", async () => {
    const fixture = await activeFixture();
    const failure = failIndexRename(fixture);

    await expect(fixture.store.archive(fixture.input)).rejects.toMatchObject({
      name: "SessionArchiveIndexWriteError",
      operation: "archive",
      affectedSessionIds: [fixture.record.sessionId],
      originalPath: fixture.originalPath,
      cause: failure,
    });
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
  });

  it("preserves active files when index write sync or rename fails before publication", async () => {
    for (const fault of ["write", "sync", "close", "rename"] as const) {
      resetFileMocks();
      const fixture = await activeFixture();
      const previous = { ...fixture.record, firstMessage: "older snapshot" };
      await writeIndex(fixture, [previous]);
      const failure = new Error(`index ${fault} failed`);
      if (fault === "rename") failIndexRename(fixture, failure);
      else installOpenObserver((handle, path) => {
        if (!isIndexTemp(path, fixture)) return;
        if (fault === "write") vi.spyOn(handle, "writeFile").mockRejectedValue(failure);
        if (fault === "sync") vi.spyOn(handle, "sync").mockRejectedValue(failure);
        if (fault === "close") {
          const close = handle.close.bind(handle);
          vi.spyOn(handle, "close").mockImplementation(async () => { await close(); throw failure; });
        }
      });
      await expect(fixture.store.archive(fixture.input)).rejects.toMatchObject({
        name: "SessionArchiveIndexWriteError", operation: "archive", cause: failure,
        affectedSessionIds: [fixture.record.sessionId], observedIndexState: "previous",
      });
      await expect(fixture.store.list()).resolves.toEqual([previous]);
      await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
      await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
      expect((await actualFs.readdir(dirname(fixture.indexPath))).some((path) => path.endsWith(".tmp"))).toBe(false);
    }
  });

  it("preserves active files and archive copies when index directory sync fails", async () => {
    for (const observed of ["intended", "previous", "mixed", "unknown"] as const) {
      resetFileMocks();
      const fixture = await activeFixture();
      const secondPath = join(fixture.activeDir, "second.jsonl");
      await actualFs.writeFile(secondPath, fixture.archiveBytes);
      const failure = new Error("index directory sync failed");
      installOpenObserver((handle, path) => {
        if (path !== dirname(fixture.indexPath)) return;
        vi.spyOn(handle, "sync").mockImplementation(async () => {
          const value: unknown = JSON.parse(await actualFs.readFile(fixture.indexPath, "utf8"));
          const sessions = asRecord(value)["sessions"];
          if (!Array.isArray(sessions)) throw new Error("Expected index records");
          if (observed === "previous") await writeIndex(fixture, []);
          if (observed === "mixed") await actualFs.writeFile(fixture.indexPath, JSON.stringify({ sessions: sessions.slice(0, 1) }));
          if (observed === "unknown") await actualFs.writeFile(fixture.indexPath, "corrupt index");
          throw failure;
        });
      });
      const error: unknown = await fixture.store.archiveMany([
        fixture.input,
        { ...fixture.input, sessionId: "second", cwd: "/second", path: secondPath },
      ]).catch((caught: unknown) => caught);
      const indexError = error instanceof SessionArchiveMutationError ? error.cause : error;
      expect(indexError).toMatchObject({
        name: "SessionArchiveIndexWriteError", operation: "archive", cause: failure,
        observedIndexState: observed, affectedSessionIds: [fixture.record.sessionId, "second"],
      });
      if (observed === "intended") {
        expect(error).toBeInstanceOf(SessionArchiveMutationError);
        expect(error).toMatchObject({ changedCwds: [fixture.cwd, "/second"] });
      }
      for (const path of [fixture.originalPath, secondPath, fixture.archivePath, join(fixture.archiveDir, "second.jsonl")]) {
        await expect(actualFs.readFile(path)).resolves.toEqual(fixture.archiveBytes);
        expect(vi.mocked(fs.unlink).mock.calls.some(([removed]) => removed === path)).toBe(false);
      }
    }
  });

  it("reports committed workspaces when active removal fails", async () => {
    const fixture = await activeFixture();
    const secondPath = join(fixture.activeDir, "second.jsonl");
    await actualFs.writeFile(secondPath, fixture.archiveBytes);
    const failure = new Error("active removal failed");
    vi.mocked(fs.unlink).mockImplementation(async (path) => {
      if (path === fixture.originalPath) throw failure;
      await actualFs.unlink(path);
    });
    await expect(fixture.store.archiveMany([
      fixture.input, { ...fixture.input, sessionId: "second", cwd: "/second", path: secondPath },
    ])).rejects.toMatchObject({ name: "SessionArchiveMutationError", changedCwds: [fixture.cwd, "/second"], cause: failure });
    await expect(fixture.store.list()).resolves.toHaveLength(2);
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
    await expect(actualFs.readFile(secondPath)).resolves.toEqual(fixture.archiveBytes);
  });

  it("reclaims only indexed matching orphans and reports every other candidate", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const unknownPath = join(fixture.activeDir, "unknown.jsonl");
    const unrelatedPath = join(fixture.activeDir, "unindexed.jsonl");
    const absentPath = join(fixture.activeDir, "absent.jsonl");
    await actualFs.writeFile(unknownPath, "unknown\n");
    await actualFs.writeFile(unrelatedPath, fixture.orphanBytes);
    const records = [
      fixture.record,
      { ...fixture.record, sessionId: "unknown", originalPath: unknownPath },
      { sessionId: "legacy", cwd: fixture.cwd, archivedAt: fixture.record.archivedAt },
      { ...fixture.record, sessionId: "absent", originalPath: absentPath },
    ];
    await writeIndex(fixture, records);
    await expect(fixture.store.reclaimOrphan("missing")).resolves.toEqual({ status: "preserved", sessionId: "missing", reason: "legacy-record" });
    expect(fs.lstat).not.toHaveBeenCalled();
    const result = await fixture.store.reclaimOrphans();
    const first = result.outcomes[0];
    if (first?.status !== "quarantined") throw new Error("Expected matching orphan quarantine");
    expect(first.orphan).toMatchObject({ sessionId: fixture.record.sessionId, originalPath: fixture.originalPath });
    expect(result.outcomes).toEqual([
      { status: "quarantined", orphan: first.orphan },
      { status: "preserved", sessionId: "unknown", originalPath: unknownPath, reason: "candidate-invalid-json" },
      { status: "preserved", sessionId: "legacy", reason: "legacy-record" },
      { status: "absent", sessionId: "absent", originalPath: absentPath },
    ]);
    await expect(fixture.store.list()).resolves.toEqual(records);
    await expect(actualFs.lstat(fixture.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
    await expect(actualFs.readFile(unknownPath, "utf8")).resolves.toBe("unknown\n");
    await expect(actualFs.readFile(unrelatedPath)).resolves.toEqual(fixture.orphanBytes);
    expect(fixture.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["orphan-quarantined", "orphan-preserved"]);
    await expect(fixture.store.reclaimOrphan(fixture.record.sessionId)).resolves.toEqual({ status: "absent", sessionId: fixture.record.sessionId, originalPath: fixture.originalPath });
  });

  it("continues orphan reclaim after an individual inspection or quarantine failure", async () => {
    for (const fault of ["inspection", "quarantine"] as const) {
      resetFileMocks();
      const fixture = await archiveFixture();
      await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
      const laterPath = join(fixture.activeDir, "later.jsonl");
      await actualFs.writeFile(laterPath, fixture.orphanBytes);
      const records = [fixture.record, { ...fixture.record, originalPath: laterPath }];
      await writeIndex(fixture, records);
      const failure = new Error(`${fault} failed`);
      if (fault === "inspection") {
        vi.mocked(fs.lstat).mockImplementation(async (path) => {
          if (path === fixture.originalPath) throw failure;
          return await actualFs.lstat(path, { bigint: true });
        });
      } else {
        let failed = false;
        vi.mocked(fs.link).mockImplementation(async (from, to) => {
          if (!failed) { failed = true; throw failure; }
          await actualFs.link(from, to);
        });
      }
      const result = await fixture.store.reclaimOrphans();
      expect(result.outcomes[0]).toMatchObject(fault === "inspection"
        ? { status: "preserved", reason: "candidate-lstat-failed" }
        : { status: "failed", error: failure, originalPath: fixture.originalPath });
      expect(result.outcomes[1]).toMatchObject({ status: "quarantined" });
      await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.orphanBytes);
      await expect(actualFs.lstat(laterPath)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fixture.store.list()).resolves.toEqual(records);
      await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
      expect(fixture.diagnostics).toContainEqual(expect.objectContaining({
        code: fault === "inspection" ? "orphan-preserved" : "orphan-reclaim-failed", error: failure,
      }));
    }
  });

  it("serializes restore and reclaim with other archive mutations", async () => {
    const fixture = await archiveFixture();
    await actualFs.writeFile(fixture.originalPath, fixture.orphanBytes);
    const entered = deferred();
    const release = deferred();
    const failure = new Error("held quarantine failed");
    vi.mocked(fs.link).mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw failure;
    });
    const reclaim = fixture.store.reclaimOrphan(fixture.record.sessionId);
    await entered.promise;
    const readsBeforeQueue = vi.mocked(fs.lstat).mock.calls.length;
    const restoring = fixture.store.restore(fixture.record.sessionId);
    const deleting = fixture.store.deleteArchived(fixture.record.sessionId);
    const bulk = fixture.store.reclaimOrphans();
    try {
      await Promise.resolve();
      expect(vi.mocked(fs.lstat).mock.calls).toHaveLength(readsBeforeQueue);
    } finally {
      release.resolve();
    }
    await expect(reclaim).resolves.toMatchObject({ status: "failed", error: failure });
    await expect(restoring).rejects.toThrow(conflictMessage(fixture.originalPath));
    await deleting;
    await expect(bulk).resolves.toEqual({ outcomes: [] });
    await expect(fixture.store.list()).resolves.toEqual([]);
    await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.orphanBytes);
  });
});

async function archiveFixture() {
  const root = await actualFs.mkdtemp(join(tmpdir(), "archive-store-"));
  tempRoots.push(root);
  const cwd = join(root, "workspace");
  const activeDir = join(root, "active");
  const indexPath = join(root, "state", "archived-sessions.json");
  const archiveDir = join(root, "state", "archived-sessions");
  const originalPath = join(activeDir, "session-race.jsonl");
  const archivePath = join(archiveDir, "session-race.jsonl");
  for (const directory of [cwd, activeDir, archiveDir]) await actualFs.mkdir(directory, { recursive: true });
  const record = {
    sessionId: "session-race", cwd, archivedAt: "2026-11-21T12:00:02.000Z", originalPath, archivePath,
    created: "2026-11-21T12:00:00.000Z", modified: "2026-11-21T12:00:01.000Z",
    messageCount: 1, firstMessage: "Please fix the login bug",
  };
  const archiveBytes = Buffer.from([
    JSON.stringify({ type: "session", version: 3, id: record.sessionId, timestamp: record.created, cwd }),
    '{"type":"message","id":"user-entry","parentId":null,"timestamp":"2026-11-21T12:00:01.000Z","message":{"role":"user","content":"Please fix the login bug","timestamp":1795262401000}}',
    '{"type":"custom","id":"later-entry","parentId":"user-entry","timestamp":"2026-11-21T12:00:01.500Z","customType":"test.marker","data":{}}',
    "",
  ].join("\n"));
  const orphanBytes = Buffer.from('{"type":"session_info","id":"orphan-entry","parentId":"later-entry","timestamp":"2026-11-21T12:00:03.000Z","name":"Generated session title"}\n');
  const input = {
    sessionId: record.sessionId, cwd, path: originalPath, created: record.created,
    modified: record.modified, messageCount: record.messageCount, firstMessage: record.firstMessage,
  };
  await actualFs.writeFile(archivePath, archiveBytes);
  await actualFs.writeFile(indexPath, `${JSON.stringify({ sessions: [record] }, null, 2)}\n`);
  const diagnostics: SessionArchiveDiagnostic[] = [];
  const store = new SessionArchiveStore(indexPath, archiveDir, { onDiagnostic: (diagnostic) => { diagnostics.push(diagnostic); } });
  return { root, cwd, activeDir, indexPath, archiveDir, originalPath, archivePath, record, input, archiveBytes, orphanBytes, diagnostics, store, orphanDirectory: join(archiveDir, "orphans") };
}

type ArchiveFixture = Awaited<ReturnType<typeof archiveFixture>>;

async function activeFixture(): Promise<ArchiveFixture> {
  const fixture = await archiveFixture();
  await actualFs.rename(fixture.archivePath, fixture.originalPath);
  await writeIndex(fixture, []);
  return fixture;
}

async function writeIndex(fixture: ArchiveFixture, records: readonly ArchivedSessionRecord[]): Promise<void> {
  await actualFs.writeFile(fixture.indexPath, `${JSON.stringify({ sessions: records }, null, 2)}\n`);
}

function conflictMessage(path: string): string {
  return `Cannot restore archived session because a session already exists at ${path}`;
}

async function expectArchiveRetained(fixture: ArchiveFixture): Promise<void> {
  await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
  await expect(fixture.store.list()).resolves.toContainEqual(fixture.record);
}

async function expectRestored(fixture: ArchiveFixture): Promise<void> {
  await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(fixture.archiveBytes);
  await expect(fixture.store.list()).resolves.toEqual([]);
}

async function expectConflict(fixture: ArchiveFixture, reason: string): Promise<void> {
  await expect(fixture.store.restore(fixture.record.sessionId)).rejects.toThrow(conflictMessage(fixture.originalPath));
  await expectArchiveRetained(fixture);
  expect(fixture.diagnostics.at(-1)).toMatchObject({ code: "orphan-preserved", sessionId: fixture.record.sessionId, originalPath: fixture.originalPath, reason });
}

async function expectPreservedOccupant(fixture: ArchiveFixture, bytes: Buffer, reason: string): Promise<void> {
  await actualFs.writeFile(fixture.originalPath, bytes);
  await expectConflict(fixture, reason);
  await expect(actualFs.readFile(fixture.originalPath)).resolves.toEqual(bytes);
}

async function quarantinePaths(fixture: ArchiveFixture): Promise<string[]> {
  const attempts = await actualFs.readdir(fixture.orphanDirectory);
  return attempts.map((attempt) => join(fixture.orphanDirectory, attempt, "session-info.jsonl"));
}

function installOpenObserver(observer: (handle: fs.FileHandle, path: string, flags: string | number) => void): void {
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected open flags");
    const handle = await actualFs.open(path, flags, mode);
    observer(handle, String(path), flags);
    return handle;
  });
}

function failIndexRename(fixture: ArchiveFixture, failure = new Error("index rename failed")): Error {
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (to === fixture.indexPath) throw failure;
    await actualFs.rename(from, to);
  });
  return failure;
}

function failArchiveRemoval(fixture: ArchiveFixture): Error {
  const failure = new Error("archive unlink failed");
  vi.mocked(fs.unlink).mockImplementation(async (path) => {
    if (path === fixture.archivePath) throw failure;
    await actualFs.unlink(path);
  });
  return failure;
}

function isIndexTemp(path: string, fixture: ArchiveFixture): boolean {
  return dirname(path) === dirname(fixture.indexPath) && basename(path).startsWith(`.${basename(fixture.indexPath)}.`) && path.endsWith(".tmp");
}

async function expectLegacyRestore(fixture: ArchiveFixture, record: ArchivedSessionRecord): Promise<void> {
  await actualFs.writeFile(fixture.originalPath, "active sentinel\n");
  await writeIndex(fixture, [record]);
  const before = await actualFs.lstat(fixture.originalPath, { bigint: true });
  await fixture.store.restore(record.sessionId);
  await expect(fixture.store.list()).resolves.toEqual([]);
  await expect(actualFs.readFile(fixture.originalPath, "utf8")).resolves.toBe("active sentinel\n");
  await expect(actualFs.readFile(fixture.archivePath)).resolves.toEqual(fixture.archiveBytes);
  expect((await actualFs.lstat(fixture.originalPath, { bigint: true })).ino).toBe(before.ino);
  expect(fs.lstat).not.toHaveBeenCalled();
  expect(fs.link).not.toHaveBeenCalled();
  expect(vi.mocked(fs.unlink).mock.calls.some(([path]) => path === fixture.originalPath || path === fixture.archivePath)).toBe(false);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected an object fixture");
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deferred() {
  let resolveDeferred = (): void => undefined;
  const promise = new Promise<void>((resolvePromise) => { resolveDeferred = resolvePromise; });
  return { promise, resolve: resolveDeferred };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
