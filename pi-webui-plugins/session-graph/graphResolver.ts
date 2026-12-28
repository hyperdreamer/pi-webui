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

export async function resolveLatestGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
): Promise<GraphResolution> {
  return await resolveGraph(snapshot, probe, read);
}

interface ClassificationCacheEntry {
  readonly text: string;
  readonly ready: boolean;
}

interface ClassificationOptions {
  readonly cache: Map<string, ClassificationCacheEntry>;
  readonly isCurrent: () => boolean;
  readonly bypassCache?: boolean;
}

async function resolveGraph(
  snapshot: PluginSessionLinkSnapshot,
  probe: PluginSessionLinks["probe"],
  read: PluginSessionLinks["read"],
  options?: ClassificationOptions,
): Promise<GraphResolution> {
  const hasClassificationOptions = options !== undefined;
  const resolvedOptions: ClassificationOptions = options ?? {
    cache: new Map<string, ClassificationCacheEntry>(),
    isCurrent: () => true,
  };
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
      ...(resolvedOptions.bypassCache === true ? { bypassCache: true } : {}),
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
    const artifact = resolvedOptions.bypassCache === true
      ? await read(link, { bypassCache: true })
      : await read(link);
    if (!artifact.ok) return errorResult(artifact.error, link);

    const key = JSON.stringify([link.target, artifact.sha256, artifact.size, artifact.modifiedAt ?? ""]);
    const cached = !hasClassificationOptions || resolvedOptions.bypassCache === true
      ? undefined
      : resolvedOptions.cache.get(key);
    const ready = (cached?.text === artifact.text ? cached.ready : undefined) ?? classifyCompleteArtifact(artifact.text);
    if (
      hasClassificationOptions
      && cached?.text !== artifact.text
      && resolvedOptions.bypassCache !== true
      && resolvedOptions.isCurrent()
    ) {
      resolvedOptions.cache.set(key, { text: artifact.text, ready });
      while (resolvedOptions.cache.size > 400) {
        const oldest = resolvedOptions.cache.keys().next();
        if (oldest.done === true) break;
        resolvedOptions.cache.delete(oldest.value);
      }
    }
    if (ready) {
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

export function createCachedGraphResolver(options: ClassificationOptions): typeof resolveLatestGraph {
  return (snapshot, probe, read) => resolveGraph(snapshot, probe, read, options);
}

function classifyCompleteArtifact(text: string): boolean {
  const lines = normalizeClassificationLines(text);
  if (lines === undefined) return false;
  const block = unwrapOuterFence(lines);
  return block !== undefined && (parseGenericTree(block) || classifyPmBlock(block));
}

function inlineDependencySpacingIsValid(line: string): boolean {
  const membership = /^(?: {2}│ {4}[✓●◐○✗?·◈] | {4}\| {4}(?:\[(?:x|>|~| |!|\?|r)\]|\.) )(.+)$/su.exec(line);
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

type PmCharset = "unicode" | "ascii";
type PmMilestone = "Design" | "Spec" | "Plan + manifest" | "Lanes" | "Audit" | "Delivery";
type PmSummaryKind = "no-work" | "n-over-n" | "numeric";
const PM_MILESTONES: readonly PmMilestone[] = ["Design", "Spec", "Plan + manifest", "Lanes", "Audit", "Delivery"];
const CURSOR_TOKEN = String.raw`-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?`;
const GROUP_STATUS = "done|running|waiting|pending|blocked|unknown";
const HASH = /^[0-9a-f]{64}$/iu;

interface PmHeader {
  readonly graphNumber: string | undefined;
  readonly charset: PmCharset | undefined;
  readonly metadata: readonly string[];
}
interface PmMilestoneRow { readonly label: PmMilestone; readonly suffix: string | undefined }
interface PmMilestoneLayout { readonly next: number; readonly lanesIndex: number | undefined; readonly milestoneCount: number }
interface ParsedGroupCore { readonly label: string; readonly percentage: string }
interface ParsedGroupRow { readonly label: string; readonly cursor: number | undefined }
interface ParsedMembershipTask { readonly taskIdColumn: number; readonly hasInlineDependency: boolean }
interface PmLogicalLine { readonly text: string; readonly nextIndex: number }

type PmContinuationOwner =
  | { readonly kind: "task-state" }
  | { readonly kind: "unavailable-reason" }
  | { readonly kind: "live-record"; readonly record: "available-header" | "unavailable-header" | "revision" | "run" | "task" | "snapshot" }
  | { readonly kind: "live-record"; readonly record: "hash"; readonly prefix: string };
type PmContinuationState =
  | { readonly kind: "open"; readonly owner: PmContinuationOwner; readonly text: string }
  | { readonly kind: "closed"; readonly text: string };

function parsePmHeader(line: string): PmHeader | undefined {
  if (line === "PM WORKFLOW") return { graphNumber: undefined, charset: undefined, metadata: [] };
  const match = /^PM WORKFLOW {3}graph #([0-9]+)(?:( {2}· {2}| {2}\| {2})(.+))?$/su.exec(line);
  if (match === null) return undefined;
  const graphNumberText = match[1];
  if (graphNumberText === undefined || !/[1-9]/u.test(graphNumberText)) return undefined;
  const separator = match[2];
  const metadataText = match[3];
  if (separator === undefined) return { graphNumber: graphNumberText, charset: undefined, metadata: [] };
  if (metadataText === undefined) return undefined;
  const otherSeparator = separator === "  ·  " ? "  |  " : "  ·  ";
  if (metadataText.includes(otherSeparator)) return undefined;
  const metadata = metadataText.split(separator);
  if (!metadata.every(printablePayload)) return undefined;
  return { graphNumber: graphNumberText, charset: separator.includes("·") ? "unicode" : "ascii", metadata };
}

function inferPmCharset(lines: readonly string[], header: PmHeader): PmCharset | undefined {
  if (header.charset !== undefined) return header.charset;
  for (const line of lines.slice(1)) {
    const unicode = /^ [✓●◐○✗?] (?:Design|Spec|Plan \+ manifest|Lanes|Audit|Delivery)(?: |$)/u.test(line)
      || /^ {2}[├└]─/u.test(line) || /^ {2}│(?: |$)/u.test(line) || /^─{3,}$/u.test(line);
    const ascii = /^ \[(?:x|>|~| |!|\?)\] (?:Design|Spec|Plan \+ manifest|Lanes|Audit|Delivery)(?: |$)/u.test(line)
      || line.startsWith("    +-") || /^ {4}\|(?: |$)/u.test(line) || /^-{3,}$/u.test(line);
    if (unicode && ascii) return undefined;
    if (unicode) return "unicode";
    if (ascii) return "ascii";
  }
  return undefined;
}

function isPmMilestone(value: string): value is PmMilestone {
  return PM_MILESTONES.some((milestone) => milestone === value);
}

function parsePmMilestoneRow(line: string, charset: PmCharset): PmMilestoneRow | undefined {
  const glyph = charset === "unicode" ? "[✓●◐○✗?]" : "(?:\\[x\\]|\\[>\\]|\\[~\\]|\\[ \\]|\\[!\\]|\\[\\?\\])";
  const labels = "Design|Spec|Plan \\+ manifest|Lanes|Audit|Delivery";
  const status = "done|running|waiting|pending|blocked|unknown(?: \\(.*\\))?|topology unavailable|no lanes derived yet";
  const leader = charset === "unicode" ? "·+" : "\\.+";
  const row = new RegExp(`^ ${glyph} (${labels})(?: (?:${leader} )?(${status}))?$`, "su");
  const match = row.exec(line);
  if (match === null) return undefined;
  const labelText = match[1];
  const suffix = match[2];
  if (labelText === undefined || !isPmMilestone(labelText)) return undefined;
  if ((suffix === "topology unavailable" || suffix === "no lanes derived yet") && labelText !== "Lanes") return undefined;
  if (labelText !== "Lanes" && suffix === undefined) return undefined;
  if (suffix?.startsWith("unknown (") === true && !printablePayload(suffix.slice("unknown (".length, -1))) return undefined;
  return { label: labelText, suffix };
}

function consumeMilestoneLayout(lines: readonly string[], charset: PmCharset): PmMilestoneLayout | undefined {
  const rail = charset === "unicode" ? /^ {2}│$/u : /^ {4}\|$/u;
  const rule = charset === "unicode" ? /^─{3,}$/u : /^-{3,}$/u;
  let index = 1;
  if (rule.test(lines[index] ?? "")) index += 1;
  let milestoneCount = 0;
  let previous = -1;
  let lanesIndex: number | undefined;
  while (index < lines.length) {
    const row = parsePmMilestoneRow(lines[index] ?? "", charset);
    if (row === undefined) break;
    const position = PM_MILESTONES.indexOf(row.label);
    if (position <= previous) return undefined;
    previous = position;
    milestoneCount += 1;
    if (row.label === "Lanes") {
      lanesIndex = index;
      if (row.suffix !== "topology unavailable" && row.suffix !== "no lanes derived yet") {
        const lanesEnd = consumePmLanesSection(lines, index + 1, charset, row.suffix !== undefined);
        if (lanesEnd === undefined) return undefined;
        index = lanesEnd;
        continue;
      }
      // Workflow-only renders still include topology metadata before the closing rail.
      const topologyPrefix = charset === "unicode" ? "  │ topology: " : "    | topology: ";
      const topologyLine = lines[index + 1] ?? "";
      if (topologyLine.startsWith(topologyPrefix)) {
        if (!printablePayload(topologyLine.slice(topologyPrefix.length))) return undefined;
        index += 1;
      }
    }
    index += 1;
    if (!rail.test(lines[index] ?? "")) return undefined;
    index += 1;
  }
  if (rule.test(lines[index] ?? "")) index += 1;
  return milestoneCount >= 2 ? { next: index, lanesIndex, milestoneCount } : undefined;
}

function parsePmGroupCore(value: string, charset: PmCharset): ParsedGroupCore | undefined {
  const meterPattern = charset === "unicode" ? String.raw`[█▓░]{2,}` : String.raw`[#+-]{2,}`;
  const complete = new RegExp(String.raw`^(.+?)([0-9]+/[0-9]+)(?: \[${meterPattern}\])?[ ]+(n/a|[0-9]+%)$`, "su");
  const match = complete.exec(value);
  if (match === null) return undefined;
  const labelWithAlignment = match[1];
  const fraction = match[2];
  const percentage = match[3];
  if (labelWithAlignment === undefined || fraction === undefined || percentage === undefined) return undefined;
  // Numeric punctuation attached to a fraction cannot be reinterpreted as label text.
  if (/[0-9.+/-]$/u.test(labelWithAlignment)) return undefined;
  const label = labelWithAlignment.replace(/ +$/u, "");
  if (!printablePayload(label)) return undefined;
  const unsignedFraction = /^[0-9]+\/[0-9]+$/u;
  for (const token of label.split(/ +/u)) {
    const numericLike = /^[-+]?(?:[0-9][0-9.eE+/-]*|\.[0-9][0-9.eE+/-]*)$/u.test(token);
    const fractionLike = numericLike && /[.eE+/-]/u.test(token);
    if (fractionLike && !unsignedFraction.test(token)) return undefined;
  }
  if (percentage !== "n/a" && Number(percentage.slice(0, -1)) > 100) return undefined;
  return { label, percentage };
}

function parsePmGroupRow(line: string, charset: PmCharset): ParsedGroupRow | undefined {
  const prefix = charset === "unicode" ? /^ {2}(?:├|└)─+ /u : /^ {4}\+-+ /u;
  const prefixMatch = prefix.exec(line);
  if (prefixMatch === null) return undefined;
  const matchedPrefix = prefixMatch[0];
  let body = line.slice(matchedPrefix.length);
  const cursorMatch = new RegExp(String.raw`  cursor (${CURSOR_TOKEN})$`, "u").exec(body);
  let cursor: number | undefined;
  if (cursorMatch !== null) {
    const cursorToken = cursorMatch[1];
    if (cursorToken === undefined || !Number.isFinite(Number(cursorToken))) return undefined;
    cursor = Number(cursorToken);
    body = body.slice(0, cursorMatch.index);
  }
  const groupGlyph = charset === "unicode" ? /^[✓●◐○✗?] /u : /^\[(?:x|>|~| |!|\?)\] /u;
  const glyphMatch = groupGlyph.exec(body);
  if (glyphMatch === null) return undefined;
  body = body.slice(glyphMatch[0].length);
  // A status-shaped fragment inside a label or evidence is payload unless the whole row parses.
  const statusPattern = new RegExp(String.raw`(?= (${GROUP_STATUS})(?:  \[(.*)\])?$)`, "gsu");
  for (const statusMatch of body.matchAll(statusPattern)) {
    const evidence = statusMatch[2];
    if (evidence !== undefined && !printablePayload(evidence)) continue;
    const core = parsePmGroupCore(body.slice(0, statusMatch.index), charset);
    if (core === undefined) continue;
    const validGroupLabel = core.label === "unassigned" || core.label === "merge gate"
      || (core.label.startsWith("lane ") && printablePayload(core.label.slice("lane ".length)));
    if (validGroupLabel) return { label: core.label, cursor };
  }
  return undefined;
}

function parseExactCommaList(value: string): readonly string[] | undefined {
  if (value.length === 0) return undefined;
  const items: string[] = [];
  let start = 0;
  while (start <= value.length) {
    const comma = value.indexOf(",", start);
    const end = comma < 0 ? value.length : comma;
    const item = value.slice(start, end);
    if (item.length === 0 || item.startsWith(" ") || item.endsWith(" ") || !printablePayload(item)) return undefined;
    items.push(item);
    if (comma < 0) break;
    if (value[comma + 1] !== " " || value[comma + 2] === undefined || value[comma + 2] === " ") return undefined;
    start = comma + 2;
  }
  return items;
}

function parseDependencyIds(value: string): readonly string[] | undefined {
  return parseExactCommaList(value);
}

function exactInlineNeedsIndex(value: string): number {
  const delimiter = "   needs ";
  let index = value.indexOf(delimiter);
  while (index >= 0) {
    if (index === 0 || value[index - 1] !== " ") return index;
    index = value.indexOf(delimiter, index + 1);
  }
  return -1;
}

function parseMembershipTask(line: string, charset: PmCharset): ParsedMembershipTask | undefined {
  if (!inlineDependencySpacingIsValid(line)) return undefined;
  const glyph = charset === "unicode" ? "[✓●◐○✗?·◈]" : "(?:\\[x\\]|\\[>\\]|\\[~\\]|\\[ \\]|\\[!\\]|\\[\\?\\]|\\[r\\]|\\.)";
  const prefix = charset === "unicode" ? new RegExp(`^  │    ${glyph} `, "u") : new RegExp(`^    \\|    ${glyph} `, "u");
  const matched = prefix.exec(line);
  if (matched === null) return undefined;
  const body = line.slice(matched[0].length);
  const delimiter = exactInlineNeedsIndex(body);
  const taskId = delimiter < 0 ? body : body.slice(0, delimiter);
  if (!printablePayload(taskId)) return undefined;
  return { taskIdColumn: matched[0].length, hasInlineDependency: delimiter >= 0 };
}

function parseInlineDependencyList(
  lines: readonly string[], index: number, taskIdColumn: number,
): { readonly ids: readonly string[]; readonly nextIndex: number } | undefined {
  const row = lines[index];
  if (row === undefined || !inlineDependencySpacingIsValid(row)) return undefined;
  const delimiter = exactInlineNeedsIndex(row);
  if (delimiter < 0) return { ids: [], nextIndex: index + 1 };
  let value = row.slice(delimiter + "   needs ".length);
  let nextIndex = index + 1;
  while (value.endsWith(",")) {
    const continuation = lines[nextIndex];
    if (continuation === undefined) return undefined;
    let spaces = 0;
    while (continuation[spaces] === " ") spaces += 1;
    if (spaces !== taskIdColumn || continuation[spaces] === undefined) return undefined;
    value += ` ${continuation.slice(spaces)}`;
    nextIndex += 1;
  }
  const ids = parseDependencyIds(value);
  return ids === undefined ? undefined : { ids, nextIndex };
}

function parseDetachedDependencyList(
  lines: readonly string[], index: number,
): { readonly ids: readonly string[]; readonly nextIndex: number } | undefined {
  const row = lines[index];
  if (row?.startsWith("    needs ") !== true) return undefined;
  let value = row.slice("    needs ".length);
  let nextIndex = index + 1;
  while (value.endsWith(",")) {
    const continuation = lines[nextIndex];
    if (continuation === undefined || !continuation.startsWith("    ") || continuation[4] === undefined || continuation[4] === " ") return undefined;
    value += ` ${continuation.slice(4)}`;
    nextIndex += 1;
  }
  const ids = parseDependencyIds(value);
  return ids === undefined ? undefined : { ids, nextIndex };
}

function sddTaskStateFieldRank(field: string): number {
  if (/^[0-9]+ reviewed$/u.test(field)) return 0;
  if (/^.+ current$/su.test(field)) return parseExactCommaList(field.slice(0, -" current".length)) === undefined ? -1 : 1;
  if (/^[0-9]+ pending$/u.test(field)) return 2;
  if (/^[0-9]+ awaiting owner decision$/u.test(field)) return 3;
  if (/^[0-9]+ under final review$/u.test(field)) return 4;
  if (/^[0-9]+ blocked$/u.test(field)) return 5;
  return -1;
}

function sddTaskStateTextIsValid(text: string, charset: PmCharset, allowPartial: boolean): boolean {
  const prefix = "SDD task state  ";
  if (!text.startsWith(prefix)) return false;
  let value = text.slice(prefix.length);
  if (value === "all tasks reviewed") return true;
  if (allowPartial && "all tasks reviewed".startsWith(value)) return true;
  const separator = charset === "unicode" ? " · " : " | ";
  const otherSeparator = charset === "unicode" ? " | " : " · ";
  if (value.includes(otherSeparator)) return false;
  const separatorWithoutFinalSpace = separator.slice(0, -1);
  const pendingSeparator = allowPartial && value.endsWith(separatorWithoutFinalSpace);
  if (pendingSeparator) value = value.slice(0, -separatorWithoutFinalSpace.length);
  const fields = value.split(separator);
  let previousRank = -1;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? "";
    const rank = sddTaskStateFieldRank(field);
    if (rank >= 0) {
      if (rank <= previousRank) return false;
      previousRank = rank;
      continue;
    }
    if (!allowPartial || pendingSeparator || index !== fields.length - 1) return false;
    // An unfinished current-task field can still contain a printable task ID.
    if (previousRank < 1 && printablePayload(field)) return true;
    const count = /^([0-9]+)(.*)$/su.exec(field);
    if (count === null) return false;
    const suffix = count[2] ?? "";
    const suffixes = [" reviewed", "", " pending", " awaiting owner decision", " under final review", " blocked"];
    return suffixes.some((candidate, candidateRank) => candidateRank > previousRank && candidateRank !== 1 && candidate.startsWith(suffix));
  }
  return previousRank >= 0 && (!pendingSeparator || previousRank < 5);
}

function consumeSddTaskState(lines: readonly string[], index: number, charset: PmCharset): number | undefined {
  return readPmLogicalLine(lines, index, charset, { kind: "task-state" })?.nextIndex;
}

function consumePmLanesSection(lines: readonly string[], start: number, charset: PmCharset, allowEmptyGroups: boolean): number | undefined {
  const rail = charset === "unicode" ? "  │" : "    |";
  const topologyPrefix = `${rail} topology: `;
  let index = start;
  let hasTopology = false;
  let hasIntegration = false;
  let hasGroups = false;
  let hasCurrentTask = false;
  let lastTaskHadInlineDependency = false;
  if ((lines[index] ?? "").startsWith(topologyPrefix)) {
    if (!printablePayload((lines[index] ?? "").slice(topologyPrefix.length))) return undefined;
    hasTopology = true;
    index += 1;
  }
  if (lines[index] === " PM integration / dependencies") {
    if (!hasTopology) return undefined;
    hasIntegration = true;
    index += 1;
  }
  if ((lines[index] ?? "").startsWith("SDD task state  ")) {
    if (!hasIntegration) return undefined;
    const next = consumeSddTaskState(lines, index, charset);
    if (next === undefined) return undefined;
    index = next;
  }
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line === rail) return allowEmptyGroups || hasGroups ? index + 1 : undefined;
    if (parsePmGroupRow(line, charset) !== undefined) {
      hasGroups = true;
      hasCurrentTask = false;
      lastTaskHadInlineDependency = false;
      index += 1;
      continue;
    }
    const task = parseMembershipTask(line, charset);
    if (task !== undefined) {
      if (!hasGroups) return undefined;
      const dependencies = parseInlineDependencyList(lines, index, task.taskIdColumn);
      if (dependencies === undefined) return undefined;
      lastTaskHadInlineDependency = task.hasInlineDependency;
      hasCurrentTask = true;
      index = dependencies.nextIndex;
      continue;
    }
    if (line.startsWith("    needs ")) {
      if (!hasCurrentTask || lastTaskHadInlineDependency) return undefined;
      const detached = parseDetachedDependencyList(lines, index);
      if (detached === undefined) return undefined;
      lastTaskHadInlineDependency = true;
      index = detached.nextIndex;
      continue;
    }
    return undefined;
  }
  return undefined;
}

