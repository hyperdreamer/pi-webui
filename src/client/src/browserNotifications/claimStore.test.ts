import { describe, expect, it } from "vitest";
import {
  ALERT_DELIVERY_HORIZON_MS,
  browserCompletionIdentity,
  type BrowserCompletionCandidate,
} from "./completionCandidates";
import {
  BROWSER_NOTIFICATION_CLAIMS_STORE,
  BROWSER_NOTIFICATION_DB_NAME,
  BROWSER_NOTIFICATION_DB_VERSION,
  CLAIM_RETENTION_MS,
  createBrowserNotificationClaimStore,
  type BrowserNotificationClaimGateResult,
  type BrowserNotificationClaimRecord,
  type BrowserNotificationClaimStoreOptions,
} from "./claimStore";

const NOW = 1_800_000_000_000;
const MACHINE = "machine-a";

function completion(
  overrides: Partial<BrowserCompletionCandidate> = {},
): BrowserCompletionCandidate {
  const sessionId = overrides.sessionId ?? "session-1";
  const workspacePath = overrides.workspacePath ?? "/repo";
  const completionOrder = overrides.completionOrder ?? 4;
  const completedAtMs = overrides.completedAtMs ?? NOW;
  return {
    kind: "completion",
    machineId: overrides.machineId ?? MACHINE,
    catalogId: overrides.catalogId ?? "catalog-a",
    catalogRevision: overrides.catalogRevision ?? 7,
    sessionId,
    workspacePath,
    receivedAt: overrides.receivedAt ?? NOW,
    expiresAt: overrides.expiresAt ?? NOW + 30_000,
    completionOrder,
    unread: overrides.unread ?? {
      sessionId,
      cwd: workspacePath,
      completionOrder,
      completedAt: new Date(completedAtMs).toISOString(),
    },
    completedAtMs,
  };
}

function allowClaim(): BrowserNotificationClaimGateResult {
  return { ok: true };
}

function createStore(factory: FakeIndexedDB, now: () => number = () => NOW) {
  const options: BrowserNotificationClaimStoreOptions = {
    // The fake implements exactly the open surface exercised by this adapter.
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- A complete DOM IDBFactory fake would add unrelated browser API surface.
    indexedDB: factory as unknown as BrowserNotificationClaimStoreOptions["indexedDB"],
    now,
  };
  return createBrowserNotificationClaimStore(options);
}

