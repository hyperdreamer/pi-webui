import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { createServer, type Server } from "node:net";
import * as fs from "node:fs/promises";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ArchiveOrphanIntegrityError,
  inspectArchiveOrphan,
  quarantineArchiveOrphan,
  type ArchiveOrphanCandidate,
  type ArchiveOrphanInspection,
  type ArchiveOrphanReclaimResult,
} from "./sessionArchiveOrphan.js";
import type { ArchivedSessionRecord } from "./sessionArchiveStore.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    link: vi.fn(actual.link),
    mkdir: vi.fn(actual.mkdir),
    unlink: vi.fn(actual.unlink),
  };
});

let actualFs: typeof fs;
let root: string;
let candidatePath: string;
let archivePath: string;
let orphanDirectory: string;
let record: ArchivedSessionRecord;
let archiveBytes: Buffer;
let orphanBytes: Buffer;
const servers: Server[] = [];
const extraRoots: string[] = [];

beforeEach(async () => {
  actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  root = await actualFs.mkdtemp(join(tmpdir(), "session-archive-orphan-"));
  const workspace = join(root, "workspace");
  const activeDirectory = join(root, "active");
  const archiveDirectory = join(root, "state", "archived-sessions");
  orphanDirectory = join(archiveDirectory, "orphans");
  candidatePath = join(activeDirectory, "session-race.jsonl");
  archivePath = join(archiveDirectory, "session-race.jsonl");
  await actualFs.mkdir(workspace, { recursive: true });
  await actualFs.mkdir(activeDirectory, { recursive: true });
  await actualFs.mkdir(archiveDirectory, { recursive: true });

  archiveBytes = Buffer.from([
    JSON.stringify({
      type: "session",
      version: 3,
      id: "session-race",
      timestamp: "2026-11-21T12:00:00.000Z",
      cwd: workspace,
    }),
    JSON.stringify({
      type: "message",
      id: "user-entry",
      parentId: null,
      timestamp: "2026-11-21T12:00:01.000Z",
      message: { role: "user", content: "Please fix the login bug", timestamp: 1795262401000 },
    }),
    JSON.stringify({
      type: "custom",
      id: "later-entry",
      parentId: "user-entry",
      timestamp: "2026-11-21T12:00:01.500Z",
      customType: "test.marker",
      data: {},
    }),
    "",
  ].join("\n"), "utf8");
  orphanBytes = Buffer.from(`${JSON.stringify({
    type: "session_info",
    id: "orphan-entry",
    parentId: "later-entry",
    timestamp: "2026-11-21T12:00:03.000Z",
    name: "Generated session title",
  })}\n`, "utf8");
  record = {
    sessionId: "session-race",
    cwd: workspace,
    archivedAt: "2026-11-21T12:00:02.000Z",
    originalPath: candidatePath,
    archivePath,
    created: "2026-11-21T12:00:00.000Z",
    modified: "2026-11-21T12:00:01.000Z",
    messageCount: 1,
    firstMessage: "Please fix the login bug",
  };
  await actualFs.writeFile(archivePath, archiveBytes);
  await actualFs.writeFile(candidatePath, orphanBytes);
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (server.listening) {
      server.close();
      await once(server, "close");
    }
  }
  await actualFs.rm(root, { recursive: true, force: true });
  await Promise.all(extraRoots.splice(0).map((path) => actualFs.rm(path, { recursive: true, force: true })));
  vi.restoreAllMocks();
  vi.mocked(fs.lstat).mockReset().mockImplementation(actualFs.lstat);
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  vi.mocked(fs.link).mockReset().mockImplementation(actualFs.link);
  vi.mocked(fs.mkdir).mockReset().mockImplementation(actualFs.mkdir);
  vi.mocked(fs.unlink).mockReset().mockImplementation(actualFs.unlink);
});

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function inspected(path = candidatePath, currentRecord = record): Promise<ArchiveOrphanCandidate> {
  const result = await inspectArchiveOrphan(currentRecord, path);
  if (result.status !== "match") throw new Error(`Expected an orphan match, got ${result.status}`);
  return result.candidate;
}

async function expectRejection(
  reason: string,
  path = candidatePath,
  currentRecord = record,
): Promise<ArchiveOrphanInspection & { status: "rejected" }> {
  const result = await inspectArchiveOrphan(currentRecord, path);
  expect(result).toMatchObject({ status: "rejected", candidatePath: path, reason });
  if (result.status !== "rejected") throw new Error("Expected a rejected orphan inspection");
  return result;
}