function isPmLogicalBoundary(line: string): boolean {
  const charsets: readonly PmCharset[] = ["unicode", "ascii"];
  for (const charset of charsets) {
    if (parsePmGroupRow(line, charset) !== undefined || parsePmMilestoneRow(line, charset) !== undefined
      || parseMembershipTask(line, charset) !== undefined || parsePmSummary(line, charset) !== undefined) return true;
  }
  if (/^(?: {2}[├└]| {4}\+| {2}│| {4}\|| {1,2}[✓●◐○✗?] | {1,2}\[(?:x|>|~| |!|\?)\] |(?: {2})?(?:─{3,}|-{3,}))/u.test(line)) return true;
  const payload = line.replace(/^ +/u, "");
  return /^(?:PM WORKFLOW(?: |$)|PM integration \/ dependencies$|INTEGRATION(?: |$)|PROGRESS(?: |$)|LIVE SDD|SDD (?:task state|revision|run)|(?:State|Progress|Previous state|Typed event) SHA-256|! )/u.test(payload);
}

function isPmUnavailableReasonBoundary(line: string): boolean {
  return !/^ {2}(?:! |PROGRESS )/u.test(line) && isPmLogicalBoundary(line);
}

function pmLogicalTextIsValid(text: string, charset: PmCharset, owner: PmContinuationOwner, allowPartial: boolean): boolean {
  if (text.startsWith(" ") || !printablePayload(text)) return false;
  if (owner.kind === "task-state") return sddTaskStateTextIsValid(text, charset, allowPartial);
  if (owner.kind === "unavailable-reason") return !isPmLogicalBoundary(text);
  const dash = charset === "unicode" ? " — " : " - ";
  if (owner.record === "hash") {
    if (allowPartial && text === owner.prefix) return true;
    if (!text.startsWith(`${owner.prefix} `)) return false;
    const value = text.slice(owner.prefix.length + 1);
    return allowPartial ? /^[0-9a-f]{1,64}$/iu.test(value) : HASH.test(value);
  }
  if (owner.record === "snapshot") return allowPartial ? /^[0-9a-f]{1,64}$/iu.test(text) : HASH.test(text);
  if (owner.record === "available-header") {
    const prefix = "LIVE SDD lane";
    if (allowPartial && text === prefix) return true;
    if (!text.startsWith(`${prefix} `)) return false;
    const laneStart = prefix.length + 1;
    // Dash-delimited fragments may still belong to the lane name until the logical header is complete.
    if (allowPartial) return printablePayload(text.slice(laneStart));
    const at = text.lastIndexOf(dash);
    if (at < laneStart) return false;
    const laneName = text.slice(laneStart, at);
    if (!printablePayload(laneName)) return false;
    const capture = text.slice(at + dash.length);
    return ["ACCEPTED PM EVIDENCE", "LIVE / UNCAPTURED"].includes(capture);
  }
  if (owner.record === "unavailable-header") {
    const prefix = ["LIVE SDD UNAVAILABLE", "LIVE SDD STALE"].find((literal) => text.startsWith(literal));
    if (prefix === undefined) return false;
    const suffix = text.slice(prefix.length);
    const lanePrefix = `${dash}lane `;
    if (allowPartial && lanePrefix.startsWith(suffix)) return true;
    return suffix.startsWith(lanePrefix) && printablePayload(suffix.slice(lanePrefix.length));
  }
  if (owner.record === "revision") {
    const prefix = "SDD revision ";
    if (!text.startsWith(prefix)) return false;
    const at = text.indexOf(dash, prefix.length);
    if (at < 0) {
      const openDash = dash.slice(0, -1);
      if (allowPartial && text.endsWith(openDash)) return /^[0-9]+$/u.test(text.slice(prefix.length, text.length - openDash.length));
      return allowPartial && /^[0-9]+$/u.test(text.slice(prefix.length));
    }
    if (!/^[0-9]+$/u.test(text.slice(prefix.length, at))) return false;
    const phase = text.slice(at + dash.length);
    return phase.length === 0 ? allowPartial : printablePayload(phase);
  }
  if (owner.record === "run") return (allowPartial && text === "SDD run") || (text.startsWith("SDD run ") && printablePayload(text.slice("SDD run ".length)));
  return !isPmLogicalBoundary(text) && (allowPartial || liveTaskRecordIsValid(text, dash));
}

