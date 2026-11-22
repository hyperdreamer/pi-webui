import { createServer, type Server } from "node:net";
import { constants as fsConstants, lstatSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  publishSessionFile,
  readSessionFileSnapshot,
  removeVerifiedSessionFile,
  SessionFileIntegrityError,
  syncSessionDirectory,
  type SessionFileSnapshot,
} from "./sessionArchiveFiles.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    link: vi.fn(actual.link),
    unlink: vi.fn(actual.unlink),
  };
});

let actualFs: typeof fs;
let root: string;

beforeEach(async () => {
  actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  root = await actualFs.mkdtemp(join(tmpdir(), "session-archive-files-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(fs.lstat).mockReset().mockImplementation(actualFs.lstat);
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  vi.mocked(fs.link).mockReset().mockImplementation(actualFs.link);
  vi.mocked(fs.unlink).mockReset().mockImplementation(actualFs.unlink);
  await actualFs.rm(root, { recursive: true, force: true });
});

function sourcePath(name = "source.jsonl"): string {
  return join(root, name);
}

async function writeSource(bytes: Buffer, name = "source.jsonl"): Promise<string> {
  const path = sourcePath(name);
  await actualFs.writeFile(path, bytes);
  return path;
}

async function readSnapshot(path: string): Promise<SessionFileSnapshot> {
  const result = await readSessionFileSnapshot(path);
  if (result.status !== "read") throw new Error(`Expected a readable snapshot for ${path}`);
  return result.snapshot;
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function tempPaths(destinationPath: string): Promise<string[]> {
  return actualFs.readdir(dirname(destinationPath)).then((names) => names
    .filter((name) => name.startsWith(`${basename(destinationPath)}.pi-webui-`) && name.endsWith(".tmp"))
    .map((name) => join(dirname(destinationPath), name)));
}

function installOpenObserver(observer: (handle: fs.FileHandle, path: string, flags: string | number) => void): void {
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected file open flags");
    const openedPath = String(path);
    const handle = await actualFs.open(path, flags, mode);
    observer(handle, openedPath, flags);
    return handle;
  });
}

async function closeServer(server: Server): Promise<void> {
  if (server.listening) {
    server.close();
    await once(server, "close");
  }
}

it("reads a regular session file through a matching non-following descriptor", async () => {
  const bytes = Buffer.from("{\"type\":\"session\"}\n", "utf8");
  const path = await writeSource(bytes);
  const before = await actualFs.lstat(path, { bigint: true });
  const closes: ReturnType<typeof vi.spyOn>[] = [];
  const opened: { path: string; flags: string | number }[] = [];
  installOpenObserver((handle, openedPath, flags) => {
    opened.push({ path: openedPath, flags });
    closes.push(vi.spyOn(handle, "close"));
  });

  const result = await readSessionFileSnapshot(path);

  expect(result).toMatchObject({
    status: "read",
    snapshot: { path, bytes, byteLength: bytes.length, sha256: hash(bytes) },
  });
  if (result.status !== "read") throw new Error("Expected a readable snapshot");
  const after = await actualFs.lstat(path, { bigint: true });
  expect(result.snapshot.identity).toEqual({ dev: before.dev, ino: before.ino });
  expect({ dev: after.dev, ino: after.ino }).toEqual(result.snapshot.identity);
  expect(result.snapshot.bytes).not.toBe(bytes);
  expect(opened).toEqual([{ path, flags: fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK }]);
  expect(closes).toHaveLength(1);
  expect(closes[0]).toHaveBeenCalledTimes(1);
});

it("rejects a symlink or non-regular file without following or blocking on it", async () => {
  const target = await writeSource(Buffer.from("target\n"), "target.jsonl");
  const symlinkPath = sourcePath("link.jsonl");
  const directoryPath = sourcePath("directory.jsonl");
  const fifoPath = sourcePath("pipe.jsonl");
  const socketPath = sourcePath("socket.jsonl");
  await actualFs.symlink(target, symlinkPath);
  await actualFs.mkdir(directoryPath);
  const fifo = spawnSync("mkfifo", [fifoPath]);
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => { resolve(); });
  });

  const paths = [symlinkPath, directoryPath];
  if (fifo.status === 0) paths.push(fifoPath);
  paths.push(socketPath);
  try {
    for (const path of paths) {
      const result = await readSessionFileSnapshot(path);
      expect(result.status).toBe("unavailable");
      if (result.status !== "unavailable") throw new Error("Expected a non-regular file rejection");
      expect(result.reason).toBe("not-regular");
      expect(result.error).toBeInstanceOf(SessionFileIntegrityError);
      expect((await actualFs.lstat(path)).isSymbolicLink()).toBe(path === symlinkPath);
    }
    expect(await actualFs.readFile(target)).toEqual(Buffer.from("target\n"));
  } finally {
    await closeServer(server);
  }
});