async function writeCandidate(bytes: Buffer | string): Promise<void> {
  await actualFs.rm(candidatePath, { force: true, recursive: true });
  await actualFs.writeFile(candidatePath, bytes);
}

function candidateMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "session_info",
    id: "orphan-entry",
    parentId: "later-entry",
    timestamp: "2026-11-21T12:00:03.000Z",
    name: "Generated session title",
    ...overrides,
  };
}

async function writeCandidateMetadata(overrides: Record<string, unknown> = {}): Promise<Buffer> {
  const bytes = Buffer.from(`${JSON.stringify(candidateMetadata(overrides))}\n`, "utf8");
  await writeCandidate(bytes);
  return bytes;
}

async function createSocket(path: string): Promise<Server> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  servers.push(server);
  return server;
}

function installOpenHandleFailure(
  method: "stat" | "readFile",
  failure: Error,
): void {
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected open flags");
    const handle = await actualFs.open(path, flags, mode);
    if (String(path) === candidatePath) {
      if (method === "stat") vi.spyOn(handle, "stat").mockRejectedValue(failure);
      else vi.spyOn(handle, "readFile").mockRejectedValue(failure);
    }
    return handle;
  });
}

function resetFileMocks(): void {
  vi.mocked(fs.lstat).mockReset().mockImplementation(actualFs.lstat);
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  vi.mocked(fs.link).mockReset().mockImplementation(actualFs.link);
  vi.mocked(fs.mkdir).mockReset().mockImplementation(actualFs.mkdir);
  vi.mocked(fs.unlink).mockReset().mockImplementation(actualFs.unlink);
}

function installMkdirFailure(targetPath: string, recursive: boolean, failure: Error): void {
  vi.mocked(fs.mkdir).mockImplementation(async (path, options) => {
    const isRecursive = typeof options === "object" && options !== null && Reflect.get(options, "recursive") === true;
    if (String(path) === targetPath && isRecursive === recursive) throw failure;
    return actualFs.mkdir(path, options);
  });
}

function installDirectorySyncFailure(targetPath: string, failure: Error): void {
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected open flags");
    const handle = await actualFs.open(path, flags, mode);
    if (String(path) === targetPath && flags === (fsConstants.O_RDONLY | fsConstants.O_DIRECTORY)) {
      vi.spyOn(handle, "sync").mockRejectedValue(failure);
    }
    return handle;
  });
}

function installPublicationOpenFailure(failure: Error): void {
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected open flags");
    if (flags === "wx" && String(path).endsWith(".tmp")) throw failure;
    return actualFs.open(path, flags, mode);
  });
}

function installPublicationWriteFailure(failure: Error): void {
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected open flags");
    const handle = await actualFs.open(path, flags, mode);
    if (flags === "wx" && String(path).endsWith(".tmp")) {
      vi.spyOn(handle, "writeFile").mockRejectedValue(failure);
    }
    return handle;
  });
}

interface QuarantineFailureCase {
  name: string;
  retainsAttempt: boolean;
  install: (failure: Error, attemptDirectory: string) => void;
}

const quarantineFailureCases: QuarantineFailureCase[] = [
  {
    name: "orphan root mkdir",
    retainsAttempt: false,
    install: (failure) => { installMkdirFailure(orphanDirectory, true, failure); },
  },
  {
    name: "archive directory synchronization",
    retainsAttempt: false,
    install: (failure) => { installDirectorySyncFailure(dirname(orphanDirectory), failure); },
  },
  {
    name: "attempt mkdir",
    retainsAttempt: false,
    install: (failure, attemptDirectory) => { installMkdirFailure(attemptDirectory, false, failure); },
  },
  {
    name: "orphan directory synchronization",
    retainsAttempt: true,
    install: (failure) => { installDirectorySyncFailure(orphanDirectory, failure); },
  },
  {
    name: "publication open",
    retainsAttempt: true,
    install: (failure) => { installPublicationOpenFailure(failure); },
  },
  {
    name: "publication write",
    retainsAttempt: true,
    install: (failure) => { installPublicationWriteFailure(failure); },
  },
  {
    name: "publication link",
    retainsAttempt: true,
    install: (failure) => { vi.mocked(fs.link).mockRejectedValue(failure); },
  },
];