function readPmLogicalLine(lines: readonly string[], index: number, charset: PmCharset, owner: PmContinuationOwner): PmLogicalLine | undefined {
  const first = lines[index];
  if (first === undefined || !pmLogicalTextIsValid(first, charset, owner, true)) return undefined;
  // Ownership is local to this record. Structural rows always return to their caller unconsumed.
  let state: PmContinuationState = { kind: "open", owner, text: first };
  let nextIndex = index + 1;
  while (state.kind === "open") {
    const continuation = lines[nextIndex];
    const boundary = continuation === undefined || (state.owner.kind === "unavailable-reason"
      ? isPmUnavailableReasonBoundary(continuation)
      : isPmLogicalBoundary(continuation));
    if (boundary) {
      state = { kind: "closed", text: state.text };
      continue;
    }
    const payload = /^ {2}([^ ].*)$/su.exec(continuation)?.[1];
    const candidate: string | undefined = payload === undefined ? undefined : `${state.text} ${payload}`;
    if (candidate === undefined || !printablePayload(payload ?? "") || !pmLogicalTextIsValid(candidate, charset, state.owner, true)) {
      state = { kind: "closed", text: state.text };
      continue;
    }
    const continuedState: PmContinuationState = { kind: "open", owner: state.owner, text: candidate };
    state = continuedState;
    nextIndex += 1;
  }
  return pmLogicalTextIsValid(state.text, charset, owner, false) ? { text: state.text, nextIndex } : undefined;
}