describe("browser notification claim store", () => {
  it("claim_schema_is_origin_shared_version_one", async () => {
    const indexedDB = new FakeIndexedDB();
    const first = createStore(indexedDB);
    const second = createStore(indexedDB);

    expect(await first.open()).toEqual({ state: "available" });
    expect(await second.open()).toEqual({ state: "available" });

    expect(indexedDB.openCalls).toEqual([
      { name: BROWSER_NOTIFICATION_DB_NAME, version: BROWSER_NOTIFICATION_DB_VERSION },
      { name: BROWSER_NOTIFICATION_DB_NAME, version: BROWSER_NOTIFICATION_DB_VERSION },
    ]);
    expect(indexedDB.state.version).toBe(1);
    expect(indexedDB.state.stores.get(BROWSER_NOTIFICATION_CLAIMS_STORE)).toEqual({
      keyPath: null,
      autoIncrement: false,
      indexes: [],
    });

    const claim = completion();
    const identity = browserCompletionIdentity(claim);
    expect(await first.tryClaim(claim, "displayed", allowClaim)).toEqual({
      kind: "claimed",
      record: {
        disposition: "displayed",
        claimedAt: NOW,
        machineId: claim.machineId,
        completionOrder: claim.completionOrder,
      },
    });
    expect(await second.tryClaim(claim, "displayed", allowClaim)).toEqual({
      kind: "existing",
      record: indexedDB.rawRecords().get(identity),
    });
    expect(indexedDB.rawRecords().size).toBe(1);

    first.close();
    second.close();
  });

  it("claim_read_and_write_share_one_transaction", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createStore(indexedDB);
    await store.open();
    const completionGate = indexedDB.holdNextCompletion();
    const claim = completion();
    let settled = false;
    const resultPromise = store.tryClaim(claim, "displayed", allowClaim).then((result) => {
      settled = true;
      return result;
    });

    await completionGate.entered;
    expect(settled).toBe(false);
    expect(indexedDB.rawRecords().size).toBe(0);
    const transaction = indexedDB.transactions.at(-1);
    expect(transaction?.operations).toEqual([
      `get:${browserCompletionIdentity(claim)}`,
      `add:${browserCompletionIdentity(claim)}`,
    ]);
    expect(transaction?.mode).toBe("readwrite");

    completionGate.release();
    const result = await resultPromise;
    const record = {
      disposition: "displayed" as const,
      claimedAt: NOW,
      machineId: claim.machineId,
      completionOrder: claim.completionOrder,
    };
    expect(result).toEqual({ kind: "claimed", record });
    expect(indexedDB.rawRecords()).toEqual(new Map([
      [browserCompletionIdentity(claim), record],
    ]));
    store.close();
  });

  it("claim_race_has_one_winner", async () => {
    const indexedDB = new FakeIndexedDB();
    const first = createStore(indexedDB);
    const second = createStore(indexedDB);
    await Promise.all([first.open(), second.open()]);
    const claim = completion();

    const results = await Promise.all([
      first.tryClaim(claim, "displayed", allowClaim),
      second.tryClaim(claim, "displayed", allowClaim),
    ]);
    let constructionCount = 0;
    for (const result of results) {
      if (result.kind === "claimed") constructionCount += 1;
    }

    expect(results.filter((result) => result.kind === "claimed")).toHaveLength(1);
    expect(results.filter((result) => result.kind === "existing")).toHaveLength(1);
    expect(indexedDB.rawRecords().size).toBe(1);
    expect(constructionCount).toBe(1);
    first.close();
    second.close();
  });

  it("reverse_order_commits_preserve_independent_completions", async () => {
    const indexedDB = new FakeIndexedDB();
    const first = createStore(indexedDB);
    const second = createStore(indexedDB);
    await Promise.all([first.open(), second.open()]);
    const laterOrder = completion({ sessionId: "session-a", completionOrder: 20 });
    const earlierOrder = completion({ sessionId: "session-b", completionOrder: 10 });

    expect(await first.tryClaim(laterOrder, "displayed", allowClaim)).toMatchObject({ kind: "claimed" });
    expect(await second.tryClaim(earlierOrder, "displayed", allowClaim)).toMatchObject({ kind: "claimed" });
    expect(indexedDB.rawRecords()).toEqual(new Map([
      [browserCompletionIdentity(laterOrder), {
        disposition: "displayed",
        claimedAt: NOW,
        machineId: MACHINE,
        completionOrder: 20,
      }],
      [browserCompletionIdentity(earlierOrder), {
        disposition: "displayed",
        claimedAt: NOW,
        machineId: MACHINE,
        completionOrder: 10,
      }],
    ]));
    expect(await first.tryClaim(laterOrder, "displayed", allowClaim)).toMatchObject({ kind: "existing" });
    expect(await second.tryClaim(earlierOrder, "displayed", allowClaim)).toMatchObject({ kind: "existing" });
    first.close();
    second.close();
  });

  it("retention_prunes_strictly_by_age", async () => {
    let now = NOW;
    const indexedDB = new FakeIndexedDB();
    const store = createStore(indexedDB, () => now);
    await store.open();
    const target = completion({ sessionId: "target", completedAtMs: NOW });
    const younger = completion({ sessionId: "younger", completedAtMs: NOW + 1_000 });
    const targetKey = browserCompletionIdentity(target);
    const youngerKey = browserCompletionIdentity(younger);
    const youngerRecord: BrowserNotificationClaimRecord = {
      disposition: "suppressed",
      claimedAt: NOW + 1_000,
      machineId: younger.machineId,
      completionOrder: younger.completionOrder,
    };

    expect(await store.tryClaim(target, "displayed", allowClaim)).toMatchObject({ kind: "claimed" });
    now = NOW + 1_000;
    expect(await store.tryClaim(younger, "suppressed", allowClaim)).toEqual({
      kind: "claimed",
      record: youngerRecord,
    });

    now = NOW + CLAIM_RETENTION_MS - 1;
    expect(await store.prune()).toEqual({ ok: true, removed: 0 });
    expect(indexedDB.rawRecords().has(targetKey)).toBe(true);

    now = NOW + CLAIM_RETENTION_MS;
    expect(await store.prune()).toEqual({ ok: true, removed: 0 });
    expect(indexedDB.rawRecords().has(targetKey)).toBe(true);

    now = NOW + CLAIM_RETENTION_MS + 1;
    expect(await store.prune()).toEqual({ ok: true, removed: 1 });
    const records = indexedDB.rawRecords();
    expect(records.has(targetKey)).toBe(false);
    expect(records.get(youngerKey)).toEqual(youngerRecord);
    store.close();
  });

  it("queued_prune_observes_the_prior_claim_commit", async () => {
    let claimTime = NOW + 1_000;
    const indexedDB = new FakeIndexedDB();
    const claimant = createStore(indexedDB, () => claimTime);
    const pruner = createStore(indexedDB, () => NOW + CLAIM_RETENTION_MS + 1);
    await Promise.all([claimant.open(), pruner.open()]);

    const younger = completion({ sessionId: "younger", completedAtMs: claimTime });
    const youngerRecord: BrowserNotificationClaimRecord = {
      disposition: "suppressed",
      claimedAt: claimTime,
      machineId: younger.machineId,
      completionOrder: younger.completionOrder,
    };
    expect(await claimant.tryClaim(younger, "suppressed", allowClaim)).toEqual({
      kind: "claimed",
      record: youngerRecord,
    });
    const retainedRecords = new Map([[browserCompletionIdentity(younger), youngerRecord]]);

    claimTime = NOW;
    const older = completion({ sessionId: "older" });
    const completionGate = indexedDB.holdNextCompletion();
    const claimPromise = claimant.tryClaim(older, "displayed", allowClaim);
    await completionGate.entered;
    expect(indexedDB.rawRecords()).toEqual(retainedRecords);

    const prunePromise = pruner.prune();
    await Promise.resolve();
    expect(indexedDB.state.transactionQueue).toHaveLength(1);
    expect(indexedDB.rawRecords()).toEqual(retainedRecords);
    completionGate.release();

    expect(await claimPromise).toEqual({
      kind: "claimed",
      record: {
        disposition: "displayed",
        claimedAt: NOW,
        machineId: older.machineId,
        completionOrder: older.completionOrder,
      },
    });
    expect(await prunePromise).toEqual({ ok: true, removed: 1 });
    expect(indexedDB.rawRecords()).toEqual(retainedRecords);
    claimant.close();
    pruner.close();
  });

  it("more_than_two_thousand_claims_remain_inside_horizon", async () => {
    let now = NOW;
    const indexedDB = new FakeIndexedDB();
    const store = createStore(indexedDB, () => now);
    await store.open();
    let firstCandidate: BrowserCompletionCandidate | undefined;

    for (let index = 0; index < 2_001; index += 1) {
      now = NOW + index;
      const claim = completion({
        sessionId: `session-${String(index)}`,
        completionOrder: index + 1,
        receivedAt: now,
        expiresAt: now + 30_000,
        completedAtMs: now,
      });
      firstCandidate ??= claim;
      const result = await store.tryClaim(claim, "displayed", allowClaim);
      expect(result.kind).toBe("claimed");
    }

    now = NOW + 2_001;
    expect(await store.prune()).toEqual({ ok: true, removed: 0 });
    expect(indexedDB.rawRecords().size).toBe(2_001);
    const firstCandidateValue = firstCandidate;
    if (firstCandidateValue === undefined) throw new Error("Expected the first candidate to be retained");
    expect(await store.tryClaim(firstCandidateValue, "displayed", allowClaim)).toMatchObject({ kind: "existing" });
    store.close();
  });

  it("mark_blocked_preserves_claim_identity_and_age", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createStore(indexedDB);
    await store.open();
    const claim = completion();
    const identity = browserCompletionIdentity(claim);
    const claimed: BrowserNotificationClaimRecord = {
      disposition: "displayed",
      claimedAt: NOW,
      machineId: claim.machineId,
      completionOrder: claim.completionOrder,
    };
    expect(await store.tryClaim(claim, "displayed", allowClaim)).toEqual({ kind: "claimed", record: claimed });

    expect(await store.markBlocked(identity, NOW)).toEqual({ kind: "blocked" });
    expect(indexedDB.rawRecords()).toEqual(new Map([[identity, { ...claimed, disposition: "blocked" }]]));
    expect(await store.markBlocked(identity, NOW + 1)).toEqual({ kind: "absent" });
    expect(await store.markBlocked(JSON.stringify(["missing"]), NOW)).toEqual({ kind: "absent" });
    expect(indexedDB.rawRecords()).toEqual(new Map([[identity, { ...claimed, disposition: "blocked" }]]));
    store.close();
  });

  it("claim_store_open_upgrade_write_and_quota_fail_closed", async () => {
    const store = createBrowserNotificationClaimStore({ indexedDB: undefined, now: () => 0 });
    expect(await store.open()).toEqual({ state: "unavailable", reason: "indexeddb-unavailable" });
    store.close();

    const openFailureDb = new FakeIndexedDB({ openError: domError("UnknownError") });
    const openFailureStore = createStore(openFailureDb);
    expect(await openFailureStore.open()).toEqual({ state: "unavailable", reason: "open-failed" });
    expect(await openFailureStore.prune()).toEqual({ ok: false, reason: "open-failed" });
    openFailureStore.close();

    const openQuotaDb = new FakeIndexedDB({ openError: domError("QuotaExceededError") });
    const openQuotaStore = createStore(openQuotaDb);
    expect.soft(await openQuotaStore.open()).toEqual({ state: "unavailable", reason: "quota-exceeded" });
    expect.soft(await openQuotaStore.tryClaim(completion(), "displayed", allowClaim)).toEqual({
      kind: "unavailable",
      reason: "quota-exceeded",
    });
    expect(openQuotaDb.rawRecords().size).toBe(0);
    openQuotaStore.close();

    const synchronousQuotaStore = createBrowserNotificationClaimStore({
      indexedDB: { open() { throw domError("QuotaExceededError"); } },
      now: () => NOW,
    });
    expect.soft(await synchronousQuotaStore.open()).toEqual({ state: "unavailable", reason: "quota-exceeded" });
    expect.soft(await synchronousQuotaStore.prune()).toEqual({ ok: false, reason: "quota-exceeded" });
    synchronousQuotaStore.close();

    const synchronousFailureStore = createBrowserNotificationClaimStore({
      indexedDB: { open() { throw domError("UnknownError"); } },
      now: () => NOW,
    });
    expect(await synchronousFailureStore.open()).toEqual({ state: "unavailable", reason: "open-failed" });
    synchronousFailureStore.close();

    const blockedDb = new FakeIndexedDB({ blocked: true });
    const blockedStore = createStore(blockedDb);
    expect(await blockedStore.open()).toEqual({ state: "unavailable", reason: "upgrade-blocked" });
    blockedStore.close();

    const writeFailureDb = new FakeIndexedDB();
    const writeFailureStore = createStore(writeFailureDb);
    await writeFailureStore.open();
    writeFailureDb.failNextAdd(domError("UnknownError"));
    expect(await writeFailureStore.tryClaim(completion(), "displayed", allowClaim)).toEqual({
      kind: "unavailable",
      reason: "write-failed",
    });
    expect(writeFailureDb.rawRecords().size).toBe(0);
    writeFailureStore.close();

    const abortDb = new FakeIndexedDB();
    const abortStore = createStore(abortDb);
    await abortStore.open();
    abortDb.abortNextTransactionAfterGet();
    expect(await abortStore.tryClaim(completion(), "displayed", allowClaim)).toEqual({
      kind: "unavailable",
      reason: "write-failed",
    });
    expect(abortDb.rawRecords().size).toBe(0);
    abortStore.close();

    const quotaDb = new FakeIndexedDB();
    const quotaStore = createStore(quotaDb);
    await quotaStore.open();
    const younger = completion({ sessionId: "younger-retained" });
    expect(await quotaStore.tryClaim(younger, "suppressed", allowClaim)).toMatchObject({ kind: "claimed" });
    const retainedBeforeQuota = JSON.stringify([...quotaDb.rawRecords()]);
    quotaDb.failNextAdd(domError("QuotaExceededError"));
    expect(await quotaStore.tryClaim(completion({ sessionId: "quota-target" }), "displayed", allowClaim)).toEqual({
      kind: "unavailable",
      reason: "quota-exceeded",
    });
    expect(JSON.stringify([...quotaDb.rawRecords()])).toBe(retainedBeforeQuota);
    quotaStore.close();
  });

  it("claim_transaction_rechecks_horizon_before_write", async () => {
    let now = NOW;
    const indexedDB = new FakeIndexedDB();
    const store = createStore(indexedDB, () => now);
    await store.open();
    const getGate = indexedDB.holdNextGet();
    const claim = completion({ completedAtMs: NOW });
    const resultPromise = store.tryClaim(claim, "displayed", allowClaim);

    await getGate.entered;
    now = NOW + ALERT_DELIVERY_HORIZON_MS + 1;
    getGate.release();

    expect(await resultPromise).toEqual({ kind: "rejected", reason: "older-than-horizon" });
    expect(indexedDB.rawRecords().has(browserCompletionIdentity(claim))).toBe(false);
    store.close();
  });

  it("claim_post_request_abort_never_authorizes_delivery", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createStore(indexedDB);
    await store.open();
    const claim = completion();
    indexedDB.abortNextTransactionAfterAdd();
    let constructionCount = 0;
    const result = await store.tryClaim(claim, "displayed", allowClaim);
    if (result.kind === "claimed") constructionCount += 1;

    expect(indexedDB.transactions.at(-1)?.successfulAddRequests).toBe(1);
    expect(result).toEqual({ kind: "unavailable", reason: "write-failed" });
    expect(indexedDB.rawRecords().has(browserCompletionIdentity(claim))).toBe(false);
    expect(constructionCount).toBe(0);
    store.close();
  });

  it("late_open_and_versionchange_close_connections", async () => {
    const indexedDB = new FakeIndexedDB({ deferOpen: true });
    const pendingStore = createStore(indexedDB);
    const pendingOpen = pendingStore.open();
    const deferredRequest = indexedDB.deferredOpenRequests[0];
    if (deferredRequest === undefined) throw new Error("Expected a deferred open request");
    pendingStore.close();
    expect(await pendingOpen).toEqual({ state: "unavailable", reason: "open-failed" });
    indexedDB.completeDeferredOpen(deferredRequest);
    expect(indexedDB.connections[0]?.closed).toBe(true);
    expect(pendingStore.coordination).toEqual({ state: "unavailable", reason: "open-failed" });

    const liveDb = new FakeIndexedDB();
    const liveStore = createStore(liveDb);
    expect(await liveStore.open()).toEqual({ state: "available" });
    const connection = liveDb.connections[0];
    expect(connection?.closed).toBe(false);
    liveDb.dispatchVersionChange();
    expect(connection?.closed).toBe(true);
    liveStore.close();
  });
});