describe("archive orphan inspection", () => {
  it("accepts the exact orphan line emitted by the installed SDK", async () => {
    const sessionDirectory = join(root, "sdk-sessions");
    const workspace = join(root, "sdk-workspace");
    await actualFs.mkdir(workspace, { recursive: true });
    const manager = SessionManager.create(workspace, sessionDirectory, { id: "sdk-session" });
    const parentId = manager.appendMessage({ role: "user", content: "hello", timestamp: 1 });
    const sessionFile = manager.getSessionFile();
    if (sessionFile === undefined) throw new Error("Expected SDK session file");
    manager.appendSessionInfo("Generated session title");
    const persisted = await actualFs.readFile(sessionFile);
    const persistedLines = persisted.toString("utf8").split("\n");
    const sdkLineText = persistedLines.at(-2);
    if (sdkLineText === undefined) throw new Error("Expected SDK session_info line");
    const sdkLine = Buffer.from(`${sdkLineText}\n`, "utf8");
    await actualFs.unlink(sessionFile);
    await actualFs.writeFile(candidatePath, sdkLine);
    const sdkArchive = join(root, "sdk-archive.jsonl");
    await actualFs.writeFile(sdkArchive, Buffer.from(`${JSON.stringify({ type: "session", id: manager.getSessionId() })}\n${JSON.stringify({ type: "message", id: parentId })}\n`, "utf8"));
    const sdkRecord = { ...record, sessionId: manager.getSessionId(), archivePath: sdkArchive };

    const result = await inspectArchiveOrphan(sdkRecord, candidatePath);

    expect(result).toMatchObject({ status: "match", candidate: { sessionId: manager.getSessionId(), file: { bytes: sdkLine, byteLength: sdkLine.length, sha256: sha256(sdkLine) } } });
    if (result.status !== "match") throw new Error("Expected SDK orphan match");
    expect(result.candidate.metadata.type).toBe("session_info");
    expect(result.candidate.metadata.id).toEqual(expect.any(String));
    expect(result.candidate.metadata.parentId).toBe(parentId);
    expect(result.candidate.metadata.name).toBe("Generated session title");
  });

  it("accepts the final archived record as the orphan parent", async () => {
    const candidate = await inspected();
    expect(candidate.metadata.parentId).toBe("later-entry");
  });

  it("accepts an earlier archived branch record as the orphan parent", async () => {
    await writeCandidateMetadata({ parentId: "user-entry" });
    const candidate = await inspected();
    expect(candidate.metadata.parentId).toBe("user-entry");
  });

  it("accepts a null orphan parent after a leaf reset", async () => {
    await writeCandidateMetadata({ parentId: null });
    const candidate = await inspected();
    expect(candidate.metadata.parentId).toBeNull();
  });

  it("accepts the archived header id as an any-record parent", async () => {
    await writeCandidateMetadata({ parentId: "session-race" });
    const candidate = await inspected();
    expect(candidate.metadata.parentId).toBe("session-race");
  });

  it("accepts ISO timestamps with UTC and numeric offsets", async () => {
    for (const timestamp of [
      "2026-11-21T12:00:03Z",
      "2026-11-21T12:00:03.1+00:00",
      "2026-11-21T12:00:03.123456789-23:59",
    ]) {
      await writeCandidateMetadata({ timestamp });
      expect((await inspected()).metadata.timestamp).toBe(timestamp);
    }
  });

  it("rejects invalid UTF-8 without replacing its bytes", async () => {
    const bytes = Buffer.from([0xc3, 0x28, 0x0a]);
    await writeCandidate(bytes);
    await expectRejection("candidate-invalid-utf8");
    expect(await actualFs.readFile(candidatePath)).toEqual(bytes);
  });

  it("rejects carriage returns and a leading BOM", async () => {
    await writeCandidate(Buffer.from(`${JSON.stringify(candidateMetadata())}\r\n`, "utf8"));
    await expectRejection("candidate-has-carriage-return");
    await writeCandidate(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), orphanBytes]));
    await expectRejection("candidate-has-bom");
  });

  it("rejects empty multiline and unterminated candidate files", async () => {
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from(`${JSON.stringify(candidateMetadata())}\n${JSON.stringify(candidateMetadata())}\n`, "utf8"),
      Buffer.from("\n", "utf8"),
      Buffer.from(`${JSON.stringify(candidateMetadata())}\n\n`, "utf8"),
      Buffer.from(JSON.stringify(candidateMetadata()), "utf8"),
    ]) {
      await writeCandidate(bytes);
      await expectRejection("candidate-line-shape");
    }
  });

  it("rejects non-JSON candidate content", async () => {
    await writeCandidate("not json\n");
    await expectRejection("candidate-invalid-json");
  });

  it("rejects JSON arrays null and primitive candidates", async () => {
    for (const value of [[], null, 42, "text"]) {
      await writeCandidate(`${JSON.stringify(value)}\n`);
      await expectRejection("candidate-not-object");
    }
  });

  it("rejects a candidate whose type is not session_info", async () => {
    await writeCandidateMetadata({ type: "message" });
    await expectRejection("candidate-wrong-type");
  });

  it("rejects unknown candidate keys", async () => {
    await writeCandidateMetadata({ extra: true });
    await expectRejection("candidate-unknown-key");
  });

  it("rejects missing or empty candidate ids", async () => {
    for (const value of [undefined, ""]) {
      const metadata = candidateMetadata();
      delete metadata["id"];
      if (value !== undefined) metadata["id"] = value;
      await writeCandidate(`${JSON.stringify(metadata)}\n`);
      await expectRejection("candidate-invalid-id");
    }
  });

  it("rejects non-ISO impossible and non-string timestamps", async () => {
    for (const timestamp of [undefined, "2026-11-21", "2024-02-30T12:00:00Z", 42]) {
      const metadata = candidateMetadata();
      delete metadata["timestamp"];
      if (timestamp !== undefined) metadata["timestamp"] = timestamp;
      await writeCandidate(`${JSON.stringify(metadata)}\n`);
      await expectRejection("candidate-invalid-timestamp");
    }
  });

  it("rejects missing empty whitespace-only and non-string names", async () => {
    for (const name of [undefined, "", "   ", 42]) {
      const metadata = candidateMetadata();
      delete metadata["name"];
      if (name !== undefined) metadata["name"] = name;
      await writeCandidate(`${JSON.stringify(metadata)}\n`);
      await expectRejection("candidate-invalid-name");
    }
  });

  it("rejects missing empty and non-string parent ids", async () => {
    for (const parentId of [undefined, "", 42]) {
      const metadata = candidateMetadata();
      delete metadata["parentId"];
      if (parentId !== undefined) metadata["parentId"] = parentId;
      await writeCandidate(`${JSON.stringify(metadata)}\n`);
      await expectRejection("candidate-invalid-parent-id");
    }
  });

  it("rejects a missing or unreadable archived file", async () => {
    await actualFs.unlink(archivePath);
    await expectRejection("archive-missing");
    await actualFs.mkdir(archivePath);
    await expectRejection("archive-unreadable");
  });

  it("rejects a headerless or malformed archived first record", async () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from("not json\n", "utf8"), Buffer.from("[]\n", "utf8"), Buffer.from("{\"type\":\"message\",\"id\":\"x\"}\n", "utf8")]) {
      await actualFs.writeFile(archivePath, bytes);
      await expectRejection("archive-header-invalid");
    }
  });

  it("accepts a valid parent before an undecodable later archive record", async () => {
    await writeCandidateMetadata({ parentId: "user-entry" });
    const validPrefix = Buffer.from([
      JSON.stringify({ type: "session", id: record.sessionId }),
      JSON.stringify({ type: "message", id: "user-entry" }),
    ].join("\n") + "\n", "utf8");
    await actualFs.writeFile(archivePath, Buffer.concat([validPrefix, Buffer.from([0xff, 0x0a])]));

    const result = await inspectArchiveOrphan(record, candidatePath);

    expect(result).toMatchObject({ status: "match", candidate: { metadata: { parentId: "user-entry" } } });
  });

  it("rejects an archived header for another session", async () => {
    await actualFs.writeFile(archivePath, Buffer.from(`${JSON.stringify({ type: "session", id: "other" })}\n`, "utf8"));
    await expectRejection("archive-session-id-mismatch");
  });

  it("rejects a parent absent from every archived record", async () => {
    await writeCandidateMetadata({ parentId: "missing-parent" });
    await expectRejection("archive-parent-id-mismatch");
  });

  it("rejects a candidate outside the archived original path", async () => {
    const outsidePath = join(root, "outside.jsonl");
    await actualFs.writeFile(outsidePath, orphanBytes);
    await expectRejection("record-original-path-mismatch", outsidePath);
  });

  it("rejects candidate symlinks directories FIFOs and sockets before reading", async () => {
    const target = join(root, "target.jsonl");
    await actualFs.writeFile(target, orphanBytes);
    await actualFs.unlink(candidatePath);
    await actualFs.symlink(target, candidatePath);
    await expectRejection("candidate-not-regular");

    await actualFs.unlink(candidatePath);
    await actualFs.mkdir(candidatePath);
    await expectRejection("candidate-not-regular");

    await actualFs.rm(candidatePath, { recursive: true, force: true });
    const fifo = spawnSync("mkfifo", [candidatePath]);
    if (fifo.status === 0) {
      await expectRejection("candidate-not-regular");
      await actualFs.unlink(candidatePath);
    }

    await createSocket(candidatePath);
    await expectRejection("candidate-not-regular");
  });

  it("reports descriptor and read failures with their exact rejection reasons", async () => {
    const failures: { reason: string; install: (error: Error) => void }[] = [
      { reason: "candidate-lstat-failed", install: (error) => { vi.mocked(fs.lstat).mockRejectedValueOnce(error); } },
      { reason: "candidate-open-failed", install: (error) => { vi.mocked(fs.open).mockRejectedValueOnce(error); } },
      { reason: "candidate-fstat-failed", install: (error) => { installOpenHandleFailure("stat", error); } },
      { reason: "candidate-read-failed", install: (error) => { installOpenHandleFailure("readFile", error); } },
    ];
    for (const { reason, install } of failures) {
      const error = new Error(reason);
      install(error);
      await expectRejection(reason);
      resetFileMocks();
    }
  });

  it("returns the first rejection in predicate order", async () => {
    await writeCandidate(Buffer.from("not valid\r\n", "utf8"));
    await actualFs.unlink(archivePath);
    await expectRejection("candidate-has-carriage-return");
  });
});

