import {
  ALERT_DELIVERY_HORIZON_MS,
  MAX_CLOCK_SKEW_MS,
  browserCompletionIdentity,
  evaluateBrowserNotificationTime,
  type BrowserCompletionCandidate,
} from "./completionCandidates";

export const CLAIM_RETENTION_MS = ALERT_DELIVERY_HORIZON_MS + 2 * MAX_CLOCK_SKEW_MS;
export const BROWSER_NOTIFICATION_DB_NAME = "pi-webui-browser-notifications";
export const BROWSER_NOTIFICATION_DB_VERSION = 1;
export const BROWSER_NOTIFICATION_CLAIMS_STORE = "claims";

export type BrowserNotificationClaimDisposition = "displayed" | "suppressed" | "blocked";

export interface BrowserNotificationClaimRecord {
  readonly disposition: BrowserNotificationClaimDisposition;
  readonly claimedAt: number;
  readonly machineId: string;
  readonly completionOrder: number;
}

export type BrowserNotificationCoordinationFailure =
  | "indexeddb-unavailable"
  | "open-failed"
  | "upgrade-blocked"
  | "write-failed"
  | "quota-exceeded";

export type BrowserNotificationCoordinationState =
  | { readonly state: "checking" }
  | { readonly state: "available" }
  | { readonly state: "unavailable"; readonly reason: BrowserNotificationCoordinationFailure };

export type BrowserNotificationClaimRejection =
  | "disabled"
  | "older-than-horizon"
  | "future-clock-skew"
  | "epoch-mismatch"
  | "unsupported"
  | "machine-removed"
  | "cancelled"
  | "disposed";

export type BrowserNotificationClaimGateResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: BrowserNotificationClaimRejection };

export type BrowserNotificationClaimResult =
  | { readonly kind: "claimed"; readonly record: BrowserNotificationClaimRecord }
  | { readonly kind: "existing"; readonly record: BrowserNotificationClaimRecord }
  | { readonly kind: "rejected"; readonly reason: BrowserNotificationClaimRejection }
  | { readonly kind: "unavailable"; readonly reason: BrowserNotificationCoordinationFailure };

export type BrowserNotificationBlockedResult =
  | { readonly kind: "blocked" }
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable"; readonly reason: BrowserNotificationCoordinationFailure };

export type BrowserNotificationPruneResult =
  | { readonly ok: true; readonly removed: number }
  | { readonly ok: false; readonly reason: BrowserNotificationCoordinationFailure };

export interface BrowserNotificationClaimStore {
  readonly coordination: BrowserNotificationCoordinationState;
  open(): Promise<BrowserNotificationCoordinationState>;
  tryClaim(
    candidate: BrowserCompletionCandidate,
    disposition: "displayed" | "suppressed",
    gate: () => BrowserNotificationClaimGateResult,
  ): Promise<BrowserNotificationClaimResult>;
  markBlocked(identity: string, claimedAt: number): Promise<BrowserNotificationBlockedResult>;
  prune(): Promise<BrowserNotificationPruneResult>;
  close(): void;
}

export interface BrowserNotificationClaimStoreOptions {
  readonly indexedDB: Pick<IDBFactory, "open"> | undefined;
  readonly now: () => number;
}

