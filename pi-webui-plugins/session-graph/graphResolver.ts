import type {
  PluginSessionArtifactErrorCode,
  PluginSessionArtifactResult,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
  PluginSessionProbeOptions,
  PluginSessionProbeResult,
  PluginSessionGraphResolution,
} from "@hyperdreamer/pi-webui/plugin-api";

const PROBE_BUDGET = 24;
const READ_BUDGET = 8;
const PROBE_BYTES = 8192;

const TREE_FIELD_NAMES = "done|complete|total|pending|running|waiting|blocked|failed|unknown";
const TREE_FIELD_SOURCE = String.raw`(?:[0-9]+/[0-9]+|(?:${TREE_FIELD_NAMES})(?:[ ]*(?::|=)[ ]*|[ ]+)[0-9]+(?:/(?:[0-9]+|total))?)`;
const TREE_SEPARATOR_SOURCE = String.raw`(?:,[ ]*|[ ]{2,}| · | \| )`;
const TREE_SUMMARY = new RegExp(String.raw`^(?:PROGRESS )?${TREE_FIELD_SOURCE}(?:${TREE_SEPARATOR_SOURCE}${TREE_FIELD_SOURCE})*$`, "iu");
const TREE_METER = /^(?:Progress )?\[(?:[█▓░]{2,}|[#+-]{2,})\](?: (?:100|[0-9]{1,2})%)?$/u;
const TREE_HEADING = /^(?:#{1,6} )?(?:progress|progress graph|build progress|graph(?: #(?=[0-9]*[1-9])[0-9]+)?)$/iu;
const TREE_RULE = /^(?:─{3,}|-{3,})$/u;

type TreeFamily = "unicode" | "ascii";

interface TreeBranch {
  readonly family: TreeFamily;
  readonly label: string;
}

interface Failure {
  readonly link: PluginSessionLink;
  readonly target: string;
  readonly code: PluginSessionArtifactErrorCode;
  readonly message: string;
  readonly status?: number;
}

export type GraphResolution = PluginSessionGraphResolution;

interface ClassificationOptions {
  cache: Map<string, { text: string; signals: number }>;
  isCurrent: () => boolean;
  bypassCache?: boolean;
}

export async function resolveLatestGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
): Promise<GraphResolution> {
  return await resolveGraph(snapshot, probe, read);
}

export function createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph {
  return (snapshot, probe, read) => resolveGraph(snapshot, probe, read, options);
}

async function resolveGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
  options?: ClassificationOptions,
): Promise<GraphResolution> {
  const candidates = [...snapshot.links].sort((left, right) => compareOrdinal(right.lastOrdinal, left.lastOrdinal));
  const failures: Failure[] = [];
  let probeCount = 0;
  let readCount = 0;
  let newerUnreadable: Failure | undefined;

  for (const link of candidates) {
    if (probeCount >= PROBE_BUDGET) return incomplete("probe-budget");
    probeCount += 1;
    const probeOptions: PluginSessionProbeOptions = {
      maxBytes: PROBE_BYTES,
      ...(options?.bypassCache === true ? { bypassCache: true } : {}),
    };
    const probeResult = await probe(link, probeOptions);
    if (!probeResult.ok) {
      const failure = failureFromProbe(probeResult);
      failures.push(failure);
      newerUnreadable ??= failure;
      if (probeCount >= PROBE_BUDGET) return incomplete("probe-budget");
      continue;
    }

    if (readCount >= READ_BUDGET) return incomplete("read-budget");
    readCount += 1;
    const artifact = options?.bypassCache === true
      ? await read(link, { bypassCache: true })
      : await read(link);
    if (!artifact.ok) return errorResult(artifact.error, link);

    const key = JSON.stringify([link.target, artifact.sha256, artifact.size, artifact.modifiedAt ?? ""]);
    const cached = options?.bypassCache === true ? undefined : options?.cache.get(key);
    const signals = cached?.text === artifact.text ? cached.signals : graphSignals(artifact.text);
    if (cached?.text !== artifact.text && options !== undefined && options.bypassCache !== true && options.isCurrent()) {
      options.cache.set(key, { text: artifact.text, signals });
      if (options.cache.size > 400) {
        const oldest = options.cache.keys().next().value;
        if (oldest !== undefined) options.cache.delete(oldest);
      }
    }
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

function graphSignals(text: string): number {
  return classifyCompleteArtifact(text) ? 2 : 0;
}

function classifyCompleteArtifact(text: string): boolean {
  const lines = normalizeClassificationLines(text);
  if (lines === undefined) return false;
  const block = unwrapOuterFence(lines);
  return block !== undefined && parseGenericTree(block);
}

function inlineDependencySpacingIsValid(line: string): boolean {
  const membership = /^(?: {2}│ {4}[✓●◐○✗?·◈] | {4}\| {4}(?:\[(?:x|>|~| |!|\?|r)\]|\.) )(.+)$/u.exec(line);
  const body = membership?.[1];
  if (body === undefined) return true;
  const token = /( +)needs(?= |$)/u.exec(body);
  if (token === null) return true;
  if (token[1] !== "   ") return false;
  const afterNeeds = body.slice(token.index + token[0].length);
  return afterNeeds.startsWith(" ") && /[^ ]/u.test(afterNeeds);
}

function normalizeClassificationLines(text: string): string[] | undefined {
  const view = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const rawLines = view.split(/\r\n|\n/u);
  // Validate physical membership rows before trailing-space normalization can hide an empty clause.
  if (!rawLines.every(inlineDependencySpacingIsValid)) return undefined;
  const lines = rawLines.map((line) => line.replace(/ +$/u, ""));
  for (const line of lines) {
    for (const character of line) {
      const codePoint = character.codePointAt(0);
      if (codePoint === undefined || codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return undefined;
    }
  }
  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();
  return lines.length === 0 ? undefined : lines;
}

function unwrapOuterFence(lines: readonly string[]): readonly string[] | undefined {
  const first = lines[0];
  if (first === undefined) return undefined;
  if (!first.startsWith("```")) return lines.some((line) => line.startsWith("```")) ? undefined : lines;
  if (!/^```(?:text|plaintext)?$/u.test(first) || lines.at(-1) !== "```") return undefined;
  const body = lines.slice(1, -1);
  return body.length > 0 && body.every((line) => !line.startsWith("```")) ? body : undefined;
}

function printablePayload(value: string): boolean {
  if (value.length === 0 || !/[^ ]/u.test(value)) return false;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return false;
  }
  return true;
}

function parseTreeBranch(line: string): TreeBranch | undefined {
  const unicode = /^[ \u2502]*(?:├─+|└─+) (.+)$/su.exec(line);
  if (unicode !== null) {
    const label = unicode[1];
    return label !== undefined && printablePayload(label) ? { family: "unicode", label } : undefined;
  }
  const ascii = /^[ |]*\+-+ (.+)$/su.exec(line);
  if (ascii === null) return undefined;
  const label = ascii[1];
  return label !== undefined && printablePayload(label) ? { family: "ascii", label } : undefined;
}

function isTreeEvidenceLine(line: string): boolean {
  return TREE_SUMMARY.test(line) || TREE_METER.test(line);
}

function treeRuleMatchesFamily(line: string, family: TreeFamily): boolean {
  return family === "unicode" ? /^─{3,}$/u.test(line) : /^-{3,}$/u.test(line);
}

function parseGenericTree(lines: readonly string[]): boolean {
  let index = 0;
  const hasHeading = TREE_HEADING.test(lines[0] ?? "");
  if (hasHeading) index += 1;
  const openingRule = TREE_RULE.test(lines[index] ?? "") ? lines[index] : undefined;
  if (openingRule !== undefined) index += 1;
  const first = parseTreeBranch(lines[index] ?? "");
  if (first === undefined) return false;

  const family = first.family;
  if (openingRule !== undefined && !treeRuleMatchesFamily(openingRule, family)) return false;
  let rowCount = 0;
  let evidenceSeen = false;
  let closingRuleSeen = false;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const branch = parseTreeBranch(line);
    if (branch !== undefined) {
      if (evidenceSeen || closingRuleSeen || branch.family !== family) return false;
      rowCount += 1;
      index += 1;
      continue;
    }
    const rail = family === "unicode" ? /^ *│ *$/u : /^ *\| *$/u;
    if (!evidenceSeen && rowCount > 0 && rail.test(line)) {
      let nextBranchIndex = index;
      while (rail.test(lines[nextBranchIndex] ?? "")) nextBranchIndex += 1;
      if (parseTreeBranch(lines[nextBranchIndex] ?? "")?.family !== family) return false;
      index = nextBranchIndex;
      continue;
    }
    if (!evidenceSeen && rowCount >= 2 && !closingRuleSeen && TREE_RULE.test(line)) {
      if (!treeRuleMatchesFamily(line, family)) return false;
      closingRuleSeen = true;
      index += 1;
      continue;
    }
    if (rowCount >= 2 && isTreeEvidenceLine(line)) {
      evidenceSeen = true;
      index += 1;
      continue;
    }
    return false;
  }
  return rowCount >= 2 && (hasHeading || evidenceSeen);
}

function compareOrdinal(left: PluginSessionLink["lastOrdinal"], right: PluginSessionLink["lastOrdinal"]): number {
  return left.message - right.message || left.part - right.part || left.match - right.match;
}

function failureFromProbe(result: PluginSessionProbeResult): Failure {
  const error = result.error;
  return {
    link: result.link,
    target: result.link.target,
    code: error?.code ?? "unavailable",
    message: error?.message ?? "The linked artifact could not be probed.",
    ...(error?.status === undefined ? {} : { status: error.status }),
  };
}

function errorResult(error: Failure | { code: PluginSessionArtifactErrorCode; message: string; status?: number }, link?: PluginSessionLink): GraphResolution {
  const errorLink = link ?? ("link" in error ? error.link : undefined);
  return {
    status: "error",
    ...(errorLink === undefined ? {} : { link: errorLink }),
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
  const filenameFingerprint = tokens[1];
  const filenameDigest = tokens.at(-1);
  return filenameDigest?.toLowerCase() === verification.digest.toLowerCase()
    && filenameFingerprint?.toLowerCase() === verification.fingerprint.toLowerCase();
}

function filenameHashes(target: string): string[] {
  const path = target.replace(/(?<!\\)[?#].*$/u, "").replace(/\\([#?])/gu, "$1");
  const basename = path.split(/[\\/]/u).at(-1) ?? path;
  return basename.match(/[0-9a-f]{64}/giu)?.map((value) => value.toLowerCase()) ?? [];
}