describe("archive orphan quarantine", () => {
  it("quarantines two identical candidates into different attempt directories", async () => {
    const first = await inspected();
    const firstResult = await quarantineArchiveOrphan(first, orphanDirectory);
    const firstOutcome: ArchiveOrphanReclaimResult = { outcomes: [{ status: "quarantined", orphan: firstResult }] };
    await actualFs.writeFile(candidatePath, orphanBytes);
    const second = await inspected();
    const secondResult = await quarantineArchiveOrphan(second, orphanDirectory);

    expect(firstOutcome.outcomes).toEqual([{ status: "quarantined", orphan: firstResult }]);
    expect(secondResult).toMatchObject({ sessionId: record.sessionId, originalPath: candidatePath, byteLength: orphanBytes.length, sha256: sha256(orphanBytes) });
    expect(firstResult.quarantinePath).not.toBe(secondResult.quarantinePath);
    expect(await actualFs.readFile(firstResult.quarantinePath)).toEqual(orphanBytes);
    expect(await actualFs.readFile(secondResult.quarantinePath)).toEqual(orphanBytes);
  });

  it("copies inspected bytes before checking and unlinking the candidate pathname", async () => {
    const candidate = await inspected();
    const result = await quarantineArchiveOrphan(candidate, orphanDirectory);

    expect(await actualFs.readFile(result.quarantinePath)).toEqual(orphanBytes);
    await expect(actualFs.lstat(candidatePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves a replacement candidate at its original path", async () => {
    const candidate = await inspected();
    const replacement = Buffer.from("replacement candidate\n", "utf8");
    // Unlink-then-recreate can reuse the freed inode, which the dev/inode
    // identity check cannot distinguish from the original candidate. Renaming a
    // coexisting file over the candidate guarantees a distinct inode.
    const replacementPath = join(dirname(candidatePath), "replacement-candidate.jsonl");
    await actualFs.writeFile(replacementPath, replacement);
    expect((await actualFs.lstat(replacementPath)).ino).not.toBe((await actualFs.lstat(candidatePath)).ino);
    await actualFs.rename(replacementPath, candidatePath);

    const error = await quarantineArchiveOrphan(candidate, orphanDirectory).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ArchiveOrphanIntegrityError);
    if (!(error instanceof ArchiveOrphanIntegrityError)) throw new Error("Expected candidate identity integrity error");
    expect(error.reason).toBe("candidate-identity-changed");
    expect(await actualFs.readFile(candidatePath)).toEqual(replacement);
    expect(await actualFs.readFile(error.quarantinePath)).toEqual(orphanBytes);
  });

  it("retains both paths after quarantine byte verification fails", async () => {
    const candidate = await inspected();
    const quarantinePath = join(orphanDirectory, `session-race-${candidate.file.sha256}-1`, "session-info.jsonl");
    const verificationBytes = Buffer.from("tampered\n", "utf8");
    vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
      if (flags === undefined) throw new Error("Expected open flags");
      const handle = await actualFs.open(path, flags, mode);
      if (String(path) === quarantinePath) {
        vi.spyOn(handle, "readFile").mockResolvedValue(verificationBytes);
      }
      return handle;
    });

    const error = await quarantineArchiveOrphan(candidate, orphanDirectory).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ArchiveOrphanIntegrityError);
    if (!(error instanceof ArchiveOrphanIntegrityError)) throw new Error("Expected quarantine byte integrity error");
    expect(error.reason).toBe("quarantine-bytes-mismatch");
    expect(error.quarantinePath).toBe(quarantinePath);
    expect(await actualFs.readFile(candidatePath)).toEqual(orphanBytes);
    expect(await actualFs.readFile(error.quarantinePath)).toEqual(orphanBytes);
  });

  it("preserves the source and retained attempt after quarantine IO fails", async () => {
    for (const failureCase of quarantineFailureCases) {
      await actualFs.rm(orphanDirectory, { recursive: true, force: true });
      resetFileMocks();
      const candidate = await inspected();
      const attemptDirectory = join(orphanDirectory, `session-race-${candidate.file.sha256}-1`);
      const failure = new Error(`${failureCase.name} failed`);
      failureCase.install(failure, attemptDirectory);

      const error = await quarantineArchiveOrphan(candidate, orphanDirectory).catch((caught: unknown) => caught);

      expect(error, failureCase.name).toBe(failure);
      expect(await actualFs.readFile(candidatePath), failureCase.name).toEqual(orphanBytes);
      if (failureCase.retainsAttempt) {
        expect((await actualFs.lstat(attemptDirectory)).isDirectory(), failureCase.name).toBe(true);
        expect(await actualFs.readdir(attemptDirectory), failureCase.name).toEqual([]);
      } else {
        await expect(actualFs.lstat(attemptDirectory), failureCase.name).rejects.toMatchObject({ code: "ENOENT" });
      }
    }
  });

  it("preserves quarantined bytes when final directory synchronization fails after source removal", async () => {
    const candidate = await inspected();
    const attemptDirectory = join(orphanDirectory, `session-race-${candidate.file.sha256}-1`);
    let attemptDirectorySyncs = 0;
    const syncFailure = new Error("final attempt directory sync failed");
    vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
      if (flags === undefined) throw new Error("Expected open flags");
      const handle = await actualFs.open(path, flags, mode);
      if (String(path) === attemptDirectory && flags === (fsConstants.O_RDONLY | fsConstants.O_DIRECTORY)) {
        attemptDirectorySyncs += 1;
        if (attemptDirectorySyncs === 2) vi.spyOn(handle, "sync").mockRejectedValue(syncFailure);
      }
      return handle;
    });

    await expect(quarantineArchiveOrphan(candidate, orphanDirectory)).rejects.toBe(syncFailure);

    expect(await actualFs.readFile(join(attemptDirectory, "session-info.jsonl"))).toEqual(orphanBytes);
    await expect(actualFs.lstat(candidatePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("quarantines across filesystems with the same copy protocol", async (context) => {
    const candidates = ["/dev/shm", "/run/shm"];
    const sourceStat = await actualFs.stat(root);
    let alternateRoot: string | undefined;
    for (const candidateParent of candidates) {
      try {
        const stat = await actualFs.stat(candidateParent);
        if (stat.dev === sourceStat.dev) continue;
        const candidateRoot = await actualFs.mkdtemp(join(candidateParent, "session-orphan-cross-fs-"));
        alternateRoot = candidateRoot;
        extraRoots.push(candidateRoot);
        break;
      } catch {
        // Continue looking for another writable filesystem.
      }
    }
    if (alternateRoot === undefined) {
      context.skip("No writable alternate filesystem was available");
      return;
    }

    const candidate = await inspected();
    const result = await quarantineArchiveOrphan(candidate, join(alternateRoot, "orphans"));
    expect(await actualFs.readFile(result.quarantinePath)).toEqual(orphanBytes);
    expect((await actualFs.stat(result.quarantinePath)).dev).not.toBe(sourceStat.dev);
  });
});