function parsePmSummary(line: string, charset: PmCharset): PmSummaryKind | undefined {
  if (line === "PROGRESS  no work items yet") return "no-work";
  const separator = charset === "unicode" ? "  ·  " : "  |  ";
  const noTaskPrefix = `PROGRESS  lanes n/n (n/a)${separator}`;
  if (line.startsWith(noTaskPrefix) && /^[0-9]+ lane\(s\)$/u.test(line.slice(noTaskPrefix.length))) return "n-over-n";
  const numeric = /^PROGRESS {2}lanes ([0-9]+)\/([0-9]+) tasks \(([0-9]+)%\)(.*)$/u.exec(line);
  if (numeric === null) return undefined;
  const percentText = numeric[3];
  if (percentText === undefined || Number(percentText) > 100) return undefined;
  const tail = numeric[4];
  if (tail?.startsWith(separator) !== true) return undefined;
  return /^[0-9]+ of [0-9]+ lane\(s\) complete$/u.test(tail.slice(separator.length)) ? "numeric" : undefined;
}

function isPmCounterLine(line: string, charset: PmCharset): boolean {
  if (!line.startsWith("          ")) return false;
  const separator = charset === "unicode" ? "  ·  " : "  |  ";
  const fields = line.slice(10).split(separator);
  const names: readonly string[] = ["active", "waiting", "pending", "failed", "unknown"];
  return fields.length === names.length && fields.every((field, index) => {
    const name = names[index];
    return name !== undefined && new RegExp(`^[0-9]+ ${name}$`, "u").test(field);
  });
}