it("rejects a path replacement between lstat and open", async () => {
  const originalBytes = Buffer.from("original\n");
  const replacementBytes = Buffer.from("replacement\n");
  const path = await writeSource(originalBytes);
  const replacement = sourcePath("replacement.jsonl");
  const originalLstat = actualFs.lstat;
  let first = true;
  vi.mocked(fs.lstat).mockImplementation(async (candidatePath) => {
    const result = await originalLstat(candidatePath, { bigint: true });
    if (candidatePath === path && first) {
      first = false;
      await actualFs.rename(path, replacement);
      await actualFs.writeFile(path, replacementBytes);
    }
    return result;
  });

  const result = await readSessionFileSnapshot(path);

  expect(result.status).toBe("unavailable");
  if (result.status !== "unavailable") throw new Error("Expected an identity-change rejection");
  expect(result.reason).toBe("identity-changed");
  expect(result.error).toBeInstanceOf(SessionFileIntegrityError);
  expect(await actualFs.readFile(path)).toEqual(replacementBytes);
  expect(await actualFs.readFile(replacement)).toEqual(originalBytes);
});

it("publishes through an exclusive sibling temp and a no-replace link", async () => {
  const bytes = Buffer.from([0, 255, 10, 13, 42]);
  const source = await writeSource(bytes);
  const snapshot = await readSnapshot(source);
  const destination = join(root, "published", "archive.jsonl");
  await actualFs.mkdir(dirname(destination));
  const events: string[] = [];
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === undefined) throw new Error("Expected file open flags");
    const openedPath = String(path);
    const handle = await actualFs.open(path, flags, mode);
    if (openedPath.includes(".pi-webui-") && flags === "wx") {
      events.push("temp-acquire");
      const writeFile = handle.writeFile.bind(handle);
      vi.spyOn(handle, "writeFile").mockImplementation(async (...args) => {
        events.push("temp-write");
        return writeFile(...args);
      });
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        events.push("temp-sync");
        return sync();
      });
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementation(async () => {
        events.push("temp-close");
        return close();
      });
    } else if (openedPath.includes(".pi-webui-")) {
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementation(async () => {
        events.push("pre-link-verification");
        return close();
      });
    } else if (openedPath === destination && flags === (fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)) {
      let syncCalled = false;
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementation(async () => {
        if (!syncCalled) events.push("final-verification");
        return close();
      });
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        syncCalled = true;
        events.push("destination-sync");
        return sync();
      });
    } else if (openedPath === dirname(destination)) {
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        events.push("directory-sync");
        return sync();
      });
    }
    return handle;
  });
  vi.mocked(fs.link).mockImplementation(async (from, to) => {
    events.push("link");
    await actualFs.link(from, to);
  });
  vi.mocked(fs.unlink).mockImplementation(async (path) => {
    if (String(path).includes(".pi-webui-")) events.push("temp-unlink");
    await actualFs.unlink(path);
  });

  const published = await publishSessionFile(snapshot, destination, () => {
    events.push("published");
    expect(lstatSync(destination).isFile()).toBe(true);
  });

  expect(events).toEqual([
    "temp-acquire",
    "temp-write",
    "temp-sync",
    "temp-close",
    "pre-link-verification",
    "link",
    "published",
    "temp-unlink",
    "final-verification",
    "destination-sync",
    "directory-sync",
  ]);
  expect(await actualFs.readFile(destination)).toEqual(bytes);
  expect(published).toMatchObject({ path: destination, bytes, byteLength: bytes.length, sha256: hash(bytes) });
  expect(published.identity).toEqual({
    dev: (await actualFs.lstat(destination, { bigint: true })).dev,
    ino: (await actualFs.lstat(destination, { bigint: true })).ino,
  });
  expect(await tempPaths(destination)).toEqual([]);
});

it("cleans up an owned temp when temp close fails", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const snapshot = await readSnapshot(source);
  const destination = join(root, "destination.jsonl");
  const closeFailure = new Error("temp close failed");
  installOpenObserver((handle, _path, flags) => {
    if (flags === "wx") {
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementation(async () => {
        await close();
        throw closeFailure;
      });
    }
  });

  await expect(publishSessionFile(snapshot, destination)).rejects.toBe(closeFailure);

  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
  await expect(actualFs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await tempPaths(destination)).toEqual([]);
});