export function createBrowserNotificationClaimStore(
  options: BrowserNotificationClaimStoreOptions,
): BrowserNotificationClaimStore {
  let coordination: BrowserNotificationCoordinationState = { state: "checking" };
  let database: IDBDatabase | undefined;
  let opening: Promise<BrowserNotificationCoordinationState> | undefined;
  let disposed = false;
  let generation = 0;
  let cancelOpen: (() => void) | undefined;

  function unavailable(reason: BrowserNotificationCoordinationFailure): BrowserNotificationCoordinationState {
    coordination = { state: "unavailable", reason };
    return coordination;
  }

  function failConnection(reason: BrowserNotificationCoordinationFailure): void {
    generation += 1;
    database?.close();
    database = undefined;
    opening = undefined;
    cancelOpen?.();
    unavailable(reason);
  }

  function open(): Promise<BrowserNotificationCoordinationState> {
    if (disposed) return Promise.resolve(unavailable("open-failed"));
    if (options.indexedDB === undefined) return Promise.resolve(unavailable("indexeddb-unavailable"));
    if (database !== undefined && coordination.state === "available") {
      return Promise.resolve(coordination);
    }
    if (opening !== undefined) return opening;

    const openGeneration = generation;
    let request: IDBOpenDBRequest;
    try {
      request = options.indexedDB.open(BROWSER_NOTIFICATION_DB_NAME, BROWSER_NOTIFICATION_DB_VERSION);
    } catch (error: unknown) {
      const reason = typeof error === "object" && error !== null && "name" in error && error.name === "QuotaExceededError"
        ? "quota-exceeded"
        : "open-failed";
      return Promise.resolve(unavailable(reason));
    }

    let resolveOpen: ((state: BrowserNotificationCoordinationState) => void) | undefined;
    const openPromise = new Promise<BrowserNotificationCoordinationState>((resolve) => {
      resolveOpen = resolve;
    });
    opening = openPromise;
    let settled = false;
    let cancelThisOpen: () => void = () => undefined;
    const settle = (state: BrowserNotificationCoordinationState): void => {
      if (settled) return;
      settled = true;
      if (opening === openPromise) opening = undefined;
      if (cancelOpen === cancelThisOpen) cancelOpen = undefined;
      resolveOpen?.(state);
    };
    cancelThisOpen = () => { settle(unavailable("open-failed")); };
    cancelOpen = cancelThisOpen;

    request.onupgradeneeded = () => {
      if (disposed || generation !== openGeneration || settled) {
        try { request.result.close(); } catch { /* A failed open has no usable connection. */ }
        return;
      }
      try {
        const upgradeDatabase = request.result;
        if (!upgradeDatabase.objectStoreNames.contains(BROWSER_NOTIFICATION_CLAIMS_STORE)) {
          upgradeDatabase.createObjectStore(BROWSER_NOTIFICATION_CLAIMS_STORE, {
            autoIncrement: false,
          });
        }
      } catch {
        try { request.transaction?.abort(); } catch { /* Open error reports the failed upgrade. */ }
      }
    };

    request.onblocked = () => {
      if (settled) return;
      settle(unavailable("upgrade-blocked"));
    };

    request.onerror = () => {
      if (settled) return;
      const reason = request.error?.name === "QuotaExceededError" ? "quota-exceeded" : "open-failed";
      settle(unavailable(reason));
    };

    request.onsuccess = () => {
      const openedDatabase = request.result;
      if (disposed || generation !== openGeneration || settled) {
        openedDatabase.close();
        if (!settled) settle(unavailable("open-failed"));
        return;
      }
      database = openedDatabase;
      openedDatabase.onversionchange = () => {
        if (database !== openedDatabase) return;
        failConnection("open-failed");
      };
      coordination = { state: "available" };
      settle(coordination);
    };
    return openPromise;
  }

  function activeDatabase(): IDBDatabase | undefined {
    if (disposed || coordination.state !== "available") return undefined;
    return database;
  }

  function unavailableReason(state: BrowserNotificationCoordinationState): BrowserNotificationCoordinationFailure {
    return state.state === "unavailable" ? state.reason : "open-failed";
  }

  function transactionFailureReason(transaction: IDBTransaction, requestError?: DOMException | null): BrowserNotificationCoordinationFailure {
    const name = requestError?.name ?? transaction.error?.name;
    return name === "QuotaExceededError" ? "quota-exceeded" : "write-failed";
  }

  async function tryClaim(
    candidate: BrowserCompletionCandidate,
    disposition: "displayed" | "suppressed",
    gate: () => BrowserNotificationClaimGateResult,
  ): Promise<BrowserNotificationClaimResult> {
    const opened = await open();
    if (opened.state !== "available") return { kind: "unavailable", reason: unavailableReason(opened) };
    if (disposed) return { kind: "rejected", reason: "disposed" };
    const db = activeDatabase();
    if (db === undefined) return unavailableClaimResult();
    const transactionGeneration = generation;
    const identity = browserCompletionIdentity(candidate);
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(BROWSER_NOTIFICATION_CLAIMS_STORE, "readwrite");
    } catch {
      failConnection("write-failed");
      return unavailableClaimResult();
    }

    return new Promise<BrowserNotificationClaimResult>((resolve) => {
      const objectStore = transaction.objectStore(BROWSER_NOTIFICATION_CLAIMS_STORE);
      let decision: BrowserNotificationClaimResult | undefined;
      let requestError: DOMException | null = null;
      const readRequest = objectStore.get(identity);

      readRequest.onerror = () => {
        requestError = readRequest.error;
        try { transaction.abort(); } catch { /* onabort settles the operation. */ }
      };
      readRequest.onsuccess = () => {
        if (generation !== transactionGeneration || disposed) {
          decision = { kind: "rejected", reason: disposed ? "disposed" : "cancelled" };
          return;
        }
        const rawExisting: unknown = readRequest.result;
        if (rawExisting !== undefined) {
          const existing = readClaimRecord(rawExisting);
          decision = existing === undefined
            ? { kind: "unavailable", reason: "write-failed" }
            : { kind: "existing", record: existing };
          return;
        }

        let gateResult: BrowserNotificationClaimGateResult;
        try {
          gateResult = gate();
        } catch {
          gateResult = { ok: false, reason: "cancelled" };
        }
        if (!gateResult.ok) {
          decision = { kind: "rejected", reason: gateResult.reason };
          return;
        }

        const claimedAt = options.now();
        const timeResult = evaluateBrowserNotificationTime(candidate, claimedAt);
        if (!timeResult.ok) {
          decision = { kind: "rejected", reason: timeResult.reason };
          return;
        }

        const record: BrowserNotificationClaimRecord = {
          disposition,
          claimedAt,
          machineId: candidate.machineId,
          completionOrder: candidate.completionOrder,
        };
        try {
          const addRequest = objectStore.add(record, identity);
          addRequest.onerror = () => {
            requestError = addRequest.error;
          };
          decision = { kind: "claimed", record };
        } catch {
          requestError = transaction.error;
          try { transaction.abort(); } catch { /* onabort settles the operation. */ }
        }
      };

      transaction.onerror = () => {
        requestError ??= transaction.error;
      };
      transaction.onabort = () => {
        const reason = transactionFailureReason(transaction, requestError);
        failConnection(reason);
        resolve({ kind: "unavailable", reason });
      };
      transaction.oncomplete = () => {
        if (disposed) {
          resolve({ kind: "rejected", reason: "disposed" });
          return;
        }
        if (generation !== transactionGeneration) {
          const reason = coordination.state === "unavailable" ? coordination.reason : "write-failed";
          resolve({ kind: "unavailable", reason });
          return;
        }
        resolve(decision ?? { kind: "unavailable", reason: "write-failed" });
      };
    });
  }

  async function markBlocked(identity: string, claimedAt: number): Promise<BrowserNotificationBlockedResult> {
    const opened = await open();
    if (opened.state !== "available") return { kind: "unavailable", reason: unavailableReason(opened) };
    if (disposed) return { kind: "unavailable", reason: "write-failed" };
    const db = activeDatabase();
    if (db === undefined) return { kind: "unavailable", reason: coordinationFailure() };
    const transactionGeneration = generation;
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(BROWSER_NOTIFICATION_CLAIMS_STORE, "readwrite");
    } catch {
      failConnection("write-failed");
      return { kind: "unavailable", reason: "write-failed" };
    }

    return new Promise<BrowserNotificationBlockedResult>((resolve) => {
      const objectStore = transaction.objectStore(BROWSER_NOTIFICATION_CLAIMS_STORE);
      let result: BrowserNotificationBlockedResult | undefined;
      let requestError: DOMException | null = null;
      const getRequest = objectStore.get(identity);
      getRequest.onerror = () => {
        requestError = getRequest.error;
        try { transaction.abort(); } catch { /* onabort settles the operation. */ }
      };
      getRequest.onsuccess = () => {
        if (disposed || generation !== transactionGeneration) {
          result = { kind: "unavailable", reason: "write-failed" };
          return;
        }
        const rawRecord: unknown = getRequest.result;
        const record = readClaimRecord(rawRecord);
        if (record === undefined) {
          result = rawRecord === undefined ? { kind: "absent" } : { kind: "unavailable", reason: "write-failed" };
          return;
        }
        if (record.claimedAt !== claimedAt) {
          result = { kind: "absent" };
          return;
        }
        const replacement: BrowserNotificationClaimRecord = { ...record, disposition: "blocked" };
        try {
          const putRequest = objectStore.put(replacement, identity);
          putRequest.onerror = () => { requestError = putRequest.error; };
          result = { kind: "blocked" };
        } catch {
          requestError = transaction.error;
          try { transaction.abort(); } catch { /* onabort settles the operation. */ }
        }
      };
      transaction.onerror = () => { requestError ??= transaction.error; };
      transaction.onabort = () => {
        const reason = transactionFailureReason(transaction, requestError);
        failConnection(reason);
        resolve({ kind: "unavailable", reason });
      };
      transaction.oncomplete = () => {
        if (disposed || generation !== transactionGeneration) {
          resolve({ kind: "unavailable", reason: coordinationFailure() });
          return;
        }
        resolve(result ?? { kind: "unavailable", reason: "write-failed" });
      };
    });
  }

  async function prune(): Promise<BrowserNotificationPruneResult> {
    const opened = await open();
    if (opened.state !== "available") return { ok: false, reason: unavailableReason(opened) };
    if (disposed) return { ok: false, reason: "write-failed" };
    const db = activeDatabase();
    if (db === undefined) return { ok: false, reason: coordinationFailure() };
    const transactionGeneration = generation;
    const cutoff = options.now() - CLAIM_RETENTION_MS;
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(BROWSER_NOTIFICATION_CLAIMS_STORE, "readwrite");
    } catch {
      failConnection("write-failed");
      return { ok: false, reason: "write-failed" };
    }

    return new Promise<BrowserNotificationPruneResult>((resolve) => {
      const cursorRequest = transaction.objectStore(BROWSER_NOTIFICATION_CLAIMS_STORE).openCursor();
      let removed = 0;
      let requestError: DOMException | null = null;
      cursorRequest.onerror = () => {
        requestError = cursorRequest.error;
        try { transaction.abort(); } catch { /* onabort settles the operation. */ }
      };
      cursorRequest.onsuccess = () => {
        if (disposed || generation !== transactionGeneration) {
          try { transaction.abort(); } catch { /* onabort settles the operation. */ }
          return;
        }
        const cursor = cursorRequest.result;
        if (cursor === null) return;
        const rawRecord: unknown = cursor.value;
        const record = readClaimRecord(rawRecord);
        if (record === undefined) {
          try { transaction.abort(); } catch { /* onabort settles the operation. */ }
          return;
        }
        if (record.claimedAt < cutoff) {
          const deleteRequest = cursor.delete();
          deleteRequest.onerror = () => { requestError = deleteRequest.error; };
          deleteRequest.onsuccess = () => { removed += 1; };
        }
        cursor.continue();
      };
      transaction.onerror = () => { requestError ??= transaction.error; };
      transaction.onabort = () => {
        const reason = transactionFailureReason(transaction, requestError);
        failConnection(reason);
        resolve({ ok: false, reason });
      };
      transaction.oncomplete = () => {
        if (disposed || generation !== transactionGeneration) {
          resolve({ ok: false, reason: coordinationFailure() });
          return;
        }
        resolve({ ok: true, removed });
      };
    });
  }

  function coordinationFailure(): BrowserNotificationCoordinationFailure {
    return coordination.state === "unavailable" ? coordination.reason : "write-failed";
  }

  function unavailableClaimResult(): BrowserNotificationClaimResult {
    return { kind: "unavailable", reason: coordinationFailure() };
  }

  function close(): void {
    if (disposed) return;
    disposed = true;
    generation += 1;
    cancelOpen?.();
    database?.close();
    database = undefined;
    opening = undefined;
    unavailable("open-failed");
  }

  return {
    get coordination() {
      return coordination;
    },
    open,
    tryClaim,
    markBlocked,
    prune,
    close,
  };
}

function readClaimRecord(value: unknown): BrowserNotificationClaimRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  if (!("disposition" in value) || !("claimedAt" in value) || !("machineId" in value) || !("completionOrder" in value)) {
    return undefined;
  }
  const { disposition, claimedAt, machineId, completionOrder } = value;
  if (disposition !== "displayed" && disposition !== "suppressed" && disposition !== "blocked") return undefined;
  if (typeof claimedAt !== "number" || typeof machineId !== "string" || typeof completionOrder !== "number") return undefined;
  return { disposition, claimedAt, machineId, completionOrder };
}