function isUnknownStatusContinuation(line: string): boolean {
  const prefix = "          ? unrecognized status token(s): ";
  return line.startsWith(prefix) && parseDependencyIds(line.slice(prefix.length)) !== undefined;
}

function consumePmNotes(lines: readonly string[], start: number): number | undefined {
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.startsWith("! ") || !printablePayload(line.slice(2))) break;
    index += 1;
    while (index < lines.length) {
      const continuation = lines[index] ?? "";
      if (!continuation.startsWith("    ") || continuation[4] === undefined || continuation[4] === " " || !printablePayload(continuation.slice(4))) break;
      index += 1;
    }
    if (index < lines.length && (lines[index] ?? "").startsWith("   ") && !(lines[index] ?? "").startsWith("    ")) return undefined;
  }
  return index;
}

function liveTaskRecordIsValid(line: string, dash: string): boolean {
  type LiveTaskStatus = "awaiting owner decision" | "under final review" | "reviewed" | "blocked" | "current";
  const statuses: readonly LiveTaskStatus[] = ["awaiting owner decision", "under final review", "reviewed", "blocked", "current"];
  const candidates: { readonly at: number; readonly status: LiveTaskStatus; readonly delimiter: string }[] = [];
  for (const status of statuses) {
    const delimiter = ` ${status}${dash}`;
    const at = line.lastIndexOf(delimiter);
    if (at > 0) candidates.push({ at, status, delimiter });
  }
  candidates.sort((left, right) => right.at - left.at);
  for (const candidate of candidates) {
    const id = line.slice(0, candidate.at);
    const detail = line.slice(candidate.at + candidate.delimiter.length);
    if (!printablePayload(id) || !printablePayload(detail)) continue;
    if (candidate.status === "reviewed" && detail !== "integrated" && detail !== "not integrated") continue;
    return true;
  }
  return candidates.length === 0 && line.endsWith(" pending") && printablePayload(line.slice(0, -" pending".length));
}