interface FakeStoreSchema {
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly indexes: readonly string[];
}

interface DeferredGate {
  readonly entered: Promise<void>;
  release(): void;
  arrive(): void;
  waitForRelease(): Promise<void>;
}

function deferredGate(): DeferredGate {
  let signalEntered: () => void = () => undefined;
  let signalRelease: () => void = () => undefined;
  let hasArrived = false;
  const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
  const released = new Promise<void>((resolve) => { signalRelease = resolve; });
  return {
    entered,
    release: signalRelease,
    arrive() {
      if (hasArrived) return;
      hasArrived = true;
      signalEntered();
    },
    waitForRelease: () => released,
  };
}

interface FakeIndexedDBOptions {
  readonly openError?: DOMException;
  readonly blocked?: boolean;
  readonly deferOpen?: boolean;
}

interface FakeOpenCall {
  readonly name: string;
  readonly version: number | undefined;
}

interface FakeDatabaseState {
  version: number;
  readonly stores: Map<string, FakeStoreSchema>;
  readonly records: Map<string, unknown>;
  readonly transactions: FakeTransaction[];
  readonly transactionQueue: FakeTransaction[];
  readonly connections: FakeDatabase[];
  activeTransaction: FakeTransaction | undefined;
  nextAddError: DOMException | undefined;
  abortAfterGet: boolean;
  abortAfterAdd: boolean;
  readonly getGates: DeferredGate[];
  readonly completionGates: DeferredGate[];
}

