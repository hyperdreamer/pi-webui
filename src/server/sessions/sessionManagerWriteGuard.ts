import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { PiAgentSession, PiSessionLogger, PiSessionManager } from "./piSessionService.js";

export type MetadataWriteSuppressionReason = "retired" | "archiving";

export type MetadataWriteResult =
  | { status: "written" }
  | { status: "suppressed"; reason: MetadataWriteSuppressionReason };

export interface SessionManagerWriteLifecycle {
  decorate(manager: PiSessionManager): void;
  register(session: PiAgentSession): void;
}

interface AppendEntrySurface {
  _appendEntry(entry: SessionEntry): void;
}

interface InstalledSessionManagerGuard {
  suppressionReason: () => MetadataWriteSuppressionReason | undefined;
  logger: Pick<PiSessionLogger, "info">;
}

const installedGuards = new WeakMap<PiSessionManager, InstalledSessionManagerGuard>();

export function guardSessionManagerWrites(
  manager: PiSessionManager,
  suppressionReason: () => MetadataWriteSuppressionReason | undefined,
  logger: Pick<PiSessionLogger, "info">
): void {
  if (!(manager instanceof SessionManager)) return;

  const installed = installedGuards.get(manager);
  if (installed) {
    installed.suppressionReason = suppressionReason;
    installed.logger = logger;
    return;
  }

  // The SDK declares this method private, so this boundary requires a narrow runtime view.
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const surface = manager as unknown as AppendEntrySurface;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = surface._appendEntry;
  if (typeof original !== "function") {
    throw new Error("Cannot guard SDK session writes because SessionManager._appendEntry is unavailable");
  }

  const guard: InstalledSessionManagerGuard = { suppressionReason, logger };
  surface._appendEntry = function (entry: SessionEntry): void {
    const reason = guard.suppressionReason();
    if (reason !== undefined) {
      guard.logger.info(
        { sessionId: manager.getSessionId(), reason, description: `SDK append ${entry.type}` },
        "suppressed session metadata write"
      );
      return;
    }
    original.call(manager, entry);
  };
  installedGuards.set(manager, guard);
}