function consumeHashRecord(lines: readonly string[], index: number, prefix: string, charset: PmCharset): number | undefined {
  const logical = readPmLogicalLine(lines, index, charset, { kind: "live-record", record: "hash", prefix });
  if (logical?.text.startsWith(`${prefix} `) !== true) return undefined;
  return HASH.test(logical.text.slice(prefix.length + 1)) ? logical.nextIndex : undefined;
}

function consumeAvailableLiveRecord(lines: readonly string[], start: number, charset: PmCharset): number | undefined {
  const dash = charset === "unicode" ? " — " : " - ";
  const header = readPmLogicalLine(lines, start, charset, { kind: "live-record", record: "available-header" });
  if (header?.text.startsWith("LIVE SDD lane ") !== true) return undefined;
  const headerDash = header.text.lastIndexOf(dash);
  if (headerDash <= "LIVE SDD lane ".length) return undefined;
  const laneName = header.text.slice("LIVE SDD lane ".length, headerDash);
  const capture = header.text.slice(headerDash + dash.length);
  if (!printablePayload(laneName) || (capture !== "ACCEPTED PM EVIDENCE" && capture !== "LIVE / UNCAPTURED")) return undefined;
  const revision = readPmLogicalLine(lines, header.nextIndex, charset, { kind: "live-record", record: "revision" });
  if (revision === undefined) return undefined;
  const run = readPmLogicalLine(lines, revision.nextIndex, charset, { kind: "live-record", record: "run" });
  if (run === undefined) return undefined;
  let index = run.nextIndex;
  while (index < lines.length) {
    if ((lines[index] ?? "").startsWith("State SHA-256")) break;
    const task = readPmLogicalLine(lines, index, charset, { kind: "live-record", record: "task" });
    if (task === undefined || !liveTaskRecordIsValid(task.text, dash)) return undefined;
    index = task.nextIndex;
  }
  const stateNext = consumeHashRecord(lines, index, "State SHA-256", charset);
  if (stateNext === undefined) return undefined;
  const progressNext = consumeHashRecord(lines, stateNext, "Progress SHA-256", charset);
  if (progressNext === undefined) return undefined;
  index = progressNext;
  if ((lines[index] ?? "").startsWith("Previous state SHA-256")) {
    const previousNext = consumeHashRecord(lines, index, "Previous state SHA-256", charset);
    if (previousNext === undefined) return undefined;
    index = previousNext;
  }
  if ((lines[index] ?? "").startsWith("Typed event SHA-256")) {
    const typedNext = consumeHashRecord(lines, index, "Typed event SHA-256", charset);
    if (typedNext === undefined) return undefined;
    index = typedNext;
  }
  return index;
}