class FakeIndexedDB {
  readonly state: FakeDatabaseState = {
    version: 0,
    stores: new Map(),
    records: new Map(),
    transactions: [],
    transactionQueue: [],
    connections: [],
    activeTransaction: undefined,
    nextAddError: undefined,
    abortAfterGet: false,
    abortAfterAdd: false,
    getGates: [],
    completionGates: [],
  };
  readonly openCalls: FakeOpenCall[] = [];
  readonly deferredOpenRequests: FakeOpenRequest[] = [];
  readonly connections = this.state.connections;
  readonly transactions = this.state.transactions;
  private readonly options: FakeIndexedDBOptions;

  constructor(options: FakeIndexedDBOptions = {}) {
    this.options = options;
  }

  open(name: string, version?: number): FakeOpenRequest {
    const request = new FakeOpenRequest();
    this.openCalls.push({ name, version });
    if (this.options.deferOpen === true) {
      this.deferredOpenRequests.push(request);
    } else {
      queueMicrotask(() => { this.finishOpen(request); });
    }
    return request;
  }

  rawRecords(): Map<string, BrowserNotificationClaimRecord> {
    return new Map([...this.state.records].map(([key, record]) => [
      key,
      cloneRecord(record),
    ]));
  }

  holdNextGet(): DeferredGate {
    const gate = deferredGate();
    this.state.getGates.push(gate);
    return gate;
  }

