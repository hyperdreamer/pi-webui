import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";

interface DrainedSettingsError {
  scope: string;
  error: Error;
}

export interface CheckedSettingsManager {
  getGlobalSettings(): unknown;
  getProjectSettings(): unknown;
  reload(): Promise<void>;
  flush(): Promise<void>;
  drainErrors(): readonly DrainedSettingsError[];
}

export type CheckedSettingsManagerFactory = (cwd: string, agentDir: string) => CheckedSettingsManager;

export interface CheckedSettingsObservation {
  configurationScope: "global" | "project";
  cwd: string;
  configurationDigest: string;
  observedAt: string;
}

export interface CheckedSettingsAdapterContract {
  flushChecked(): Promise<void>;
  observeChecked(scope: "global" | "project", cwd: string, agentDir: string): Promise<CheckedSettingsObservation>;
}

export interface CheckedSettingsAdapterOptions {
  /** Manager whose pending writes are settled by flushChecked(). */
  settingsManager?: CheckedSettingsManager;
  /** Factory used for fresh disk observations. */
  createSettingsManager?: CheckedSettingsManagerFactory;
  now?: () => Date;
  readSettingsFile?: (path: string) => Promise<string>;
}

export class CheckedSettingsError extends Error {
  readonly code = "SKILLS_CATALOG_SETTINGS_UNAVAILABLE";
  readonly retryable = true;
  readonly statusCode = 503;

  constructor(message: string, readonly failures: readonly Error[] = []) {
    super(message, failures.length === 1 ? { cause: failures[0] } : undefined);
    this.name = "CheckedSettingsError";
  }
}

/**
 * Checks Pi's buffered settings error channel at every persistence and read
 * boundary. SettingsManager deliberately returns default objects after a
 * failed file parse, so a returned settings value alone is not evidence.
 */
export class CheckedSettingsAdapter implements CheckedSettingsAdapterContract {
  private readonly createSettingsManager: CheckedSettingsManagerFactory;
  private readonly now: () => Date;
  private readonly readSettingsFile: (path: string) => Promise<string>;

  constructor(private readonly options: CheckedSettingsAdapterOptions = {}) {
    this.createSettingsManager = options.createSettingsManager
      ?? ((cwd, agentDir) => SettingsManager.create(cwd, agentDir));
    this.now = options.now ?? (() => new Date());
    this.readSettingsFile = options.readSettingsFile ?? (async (path) => await readFile(path, "utf8"));
  }

  async flushChecked(): Promise<void> {
    const settings = this.options.settingsManager;
    if (settings === undefined) throw new CheckedSettingsError("No SettingsManager was supplied for checked flush");

    const failures: Error[] = [];
    try {
      await settings.flush();
    } catch (error) {
      failures.push(asError(error));
    }
    failures.push(...drainSettingsErrors(settings));
    if (failures.length > 0) {
      throw new CheckedSettingsError(`Pi settings flush failed: ${describeFailures(failures)}`, failures);
    }
  }

  async observeChecked(scope: "global" | "project", cwd: string, agentDir: string): Promise<CheckedSettingsObservation> {
    try {
      await this.verifySettingsFiles(cwd, agentDir);
    } catch (error) {
      throw new CheckedSettingsError(`Could not read Pi settings files: ${errorMessage(error)}`, [asError(error)]);
    }
    let settings: CheckedSettingsManager;
    try {
      settings = this.createSettingsManager(cwd, agentDir);
    } catch (error) {
      throw new CheckedSettingsError(`Could not construct Pi settings manager: ${errorMessage(error)}`, [asError(error)]);
    }
    this.throwIfSettingsErrors(settings, "construction");

    const reloadFailures: Error[] = [];
    try {
      await settings.reload();
    } catch (error) {
      reloadFailures.push(asError(error));
    }
    reloadFailures.push(...drainSettingsErrors(settings));
    if (reloadFailures.length > 0) {
      throw new CheckedSettingsError(`Pi settings reload failed: ${describeFailures(reloadFailures)}`, reloadFailures);
    }

    // SettingsManager reads settings files separately from the preflight. Revalidate after its
    // reload so a concurrent truncation cannot be interpreted as a successful empty layer.
    try {
      await this.verifySettingsFiles(cwd, agentDir);
    } catch (error) {
      throw new CheckedSettingsError(`Could not verify Pi settings files after reload: ${errorMessage(error)}`, [asError(error)]);
    }

    let layer: unknown;
    try {
      layer = scope === "global" ? settings.getGlobalSettings() : settings.getProjectSettings();
    } catch (error) {
      throw new CheckedSettingsError(`Pi ${scope} settings read failed: ${errorMessage(error)}`, [asError(error)]);
    }
    this.throwIfSettingsErrors(settings, `${scope} layer read`);

    let serialized: string;
    try {
      serialized = canonicalJson(layer);
    } catch (error) {
      throw new CheckedSettingsError(`Pi ${scope} settings could not be serialized: ${errorMessage(error)}`, [asError(error)]);
    }

    return {
      configurationScope: scope,
      cwd,
      configurationDigest: createHash("sha256").update(serialized, "utf8").digest("hex"),
      observedAt: this.now().toISOString(),
    };
  }

  private async verifySettingsFiles(cwd: string, agentDir: string): Promise<void> {
    const paths = [join(resolve(agentDir), "settings.json"), join(resolve(cwd), ".pi", "settings.json")];
    const results = await Promise.allSettled(paths.map(async (path) => {
      const content = await this.readSettingsFile(path);
      JSON.parse(content.startsWith("\uFEFF") ? content.slice(1) : content);
    }));
    const failures = results.flatMap((result) => {
      if (result.status === "fulfilled" || isMissingFile(result.reason)) return [];
      return [asError(result.reason)];
    });
    if (failures.length > 0) throw new AggregateError(failures, describeFailures(failures));
  }

  private throwIfSettingsErrors(settings: CheckedSettingsManager, phase: string): void {
    const failures = drainSettingsErrors(settings);
    if (failures.length > 0) {
      throw new CheckedSettingsError(`Pi settings ${phase} failed: ${describeFailures(failures)}`, failures);
    }
  }
}

/** Return the settings layer changed by a package-scope mutation. */
export function configurationScopeForPackageScope(scope: "global" | "project" | "user" | undefined): "global" | "project" | undefined {
  if (scope === "user" || scope === "global") return "global";
  if (scope === "project") return "project";
  return undefined;
}

/** Canonical compact JSON used by both gateway and sessiond evidence. */
export function canonicalJson(value: unknown): string {
  // Apply JSON's omission and scalar rules before emitting object keys in order.
  const normalized: unknown = JSON.parse(JSON.stringify(value));
  return serializeSortedJson(normalized);
}

function serializeSortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(serializeSortedJson).join(",")}]`;
  if (!isRecord(value)) return JSON.stringify(value);

  const members = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${serializeSortedJson(value[key])}`);
  return `{${members.join(",")}}`;
}

function drainSettingsErrors(settings: CheckedSettingsManager): Error[] {
  try {
    return settings.drainErrors().map(({ scope, error }) => new Error(`${scope} settings: ${error.message}`, { cause: error }));
  } catch (error) {
    return [new Error(`could not drain Pi settings errors: ${errorMessage(error)}`, { cause: error })];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

function describeFailures(failures: readonly Error[]): string {
  return failures.map((failure) => failure.message).join("; ");
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(errorMessage(error));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