function consumeUnavailableLiveRecord(lines: readonly string[], start: number, charset: PmCharset): number | undefined {
  const header = readPmLogicalLine(lines, start, charset, { kind: "live-record", record: "unavailable-header" });
  if (header === undefined) return undefined;
  let index = header.nextIndex;
  if (index < lines.length && !isPmLogicalBoundary(lines[index] ?? "")) {
    const reason = readPmLogicalLine(lines, index, charset, { kind: "unavailable-reason" });
    if (reason === undefined) return undefined;
    index = reason.nextIndex;
  }
  return index;
}

function consumeLiveSection(lines: readonly string[], start: number, charset: PmCharset): number | undefined {
  let index = start;
  let recordCount = 0;
  while ((lines[index] ?? "").startsWith("LIVE SDD ") && lines[index] !== "LIVE SDD SNAPSHOT SHA-256") {
    const liveRecord = lines[index] ?? "";
    const next = liveRecord === "LIVE SDD lane" || liveRecord.startsWith("LIVE SDD lane ")
      ? consumeAvailableLiveRecord(lines, index, charset)
      : consumeUnavailableLiveRecord(lines, index, charset);
    if (next === undefined) return undefined;
    index = next;
    recordCount += 1;
  }
  if (recordCount === 0 || lines[index] !== "LIVE SDD SNAPSHOT SHA-256") return undefined;
  const snapshot = readPmLogicalLine(lines, index + 1, charset, { kind: "live-record", record: "snapshot" });
  return snapshot !== undefined && HASH.test(snapshot.text) ? snapshot.nextIndex : undefined;
}