it("preserves a publication failure when owned-temp cleanup also fails", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const snapshot = await readSnapshot(source);
  const destination = join(root, "destination.jsonl");
  const writeFailure = new Error("write failed");
  const cleanupFailure = new Error("cleanup failed");
  installOpenObserver((handle, _path, flags) => {
    if (flags === "wx") vi.spyOn(handle, "writeFile").mockRejectedValue(writeFailure);
  });
  vi.mocked(fs.unlink).mockImplementation(async (path) => {
    if (String(path).includes(".pi-webui-")) throw cleanupFailure;
    await actualFs.unlink(path);
  });

  await expect(publishSessionFile(snapshot, destination)).rejects.toBe(writeFailure);
  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
  await expect(actualFs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves a read failure when descriptor close also fails", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const readFailure = new Error("read failed");
  const closeFailure = new Error("close failed");
  installOpenObserver((handle, path) => {
    if (path === source) {
      vi.spyOn(handle, "readFile").mockRejectedValue(readFailure);
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementation(async () => {
        await close();
        throw closeFailure;
      });
    }
  });

  const result = await readSessionFileSnapshot(source);

  expect(result).toEqual({ status: "unavailable", reason: "read-failed", error: readFailure });
});

it("preserves a synchronization failure when directory close also fails", async () => {
  const syncFailure = new Error("sync failed");
  const closeFailure = new Error("close failed");
  installOpenObserver((handle, path, flags) => {
    if (path === root && flags === (fsConstants.O_RDONLY | fsConstants.O_DIRECTORY)) {
      vi.spyOn(handle, "sync").mockRejectedValue(syncFailure);
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementation(async () => {
        await close();
        throw closeFailure;
      });
    }
  });

  await expect(syncSessionDirectory(root)).rejects.toBe(syncFailure);
});

it("preserves an occupied publication destination including a broken symlink", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const snapshot = await readSnapshot(source);
  const destination = join(root, "destination.jsonl");
  const occupiedBytes = Buffer.from("occupied\n");
  await actualFs.writeFile(destination, occupiedBytes);
  await expect(publishSessionFile(snapshot, destination)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await actualFs.readFile(destination)).toEqual(occupiedBytes);
  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));

  await actualFs.unlink(destination);
  const brokenTarget = join(root, "missing-target");
  await actualFs.symlink(brokenTarget, destination);
  await expect(publishSessionFile(snapshot, destination)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await actualFs.readlink(destination)).toBe(brokenTarget);
  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
});

it("removes only its own temp after a publication write failure", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const snapshot = await readSnapshot(source);
  const destination = join(root, "destination.jsonl");
  const failure = new Error("write failed");
  installOpenObserver((handle, path, flags) => {
    if (flags === "wx") vi.spyOn(handle, "writeFile").mockRejectedValue(failure);
  });

  await expect(publishSessionFile(snapshot, destination)).rejects.toBe(failure);

  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
  await expect(actualFs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await tempPaths(destination)).toEqual([]);
});

it("preserves a temp collision that it did not create", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const snapshot = await readSnapshot(source);
  const destination = join(root, "destination.jsonl");
  let collisionPath: string | undefined;
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    if (flags === "wx" && collisionPath === undefined) {
      collisionPath = String(path);
      await actualFs.writeFile(path, Buffer.from("collision\n"));
    }
    return actualFs.open(path, flags, mode);
  });

  await expect(publishSessionFile(snapshot, destination)).rejects.toMatchObject({ code: "EEXIST" });

  if (collisionPath === undefined) throw new Error("Expected an exclusive temp collision");
  expect(await actualFs.readFile(collisionPath)).toEqual(Buffer.from("collision\n"));
  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
  await expect(actualFs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects corrupted temp bytes before linking the destination", async () => {
  const source = await writeSource(Buffer.from("ABCD"));
  const snapshot = await readSnapshot(source);
  for (const corrupted of [Buffer.from("different-length"), Buffer.from("WXYZ")]) {
    const destination = join(root, `destination-${String(corrupted.length)}.jsonl`);
    const linked = vi.mocked(fs.link);
    linked.mockClear();
    installOpenObserver((handle, _path, flags) => {
      if (flags === "wx") {
        const originalWriteFile = handle.writeFile.bind(handle);
        vi.spyOn(handle, "writeFile").mockImplementation(async () => {
          await handle.truncate(0);
          await originalWriteFile(corrupted);
        });
      }
    });

    const result = await publishSessionFile(snapshot, destination).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(SessionFileIntegrityError);
    if (!(result instanceof SessionFileIntegrityError)) throw new Error("Expected a publication integrity error");
    expect(result.path).toContain(".pi-webui-");
    expect(result.reason).toBe("publication-bytes-mismatch");
    expect(linked).not.toHaveBeenCalled();
    await expect(actualFs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await tempPaths(destination)).toEqual([]);
    vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  }
});