  holdNextCompletion(): DeferredGate {
    const gate = deferredGate();
    this.state.completionGates.push(gate);
    return gate;
  }

  failNextAdd(error: DOMException): void {
    this.state.nextAddError = error;
  }

  abortNextTransactionAfterGet(): void {
    this.state.abortAfterGet = true;
  }

  abortNextTransactionAfterAdd(): void {
    this.state.abortAfterAdd = true;
  }

  completeDeferredOpen(request: FakeOpenRequest): void {
    this.finishOpen(request);
  }

  dispatchVersionChange(): void {
    for (const connection of this.connections) connection.dispatchVersionChange();
  }

  private finishOpen(request: FakeOpenRequest): void {
    if (this.options.openError !== undefined) {
      request.fail(this.options.openError);
      return;
    }
    if (this.options.blocked === true) {
      request.dispatchBlocked();
      return;
    }

    const requestedVersion = this.openCalls.find((call) => call.version !== undefined)?.version ?? 1;
    const oldVersion = this.state.version;
    const connection = new FakeDatabase(this.state);
    this.connections.push(connection);
    request.setResult(connection);
    if (requestedVersion > oldVersion) {
      this.state.version = requestedVersion;
      connection.setVersion(requestedVersion);
      request.dispatchUpgrade(oldVersion, requestedVersion);
    }
    request.dispatchSuccess();
  }
}