function consumePmTail(lines: readonly string[], start: number, charset: PmCharset): boolean {
  let index = start;
  if (/^INTEGRATION {2}[0-9]+\/[0-9]+ integrated$/u.test(lines[index] ?? "")) index += 1;
  const summary = parsePmSummary(lines[index] ?? "", charset);
  if (summary !== undefined) index += 1;
  if ((lines[index] ?? "").startsWith("          ?")) {
    if (summary === undefined || !isUnknownStatusContinuation(lines[index] ?? "")) return false;
    index += 1;
  } else if ((lines[index] ?? "").startsWith("          ")) {
    if (summary !== "numeric" || !isPmCounterLine(lines[index] ?? "", charset)) return false;
    index += 1;
    if ((lines[index] ?? "").startsWith("          ?")) {
      if (!isUnknownStatusContinuation(lines[index] ?? "")) return false;
      index += 1;
    }
  }
  if (index < lines.length && (lines[index] ?? "").startsWith("! ")) {
    if (summary === undefined) return false;
    const notesEnd = consumePmNotes(lines, index);
    if (notesEnd === undefined) return false;
    index = notesEnd;
  }
  if (index < lines.length && (lines[index] ?? "").startsWith("LIVE SDD ")) {
    const liveEnd = consumeLiveSection(lines, index, charset);
    if (liveEnd === undefined) return false;
    index = liveEnd;
    if (index < lines.length && (lines[index] ?? "").startsWith("! ")) {
      const notesEnd = consumePmNotes(lines, index);
      if (notesEnd === undefined) return false;
      index = notesEnd;
    }
  }
  return index === lines.length;
}

function classifyPmBlock(lines: readonly string[]): boolean {
  const first = lines[0];
  if (first === undefined) return false;
  const header = parsePmHeader(first);
  if (header === undefined) return false;
  if (lines.includes(" PM integration / dependencies") && !lines.some((line) => line.startsWith("LIVE SDD "))) return false;
  const charset = inferPmCharset(lines, header);
  if (charset === undefined) return false;
  const layout = consumeMilestoneLayout(lines, charset);
  return layout !== undefined && consumePmTail(lines, layout.next, charset);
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