it("preserves a published destination when later verification or synchronization fails", async () => {
  const source = await writeSource(Buffer.from("source\n"));
  const snapshot = await readSnapshot(source);
  const verificationDestination = join(root, "verification.jsonl");
  let publishedIdentity: { dev: bigint; ino: bigint } | undefined;
  await expect(publishSessionFile(snapshot, verificationDestination, () => {
    const [tempPath] = tempPathsSync(verificationDestination);
    if (tempPath === undefined) throw new Error("Expected the owned temp link");
    publishedIdentity = lstatSync(tempPath, { bigint: true });
    unlinkSync(verificationDestination);
    writeFileSync(verificationDestination, "source\n");
  })).rejects.toMatchObject({
    path: verificationDestination,
    reason: "publication-bytes-mismatch",
  });
  if (publishedIdentity === undefined) throw new Error("Expected the published identity");
  const replacementIdentity = await actualFs.lstat(verificationDestination, { bigint: true });
  expect(replacementIdentity).not.toEqual(publishedIdentity);
  expect(await actualFs.readFile(verificationDestination)).toEqual(Buffer.from("source\n"));
  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
  expect(await tempPaths(verificationDestination)).toEqual([]);

  const syncDestination = join(root, "sync.jsonl");
  const syncFailure = new Error("directory sync failed");
  installOpenObserver((handle, path, flags) => {
    if (path === dirname(syncDestination) && flags === (fsConstants.O_RDONLY | fsConstants.O_DIRECTORY)) {
      vi.spyOn(handle, "sync").mockRejectedValue(syncFailure);
    }
  });
  await expect(publishSessionFile(snapshot, syncDestination)).rejects.toBe(syncFailure);
  expect(await actualFs.readFile(syncDestination)).toEqual(Buffer.from("source\n"));
  expect(await actualFs.readFile(source)).toEqual(Buffer.from("source\n"));
  expect(await tempPaths(syncDestination)).toEqual([]);
});

function tempPathsSync(destinationPath: string): string[] {
  return readdirSync(dirname(destinationPath)).filter((name) =>
    name.startsWith(`${basename(destinationPath)}.pi-webui-`) && name.endsWith(".tmp"),
  ).map((name) => join(dirname(destinationPath), name));
}


it("removes a source only after rechecking its inspected device and inode", async () => {
  const originalBytes = Buffer.from("original\n");
  const source = await writeSource(originalBytes, "remove.jsonl");
  const snapshot = await readSnapshot(source);
  const replacement = Buffer.from("replacement\n");
  // A replacement must occupy a distinct inode. Unlink-then-recreate does not
  // guarantee that: a filesystem may immediately reuse the freed inode, which
  // the dev/inode identity check cannot distinguish from the original file.
  // Renaming a coexisting file over the source guarantees a fresh inode.
  const replacementPath = sourcePath("replacement.jsonl");
  await actualFs.writeFile(replacementPath, replacement);
  expect((await actualFs.lstat(replacementPath)).ino).not.toBe((await actualFs.lstat(source)).ino);
  await actualFs.rename(replacementPath, source);
  await expect(removeVerifiedSessionFile(snapshot)).rejects.toMatchObject({
    path: source,
    reason: "source-identity-changed",
    message: `Session file identity changed before removal at ${source}`,
  });
  expect(await actualFs.readFile(source)).toEqual(replacement);

  await actualFs.unlink(source);
  await expect(removeVerifiedSessionFile(snapshot)).rejects.toMatchObject({ reason: "source-identity-changed" });
  await actualFs.mkdir(source);
  await expect(removeVerifiedSessionFile(snapshot)).rejects.toMatchObject({ reason: "source-identity-changed" });
  expect((await actualFs.lstat(source)).isDirectory()).toBe(true);
});

it("closes directory handles after successful and failed synchronization", async () => {
  const closed: ReturnType<typeof vi.spyOn>[] = [];
  installOpenObserver((handle, path, flags) => {
    if (path === root && flags === (fsConstants.O_RDONLY | fsConstants.O_DIRECTORY)) closed.push(vi.spyOn(handle, "close"));
  });
  await syncSessionDirectory(root);
  expect(closed).toHaveLength(1);
  expect(closed[0]).toHaveBeenCalledTimes(1);

  const failure = new Error("sync failed");
  closed.length = 0;
  vi.mocked(fs.open).mockReset().mockImplementation(async (path, flags, mode) => {
    const handle = await actualFs.open(path, flags, mode);
    if (String(path) === root) {
      closed.push(vi.spyOn(handle, "close"));
      vi.spyOn(handle, "sync").mockRejectedValue(failure);
    }
    return handle;
  });
  await expect(syncSessionDirectory(root)).rejects.toBe(failure);
  expect(closed).toHaveLength(1);
  expect(closed[0]).toHaveBeenCalledTimes(1);
});