class FakeOpenRequest {
  result: FakeDatabase | undefined;
  error: DOMException | null = null;
  onupgradeneeded: ((event: IDBVersionChangeEvent) => unknown) | null = null;
  onblocked: ((event: Event) => unknown) | null = null;
  onsuccess: ((event: Event) => unknown) | null = null;
  onerror: ((event: Event) => unknown) | null = null;

  setResult(database: FakeDatabase): void {
    this.result = database;
  }

  dispatchUpgrade(oldVersion: number, newVersion: number): void {
    const database = this.result;
    if (database === undefined) throw new Error("Open upgrade needs its database result");
    database.setVersion(newVersion);
    const event = Object.assign(new Event("upgradeneeded"), { oldVersion, newVersion });
    this.onupgradeneeded?.(event);
  }

  dispatchBlocked(): void {
    this.onblocked?.(new Event("blocked"));
  }

  dispatchSuccess(): void {
    this.onsuccess?.(new Event("success"));
  }

  fail(error: DOMException): void {
    this.error = error;
    this.onerror?.(new Event("error"));
  }
}

class FakeDOMStringList {
  constructor(private readonly values: () => readonly string[]) {}

  contains(value: string): boolean {
    return this.values().includes(value);
  }

  get length(): number {
    return this.values().length;
  }

  item(index: number): string | null {
    return this.values()[index] ?? null;
  }
}

class FakeDatabase {
  closed = false;
  onversionchange: ((event: IDBVersionChangeEvent) => unknown) | null = null;
  private currentVersion: number;

  constructor(private readonly state: FakeDatabaseState) {
    this.currentVersion = state.version;
  }

  get version(): number {
    return this.currentVersion;
  }

  get objectStoreNames(): FakeDOMStringList {
    return new FakeDOMStringList(() => [...this.state.stores.keys()]);
  }

  setVersion(version: number): void {
    this.currentVersion = version;
  }

  createObjectStore(name: string, options: IDBObjectStoreParameters = {}): FakeObjectStoreMetadata {
    if (this.state.stores.has(name)) throw domError("ConstraintError");
    const schema: FakeStoreSchema = {
      keyPath: options.keyPath ?? null,
      autoIncrement: options.autoIncrement ?? false,
      indexes: [],
    };
    this.state.stores.set(name, schema);
    return new FakeObjectStoreMetadata(schema);
  }

  transaction(storeNames: string | string[], mode: IDBTransactionMode = "readonly"): FakeTransaction {
    if (this.closed) throw domError("InvalidStateError");
    const name = Array.isArray(storeNames) ? storeNames[0] : storeNames;
    if (name === undefined || !this.state.stores.has(name)) throw domError("NotFoundError");
    return new FakeTransaction(this.state, mode, name);
  }

  close(): void {
    this.closed = true;
  }

  dispatchVersionChange(): void {
    if (this.closed) return;
    const event = Object.assign(new Event("versionchange"), { oldVersion: 1, newVersion: 2 });
    this.onversionchange?.(event);
  }
}

class FakeObjectStoreMetadata {
  readonly name = BROWSER_NOTIFICATION_CLAIMS_STORE;
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly indexNames = new FakeDOMStringList(() => []);

  constructor(schema: FakeStoreSchema) {
    this.keyPath = schema.keyPath;
    this.autoIncrement = schema.autoIncrement;
  }

  createIndex(): never {
    throw new Error("The claim store schema has no indexes");
  }
}

interface FakeFailableRequest {
  fail(error: DOMException): void;
}

class FakeRequest<T> {
  result: T | undefined;
  error: DOMException | null = null;
  onsuccess: ((event: Event) => unknown) | null = null;
  onerror: ((event: Event) => unknown) | null = null;

  succeed(result: T): void {
    this.result = result;
    this.onsuccess?.(new Event("success"));
  }

  fail(error: DOMException): void {
    this.error = error;
    this.onerror?.(new Event("error"));
  }
}

type FakeOperation =
  | { readonly kind: "get"; readonly key: string; readonly request: FakeRequest<unknown> }
  | { readonly kind: "add"; readonly key: string; readonly value: unknown; readonly request: FakeRequest<IDBValidKey> }
  | { readonly kind: "put"; readonly key: string; readonly value: unknown; readonly request: FakeRequest<IDBValidKey> }
  | { readonly kind: "cursor-open"; readonly request: FakeRequest<FakeCursor | null> }
  | { readonly kind: "cursor"; readonly keys: readonly string[]; readonly index: number; readonly request: FakeRequest<FakeCursor | null> }
  | { readonly kind: "cursor-delete"; readonly key: string; readonly request: FakeRequest<undefined> };

