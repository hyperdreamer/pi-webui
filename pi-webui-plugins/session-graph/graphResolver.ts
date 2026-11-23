import type {
  PluginSessionArtifactErrorCode,
  PluginSessionArtifactResult,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
  PluginSessionProbeResult,
} from "@hyperdreamer/pi-webui/plugin-api";

const PROBE_BUDGET = 24;
const READ_BUDGET = 8;
const PROBE_BYTES = 8192;

const GRAPH_HEADER = /\bgraph\s*#\d+\b|\bprogress\b/iu;
const GRAPH_BRANCH = /│|├─|└─|\+-|\|/u;
const GRAPH_METER = /\[[^\]\r\n]*[░#][^\]\r\n]*\]|\b(?:100|[1-9]?\d)%\b/u;
const GRAPH_SUMMARY = /\bPROGRESS\b|\b(?:done|pending|running|blocked)\s*[:=]?\s*\d+(?:\s*\/\s*\d+)?\b/iu;

interface Failure {
  readonly target: string;
  readonly code: PluginSessionArtifactErrorCode;
  readonly message: string;
  readonly status?: number;
}

export interface GraphResolution {
  status: "empty" | "ready" | "error" | "incomplete";
  link?: PluginSessionLink;
  text?: string;
  artifact?: PluginSessionArtifactResult & { ok: true };
  verified?: boolean;
  title?: "latest graph" | "latest readable graph";
  newerUnreadable?: { target: string; code: PluginSessionArtifactErrorCode };
  error?: { code: PluginSessionArtifactErrorCode; message: string; status?: number };
  incompleteReason?: "probe-budget" | "read-budget";
}

export async function resolveLatestGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
): Promise<GraphResolution> {
  const candidates = [...snapshot.links].sort((left, right) => compareOrdinal(right.lastOrdinal, left.lastOrdinal));
  const failures: Failure[] = [];
  let probeCount = 0;
  let readCount = 0;
  let newerUnreadable: Failure | undefined;

  for (const link of candidates) {
    if (probeCount >= PROBE_BUDGET) return incomplete("probe-budget");
    probeCount += 1;
    const probeResult = await probe(link, { maxBytes: PROBE_BYTES });
    if (!probeResult.ok) {
      const failure = failureFromProbe(probeResult);
      failures.push(failure);
      newerUnreadable ??= failure;
      if (probeCount >= PROBE_BUDGET) return incomplete("probe-budget");
      continue;
    }

    if (!probeResult.truncated) {
      if (graphSignals(probeResult.text) < 2) {
        if (probeCount >= PROBE_BUDGET) return incomplete("probe-budget");
        continue;
      }
      return readyFromProbe(link, probeResult.text, newerUnreadable);
    }

    if (readCount >= READ_BUDGET) return incomplete("read-budget");
    readCount += 1;
    const artifact = await read(link);
    if (!artifact.ok) return errorResult(artifact.error);

    const signals = graphSignals(artifact.text);
    if (signals >= 2) {
      const verified = verificationResult(link, artifact);
      return {
        status: "ready",
        link,
        text: artifact.text,
        artifact,
        ...(verified === undefined ? {} : { verified }),
        title: newerUnreadable === undefined ? "latest graph" : "latest readable graph",
        ...(newerUnreadable === undefined ? {} : { newerUnreadable: { target: newerUnreadable.target, code: newerUnreadable.code } }),
      };
    }
    if (readCount >= READ_BUDGET) return incomplete("read-budget");
    if (probeCount >= PROBE_BUDGET) return incomplete("probe-budget");
    continue;
  }

  if (failures.length > 0) {
    const newest = failures[0];
    if (newest === undefined) return { status: "empty" };
    return errorResult(newest);
  }
  return { status: "empty" };

  function incomplete(reason: "probe-budget" | "read-budget"): GraphResolution {
    return { status: "incomplete", incompleteReason: reason };
  }
}

function readyFromProbe(link: PluginSessionLink, text: string, newerUnreadable: Failure | undefined): GraphResolution {
  return {
    status: "ready",
    link,
    text,
    title: newerUnreadable === undefined ? "latest graph" : "latest readable graph",
    ...(newerUnreadable === undefined ? {} : { newerUnreadable: { target: newerUnreadable.target, code: newerUnreadable.code } }),
  };
}

function graphSignals(text: string): number {
  const signalText = text.replace(/(?:https?:\/\/|file:\/\/|(?:[a-z]:[\\/])|\/)[^\s]+|(?<!\w)[\w.-]+\.[a-z\d]{1,16}(?!\w)/giu, " ");
  let count = 0;
  if (GRAPH_HEADER.test(signalText)) count += 1;
  if (GRAPH_BRANCH.test(signalText)) count += 1;
  if (GRAPH_METER.test(signalText)) count += 1;
  if (GRAPH_SUMMARY.test(signalText)) count += 1;
  return count;
}

function compareOrdinal(left: PluginSessionLink["lastOrdinal"], right: PluginSessionLink["lastOrdinal"]): number {
  return left.message - right.message || left.part - right.part || left.match - right.match;
}

function failureFromProbe(result: PluginSessionProbeResult): Failure {
  const error = result.error;
  return {
    target: result.link.target,
    code: error?.code ?? "unavailable",
    message: error?.message ?? "The linked artifact could not be probed.",
    ...(error?.status === undefined ? {} : { status: error.status }),
  };
}

function errorResult(error: Failure | { code: PluginSessionArtifactErrorCode; message: string; status?: number }): GraphResolution {
  return {
    status: "error",
    error: {
      code: error.code,
      message: error.message,
      ...(error.status === undefined ? {} : { status: error.status }),
    },
  };
}

function verificationResult(link: PluginSessionLink, artifact: PluginSessionArtifactResult & { ok: true }): boolean | undefined {
  const verification = link.verification;
  if (verification === undefined) return undefined;
  if (artifact.sha256.toLowerCase() !== verification.digest.toLowerCase()) return false;

  if (verification.fingerprint === undefined) return true;
  const tokens = filenameHashes(link.target);
  const filenameFingerprint = tokens[0];
  const filenameDigest = tokens.at(-1);
  return filenameDigest?.toLowerCase() === verification.digest.toLowerCase()
    && filenameFingerprint?.toLowerCase() === verification.fingerprint.toLowerCase()
    && hasAdjacentFilenameEvidence(link.target, verification.fingerprint, verification.digest);
}

function filenameHashes(target: string): string[] {
  const path = target.replace(/[?#].*$/u, "");
  const basename = path.split(/[\\/]/u).at(-1) ?? path;
  return basename.match(/[0-9a-f]{64}/giu)?.map((value) => value.toLowerCase()) ?? [];
}

function hasAdjacentFilenameEvidence(target: string, fingerprint: string, digest: string): boolean {
  const path = target.replace(/[?#].*$/u, "");
  const basename = path.split(/[\\/]/u).at(-1) ?? path;
  return basename.toLowerCase().includes(`${fingerprint.toLowerCase()}-${digest.toLowerCase()}`);
}