class FakeTransaction {
  readonly operations: string[] = [];
  successfulAddRequests = 0;
  error: DOMException | null = null;
  oncomplete: ((event: Event) => unknown) | null = null;
  onabort: ((event: Event) => unknown) | null = null;
  onerror: ((event: Event) => unknown) | null = null;
  private readonly queuedOperations: FakeOperation[] = [];
  private readonly stagedWrites = new Map<string, unknown>();
  private readonly stagedDeletes = new Set<string>();
  private started = false;
  private ended = false;
  private pumpScheduled = false;

  constructor(
    private readonly state: FakeDatabaseState,
    readonly mode: IDBTransactionMode,
    private readonly storeName: string,
  ) {
    state.transactions.push(this);
    state.transactionQueue.push(this);
    this.startNextTransaction();
  }

  objectStore(name: string): FakeObjectStore {
    if (name !== this.storeName) throw domError("NotFoundError");
    return new FakeObjectStore(this);
  }

  queue(operation: FakeOperation): void {
    if (this.ended) throw domError("TransactionInactiveError");
    this.queuedOperations.push(operation);
    this.schedulePump();
  }

  read(key: string): unknown {
    if (this.stagedDeletes.has(key)) return undefined;
    if (this.stagedWrites.has(key)) return this.stagedWrites.get(key);
    return this.state.records.get(key);
  }

  stageAdd(key: string, value: unknown): void {
    if (this.read(key) !== undefined) throw domError("ConstraintError");
    this.stagedWrites.set(key, value);
    this.stagedDeletes.delete(key);
  }

  stagePut(key: string, value: unknown): void {
    this.stagedWrites.set(key, value);
    this.stagedDeletes.delete(key);
  }

  stageDelete(key: string): void {
    this.stagedWrites.delete(key);
    this.stagedDeletes.add(key);
  }

  recordOperation(operation: string): void {
    this.operations.push(operation);
  }

  abort(): void {
    if (this.ended) return;
    this.ended = true;
    this.queuedOperations.length = 0;
    this.stagedWrites.clear();
    this.stagedDeletes.clear();
    this.onabort?.(new Event("abort"));
    this.release();
  }

  private startNextTransaction(): void {
    if (this.state.activeTransaction !== undefined) return;
    const next = this.state.transactionQueue.shift();
    if (next === undefined) return;
    this.state.activeTransaction = next;
    queueMicrotask(() => { next.begin(); });
  }

  private begin(): void {
    if (this.ended) return;
    this.started = true;
    this.schedulePump();
  }

  private schedulePump(): void {
    if (!this.started || this.ended || this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      if (this.ended) return;
      const operation = this.queuedOperations.shift();
      if (operation === undefined) {
        this.finishWhenIdle();
        return;
      }
      if (operation.kind === "get") {
        const gate = this.state.getGates.shift();
        if (gate !== undefined) {
          gate.arrive();
          void gate.waitForRelease().then(() => {
            this.execute(operation);
            this.schedulePump();
          });
          return;
        }
      }
      this.execute(operation);
      this.schedulePump();
    });
  }

  private execute(operation: FakeOperation): void {
    if (this.ended) return;
    switch (operation.kind) {
      case "get": {
        this.recordOperation(`get:${operation.key}`);
        operation.request.succeed(this.read(operation.key));
        if (this.state.abortAfterGet) {
          this.state.abortAfterGet = false;
          this.abort();
        }
        return;
      }
      case "add": {
        this.recordOperation(`add:${operation.key}`);
        const error = this.state.nextAddError;
        this.state.nextAddError = undefined;
        if (error !== undefined) {
          this.failOperation(operation.request, error);
          return;
        }
        try {
          this.stageAdd(operation.key, operation.value);
          this.successfulAddRequests += 1;
          operation.request.succeed(operation.key);
          if (this.state.abortAfterAdd) {
            this.state.abortAfterAdd = false;
            this.abort();
          }
        } catch (errorValue: unknown) {
          this.failOperation(operation.request, errorValue instanceof DOMException
            ? errorValue
            : domError("UnknownError"));
        }
        return;
      }
      case "put": {
        this.recordOperation(`put:${operation.key}`);
        this.stagePut(operation.key, operation.value);
        operation.request.succeed(operation.key);
        return;
      }
      case "cursor-open": {
        this.execute({
          kind: "cursor",
          keys: [...this.state.records.keys()],
          index: 0,
          request: operation.request,
        });
        return;
      }
      case "cursor": {
        const key = operation.keys[operation.index];
        if (key === undefined) {
          operation.request.succeed(null);
          return;
        }
        const value = this.read(key);
        if (value === undefined) {
          this.queue({ ...operation, index: operation.index + 1 });
          return;
        }
        operation.request.succeed(new FakeCursor(this, operation.request, operation.keys, operation.index, key, value));
        return;
      }
      case "cursor-delete": {
        this.recordOperation(`delete:${operation.key}`);
        this.stageDelete(operation.key);
        operation.request.succeed(undefined);
      }
    }
  }

  private failOperation(request: FakeFailableRequest, error: DOMException): void {
    this.error = error;
    request.fail(error);
    this.onerror?.(new Event("error"));
    this.abort();
  }

  private finishWhenIdle(): void {
    if (this.queuedOperations.length > 0) {
      this.schedulePump();
      return;
    }
    const gate = this.state.completionGates.shift();
    if (gate !== undefined) {
      gate.arrive();
      void gate.waitForRelease().then(() => { this.commitAndComplete(); });
      return;
    }
    this.commitAndComplete();
  }

  private commitAndComplete(): void {
    if (this.ended) return;
    for (const key of this.stagedDeletes) this.state.records.delete(key);
    for (const [key, value] of this.stagedWrites) this.state.records.set(key, cloneValue(value));
    this.ended = true;
    this.oncomplete?.(new Event("complete"));
    this.release();
  }

  private release(): void {
    if (this.state.activeTransaction === this) this.state.activeTransaction = undefined;
    this.startNextTransaction();
  }
}

class FakeObjectStore {
  constructor(private readonly transaction: FakeTransaction) {}

  get(key: IDBValidKey): FakeRequest<unknown> {
    const stringKey = requireStringKey(key);
    const request = new FakeRequest<unknown>();
    this.transaction.queue({ kind: "get", key: stringKey, request });
    return request;
  }

  add(value: unknown, key?: IDBValidKey): FakeRequest<IDBValidKey> {
    const stringKey = requireStringKey(key);
    const request = new FakeRequest<IDBValidKey>();
    this.transaction.queue({ kind: "add", key: stringKey, value, request });
    return request;
  }

  put(value: unknown, key?: IDBValidKey): FakeRequest<IDBValidKey> {
    const stringKey = requireStringKey(key);
    const request = new FakeRequest<IDBValidKey>();
    this.transaction.queue({ kind: "put", key: stringKey, value, request });
    return request;
  }

  openCursor(): FakeRequest<FakeCursor | null> {
    const request = new FakeRequest<FakeCursor | null>();
    this.transaction.queue({ kind: "cursor-open", request });
    return request;
  }

  cursorDelete(key: string): FakeRequest<undefined> {
    const request = new FakeRequest<undefined>();
    this.transaction.queue({ kind: "cursor-delete", key, request });
    return request;
  }
}

class FakeCursor {
  readonly primaryKey: string;
  readonly value: unknown;
  private continued = false;

  constructor(
    private readonly transaction: FakeTransaction,
    private readonly request: FakeRequest<FakeCursor | null>,
    private readonly keys: readonly string[],
    private readonly index: number,
    key: string,
    value: unknown,
  ) {
    this.primaryKey = key;
    this.value = value;
  }

  delete(): FakeRequest<undefined> {
    return this.transaction.objectStore(BROWSER_NOTIFICATION_CLAIMS_STORE)
      .cursorDelete(this.primaryKey);
  }

  continue(): void {
    if (this.continued) throw domError("InvalidStateError");
    this.continued = true;
    this.transaction.queue({
      kind: "cursor",
      keys: this.keys,
      index: this.index + 1,
      request: this.request,
    });
  }
}

function requireStringKey(key: IDBValidKey | undefined): string {
  if (typeof key !== "string") throw domError("DataError");
  return key;
}

function cloneRecord(value: unknown): BrowserNotificationClaimRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected a claim record");
  if (!("disposition" in value) || !("claimedAt" in value) || !("machineId" in value) || !("completionOrder" in value)) {
    throw new Error("Claim record is missing a required field");
  }
  const { disposition, claimedAt, machineId, completionOrder } = value;
  if (disposition !== "displayed" && disposition !== "suppressed" && disposition !== "blocked") throw new Error("Invalid claim disposition");
  if (typeof claimedAt !== "number" || typeof machineId !== "string" || typeof completionOrder !== "number") {
    throw new Error("Claim record fields have invalid types");
  }
  return { disposition, claimedAt, machineId, completionOrder };
}

function cloneValue(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "disposition" in value) return cloneRecord(value);
  return value;
}

function domError(name: string): DOMException {
  return new DOMException(name, name);
}
