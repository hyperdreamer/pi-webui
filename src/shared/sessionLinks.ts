import type { SessionUiEvent } from "./apiTypes.js";

export type SessionLinkKind = "file" | "url";

export interface SessionLinkSource {
  kind: "assistant" | "tool" | "bash" | "custom" | "system";
}

export interface SessionLinkVisiblePart {
  text: string;
  source: SessionLinkSource;
  toolName?: string;
}

export interface RawLinkMatch {
  target: string;
  label?: string;
  kind: SessionLinkKind;
  start: number;
  end: number;
}

export interface CanonicalSessionLinkTarget {
  kind: SessionLinkKind;
  target: string;
  path: string;
  fragment?: string;
  identity: string;
}

export interface SessionLinkShellAccumulator {
  command: string;
  excludeFromContext: boolean;
  chunks: string[];
}

export interface SessionLinkLiveAccumulator {
  assistantMessage?: unknown;
  shell?: SessionLinkShellAccumulator;
}

const DISCOVERY_BASH_FIELDS = [
  "excludeFromContext",
  "command",
  "output",
  "exitCode",
  "cancelled",
  "truncated",
  "fullOutputPath",
] as const;

const MAX_LINK_MATCHES = 1000;
const URL_SCHEME_PATTERN = /^(https?):\/\//iu;
const FILE_SCHEME_PATTERN = /^file:/iu;
const UNSUPPORTED_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/iu;
const WINDOWS_PATH_PATTERN = /^[a-z]:[\\/]/iu;
const LINE_SUFFIX_PATTERN = /^(.*?)(?::\d+)(?::\d+)?$/u;
const RELATIVE_PATH_PATTERN = /^(?:\.\.?\/)?(?:[^/\s]+\/)*[^/\s]+\.[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const RELATIVE_LINE_PATH_PATTERN = /^(?:\.\.?\/)?(?:[^/\s]+\/)*[^/\s]+$/u;
const SENTENCE_PUNCTUATION = ".,;:!?";

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function getString(record: UnknownRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function getBoolean(record: UnknownRecord, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function projectTextContent(content: unknown, source: SessionLinkSource, toolName?: string): SessionLinkVisiblePart[] {
  if (toolName === "") toolName = undefined;
  if (typeof content === "string") {
    return [{ text: content, source, ...(toolName === undefined ? {} : { toolName }) }];
  }
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): SessionLinkVisiblePart[] => {
    if (!isRecord(part) || part["type"] !== "text" || typeof part["text"] !== "string") return [];
    if (source.kind === "tool" && part["text"] === "") return [];
    return [{ text: part["text"], source, ...(toolName === undefined ? {} : { toolName }) }];
  });
}

function projectBashMessage(message: UnknownRecord): string {
  const components: string[] = [];
  const excludeFromContext = getBoolean(message, DISCOVERY_BASH_FIELDS[0]) === true;
  if (excludeFromContext) components.push("excluded from context");

  const command = getString(message, DISCOVERY_BASH_FIELDS[1]);
  if (command !== undefined && command !== "") components.push(`$ ${command}`);

  const output = getString(message, DISCOVERY_BASH_FIELDS[2]);
  if (output !== undefined && output !== "") components.push(output);

  const exitCode = message[DISCOVERY_BASH_FIELDS[3]];
  if (typeof exitCode === "number") components.push(`exit ${String(exitCode)}`);
  if (getBoolean(message, DISCOVERY_BASH_FIELDS[4]) === true) components.push("cancelled");
  if (getBoolean(message, DISCOVERY_BASH_FIELDS[5]) === true) components.push("output truncated");

  const fullOutputPath = getString(message, DISCOVERY_BASH_FIELDS[6]);
  if (fullOutputPath !== undefined && fullOutputPath !== "") components.push(`full output: ${fullOutputPath}`);

  return components.join("\n\n");
}

function projectMessage(message: unknown): SessionLinkVisiblePart[] {
  if (!isRecord(message)) return [];
  const role = message["role"];
  if (role === "bashExecution") {
    const text = projectBashMessage(message);
    return text === "" ? [] : [{ text, source: { kind: "bash" } }];
  }
  if (role === "assistant") return projectTextContent(message["content"], { kind: "assistant" });
  if (role === "toolResult") return projectTextContent(message["content"], { kind: "tool" }, getString(message, "toolName"));
  if (role === "custom") return projectTextContent(message["content"], { kind: "custom" });
  if (role === "system" && (message["source"] === "compaction" || message["source"] === "branch_summary")) {
    return projectTextContent(message["content"], { kind: "system" });
  }
  return [];
}

export function projectVisibleParts(rawMessage: unknown): readonly { text: string; source: SessionLinkSource; toolName?: string }[] {
  return projectMessage(rawMessage);
}

export function projectVisibleText(rawMessage: unknown): string {
  return projectVisibleParts(rawMessage).map((part) => part.text).join("\n");
}

function projectBashFields(
  command: string,
  excludeFromContext: boolean,
  output: string | undefined,
  exitCode: number | null | undefined,
  cancelled: boolean | undefined,
  truncated: boolean | undefined,
  fullOutputPath: string | undefined,
): string {
  const message: UnknownRecord = {
    role: "bashExecution",
    command,
    excludeFromContext,
    output,
    exitCode,
    cancelled,
    truncated,
    fullOutputPath,
  };
  return projectBashMessage(message);
}

function projectLiveMessage(message: unknown): SessionLinkVisiblePart[] {
  if (!isRecord(message) || message["role"] !== "assistant") return [];
  return projectMessage(message);
}

function isAssistantMessage(message: unknown): boolean {
  return typeof message === "string" || (isRecord(message) && message["role"] === "assistant");
}

export function projectLiveVisibleParts(
  event: SessionUiEvent,
  accumulator: SessionLinkLiveAccumulator,
): readonly { text: string; source: SessionLinkSource; toolName?: string }[] | undefined {
  if (event.type === "message.append" || event.type === "message.end") {
    const message = event.type === "message.end" ? event.message ?? accumulator.assistantMessage : event.message;
    if (!isAssistantMessage(message)) return undefined;
    const parts = projectLiveMessage(typeof message === "string" ? { role: "assistant", content: message } : message);
    delete accumulator.assistantMessage;
    return parts.length === 0 ? undefined : parts;
  }

  if (event.type === "tool.end") {
    const parts = projectTextContent(event.content === undefined ? event.text : event.content, { kind: "tool" }, event.toolName);
    return parts.length === 0 ? undefined : parts;
  }

  if (event.type === "shell.end") {
    const shell = accumulator.shell;
    if (shell === undefined) return undefined;
    const output = event.output ?? shell.chunks.join("");
    delete accumulator.shell;
    const text = projectBashFields(
      shell.command,
      shell.excludeFromContext,
      output,
      event.exitCode,
      event.cancelled,
      event.truncated,
      event.fullOutputPath,
    );
    return text === "" ? undefined : [{ text, source: { kind: "bash" } }];
  }

  return undefined;
}

export function projectLiveEvent(
  event: SessionUiEvent,
  accumulator: SessionLinkLiveAccumulator,
): { completedText: string; ordinalUnit: string } | undefined {
  if (event.type === "shell.start") {
    accumulator.shell = {
      command: event.command,
      excludeFromContext: event.excludeFromContext === true,
      chunks: [],
    };
    return undefined;
  }

  if (event.type === "shell.chunk") {
    accumulator.shell?.chunks.push(event.chunk);
    return undefined;
  }

  const parts = projectLiveVisibleParts(event, accumulator);
  if (parts === undefined) return undefined;
  const completedText = parts.map((part) => part.text).join("\n");
  if (completedText === "") return undefined;

  if (event.type === "tool.end") return { completedText, ordinalUnit: `tool:${event.toolCallId}` };
  if (event.type === "shell.end") {
    delete accumulator.shell;
    return { completedText, ordinalUnit: "shell" };
  }
  if (event.type === "message.append" || event.type === "message.end") {
    return { completedText, ordinalUnit: "message" };
  }
  return undefined;
}

function decodePercentEscapesOnce(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitFileTarget(raw: string): { prefix: string; path: string; suffix: string } {
  const fileUrl = FILE_SCHEME_PATTERN.test(raw);
  const prefix = fileUrl ? /^file:(?:\/\/[^/\\]*)?/iu.exec(raw)?.[0] ?? "" : "";
  const remainder = raw.slice(prefix.length);
  const delimiter = (fileUrl ? /(?<!\\)[?#]/u : /(?<!\\)#/u).exec(remainder);
  const pathEnd = delimiter?.index ?? remainder.length;
  return { prefix, path: remainder.slice(0, pathEnd), suffix: remainder.slice(pathEnd) };
}

function decodeFileTarget(raw: string): string {
  try {
    // Invalid escapes leave the entire destination untouched.
    decodeURIComponent(raw);
    const { prefix, path, suffix } = splitFileTarget(raw);
    const fileUrl = FILE_SCHEME_PATTERN.test(raw);
    const literalPath = fileUrl ? path.replace(/\\([#?])/gu, "$1") : path.replaceAll("\\#", "#");
    const decodedPath = decodeURIComponent(literalPath).replaceAll("#", "\\#");
    const escapedPath = fileUrl ? decodedPath.replaceAll("?", "\\?") : decodedPath;
    return prefix + escapedPath + decodeURIComponent(suffix);
  } catch {
    return raw;
  }
}

function trimBareTarget(raw: string): { target: string; length: number } {
  let end = raw.length;
  while (end > 0 && SENTENCE_PUNCTUATION.includes(raw[end - 1] ?? "")) end -= 1;

  let openingParentheses = 0;
  let closingParentheses = 0;
  let openingBrackets = 0;
  let closingBrackets = 0;
  for (let index = 0; index < end; index += 1) {
    if (raw[index] === "(") openingParentheses += 1;
    if (raw[index] === ")") closingParentheses += 1;
    if (raw[index] === "[") openingBrackets += 1;
    if (raw[index] === "]") closingBrackets += 1;
  }
  while (end > 0 && raw[end - 1] === ")" && closingParentheses > openingParentheses) {
    end -= 1;
    closingParentheses -= 1;
  }
  while (end > 0 && raw[end - 1] === "]" && closingBrackets > openingBrackets) {
    end -= 1;
    closingBrackets -= 1;
  }
  return { target: raw.slice(0, end), length: end };
}

function stripLineSuffix(value: string): { path: string; hadLineSuffix: boolean } {
  const match = LINE_SUFFIX_PATTERN.exec(value);
  const suffixPath = match?.[1];
  if (suffixPath === undefined || suffixPath === "") return { path: value, hadLineSuffix: false };
  return { path: suffixPath, hadLineSuffix: true };
}

function hasSupportedRelativeShape(value: string, hadLineSuffix: boolean): boolean {
  const normalized = value.replaceAll("\\", "/");
  return (hadLineSuffix ? RELATIVE_LINE_PATH_PATTERN : RELATIVE_PATH_PATTERN).test(normalized);
}

function classifyRawTarget(raw: string): SessionLinkKind | undefined {
  if (URL_SCHEME_PATTERN.test(raw)) {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? "url" : undefined;
    } catch {
      return undefined;
    }
  }

  if (FILE_SCHEME_PATTERN.test(raw)) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "file:" || (parsed.hostname !== "" && parsed.hostname.toLowerCase() !== "localhost") || parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return undefined;
      return "file";
    } catch {
      return undefined;
    }
  }

  const line = stripLineSuffix(raw);
  const schemeTarget = line.hadLineSuffix ? line.path : raw;
  if (UNSUPPORTED_SCHEME_PATTERN.test(schemeTarget) && !WINDOWS_PATH_PATTERN.test(schemeTarget)) return undefined;
  if (/^\/(?!\/)[^\s<>]+$/u.test(schemeTarget) || /^~(?:[\\/]|$)[^\s<>]*$/u.test(schemeTarget) || /^[a-z]:[\\/][^\s<>]+$/iu.test(schemeTarget)) return "file";
  if (schemeTarget.startsWith("/")) return undefined;
  return hasSupportedRelativeShape(line.path, line.hadLineSuffix) ? "file" : undefined;
}

function makeMatch(rawTarget: string, start: number, end: number, label?: string, angleDelimited = false): RawLinkMatch | undefined {
  // Delimiters already bound an angle destination. Bare syntax must be checked
  // before decoding can introduce spaces into an otherwise valid path token.
  const syntaxTarget = angleDelimited ? rawTarget.replace(/\s/gu, "%20") : rawTarget;
  const kind = classifyRawTarget(syntaxTarget);
  const rawPath = kind === "file" && !FILE_SCHEME_PATTERN.test(rawTarget) ? stripLineSuffix(rawTarget).path : rawTarget;
  const target = kind === "file" ? decodeFileTarget(rawPath) : decodePercentEscapesOnce(rawTarget);
  if (kind === undefined || target === "") return undefined;
  return {
    target,
    ...(label === undefined ? {} : { label }),
    kind,
    start,
    end,
  };
}

function parseMarkdownLinkAt(text: string, start: number, labelEnd: number): { match: RawLinkMatch | undefined; end: number } | undefined {
  let cursor = start;
  if (text[cursor] === "!") cursor += 1;
  if (text[cursor] !== "[") return undefined;
  if (text[labelEnd + 1] !== "(") return undefined;
  let destinationStart = labelEnd + 2;
  while (/\s/u.test(text[destinationStart] ?? "")) destinationStart += 1;

  let destinationEnd: number;
  let rawTarget: string;
  if (text[destinationStart] === "<") {
    const closeAngle = text.indexOf(">", destinationStart + 1);
    if (closeAngle < 0) return { match: undefined, end: text.length };
    if (text[closeAngle + 1] !== ")") return { match: undefined, end: closeAngle + 1 };
    destinationEnd = closeAngle;
    rawTarget = text.slice(destinationStart + 1, closeAngle);
  } else {
    destinationEnd = destinationStart;
    let depth = 0;
    while (destinationEnd < text.length && !/\s/u.test(text[destinationEnd] ?? "")) {
      const char = text[destinationEnd];
      if (char === "(") depth += 1;
      if (char === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
      destinationEnd += 1;
    }
    if (text[destinationEnd] !== ")") return { match: undefined, end: destinationEnd };
    rawTarget = text.slice(destinationStart, destinationEnd);
  }

  const matchEnd = text[destinationStart] === "<" ? destinationEnd + 2 : destinationEnd + 1;
  const match = makeMatch(rawTarget, start, matchEnd, text.slice(cursor + 1, labelEnd), text[destinationStart] === "<");
  return { match, end: matchEnd };
}


function parseBracketedTargetAt(text: string, start: number): { match: RawLinkMatch; end: number } | undefined {
  const close = text.indexOf("]", start + 1);
  if (close < 0) return undefined;
  const rawTarget = text.slice(start + 1, close);
  const spanEnd = close + 1;
  const match = makeMatch(rawTarget, start, spanEnd);
  if (match === undefined) return undefined;
  return { match, end: spanEnd };
}

function parseAutolinkAt(text: string, start: number): { match: RawLinkMatch | undefined; end: number } | undefined {
  const close = text.indexOf(">", start + 1);
  if (close < 0) return { match: undefined, end: text.length };
  const rawTarget = text.slice(start + 1, close);
  if (!URL_SCHEME_PATTERN.test(rawTarget) && !FILE_SCHEME_PATTERN.test(rawTarget)) return { match: undefined, end: close + 1 };
  const match = makeMatch(rawTarget, start, close + 1);
  return { match, end: close + 1 };
}

function markRange(mask: boolean[], start: number, end: number): void {
  for (let index = start; index < end; index += 1) mask[index] = true;
}

function fenceMask(text: string): boolean[] {
  const mask = Array.from({ length: text.length }, () => false);
  let lineStart = 0;
  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/u.exec(line);
    if (opening !== null) {
      const marker = opening[2] ?? "";
      const markerChar = marker[0] ?? "";
      let closingStart = lineEnd;
      let closingEnd = lineEnd;
      let cursor = newline < 0 ? text.length : newline + 1;
      while (cursor <= text.length) {
        const nextNewline = text.indexOf("\n", cursor);
        const candidateEnd = nextNewline < 0 ? text.length : nextNewline;
        const candidate = text.slice(cursor, candidateEnd);
        const closingPattern = new RegExp(`^ {0,3}${markerChar}{${String(marker.length)},}`, "u");
        const closingMatch = closingPattern.exec(candidate);
        if (closingMatch !== null) {
          closingStart = cursor + closingMatch.index;
          closingEnd = cursor + closingMatch[0].length;
          break;
        }
        if (nextNewline < 0) break;
        cursor = nextNewline + 1;
      }
      markRange(mask, lineStart, lineEnd);
      if (closingStart !== lineEnd) {
        markRange(mask, closingStart, closingEnd);
        lineStart = closingEnd + (closingEnd < text.length && text[closingEnd] === "\n" ? 1 : 0);
        continue;
      }
    }
    lineStart = newline < 0 ? text.length : newline + 1;
  }
  return mask;
}

function bareCandidateAt(text: string, start: number, mask: boolean[]): { match: RawLinkMatch | undefined; end: number } | undefined {
  if (mask[start] === true) return undefined;
  const first = text[start] ?? "";
  const next = text[start + 1] ?? "";
  const driveMatch = /^[a-z]:[\\/]/iu.exec(text.slice(start, start + 3));
  const startsPath = first === "/" || (first === "~" && (next === "/" || next === "\\")) || (/[a-z]/iu.test(first) && driveMatch !== null);
  const startsWord = /[a-z\d_.]/iu.test(first);
  if (!startsPath && !startsWord) return undefined;

  let end = start;
  while (end < text.length && !/[\s`<>]/u.test(text[end] ?? "") && mask[end] !== true) end += 1;
  const trimmed = trimBareTarget(text.slice(start, end));
  if (trimmed.length === 0) return undefined;
  const match = makeMatch(trimmed.target, start, start + trimmed.length);
  return { match, end };
}

export function extractSessionLinks(textBlock: string): RawLinkMatch[] {
  const mask = fenceMask(textBlock);
  const markdownLabelEnds = new Int32Array(textBlock.length);
  markdownLabelEnds.fill(-1);
  const bracketStack: number[] = [];
  for (let position = 0; position < textBlock.length; position += 1) {
    if (textBlock[position] === "\\") {
      position += 1;
      continue;
    }
    if (textBlock[position] === "[") {
      bracketStack.push(position);
      continue;
    }
    if (textBlock[position] === "]") {
      const opening = bracketStack.pop();
      if (opening !== undefined) markdownLabelEnds[opening] = position;
    }
  }
  const matches: RawLinkMatch[] = [];
  let index = 0;
  while (index < textBlock.length && matches.length < MAX_LINK_MATCHES) {
    if (mask[index] === true) {
      index += 1;
      continue;
    }

    const bracketStart = textBlock[index] === "!" ? index + 1 : index;
    const labelEnd = markdownLabelEnds[bracketStart] ?? -1;
    const markdown = labelEnd !== -1 && (textBlock[index] === "[" || (textBlock[index] === "!" && textBlock[index + 1] === "["))
      ? parseMarkdownLinkAt(textBlock, index, labelEnd)
      : undefined;
    if (markdown !== undefined) {
      if (markdown.match !== undefined) matches.push(markdown.match);
      index = markdown.end;
      continue;
    }

    const bracketed = labelEnd !== -1 && textBlock[index] === "[" ? parseBracketedTargetAt(textBlock, index) : undefined;
    if (bracketed !== undefined) {
      matches.push(bracketed.match);
      index = bracketed.end;
      continue;
    }

    const autolink = textBlock[index] === "<" ? parseAutolinkAt(textBlock, index) : undefined;
    if (autolink !== undefined) {
      if (autolink.match !== undefined) matches.push(autolink.match);
      index = autolink.end;
      continue;
    }

    const bare = bareCandidateAt(textBlock, index, mask);
    if (bare !== undefined) {
      if (bare.match !== undefined) {
        matches.push(bare.match);
      }
      index = bare.end;
      continue;
    }
    index += 1;
  }
  return matches;
}

function normalizePath(path: string): string {
  const normalizedSeparators = path.replaceAll("\\", "/");
  const drive = /^[a-z]:/iu.exec(normalizedSeparators);
  const absolute = normalizedSeparators.startsWith("/") || drive !== null;
  const prefix = drive === null ? (normalizedSeparators.startsWith("/") ? "/" : "") : `${normalizedSeparators[0] ?? ""}${normalizedSeparators[1] ?? ":"}`;
  const body = drive === null ? normalizedSeparators : normalizedSeparators.slice(2);
  const segments = body.split("/").filter((segment) => segment !== "" && segment !== ".");
  const joined = segments.join("/");
  if (absolute) {
    if (prefix.endsWith(":")) return joined === "" ? `${prefix}/` : `${prefix}/${joined}`;
    return joined === "" ? "/" : `/${joined}`;
  }
  return joined;
}

function comparisonPath(path: string): string {
  return /^[a-z]:/u.test(path) ? `${(path[0] ?? "").toUpperCase()}${path.slice(1)}` : path;
}

export function canonicalSessionLinkTarget(raw: string): CanonicalSessionLinkTarget | undefined {
  if (URL_SCHEME_PATTERN.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
      const target = url.href;
      const path = target.split("#", 1)[0] ?? target;
      const fragment = url.hash.length > 0 ? url.hash.slice(1) : undefined;
      return {
        kind: "url",
        target,
        path,
        ...(fragment === undefined ? {} : { fragment }),
        identity: `url\u0000${path}`,
      };
    } catch {
      return undefined;
    }
  }

  if (FILE_SCHEME_PATTERN.test(raw)) {
    try {
      const url = new URL(raw.replace(/\\([#?])/gu, (_match, delimiter: string) => encodeURIComponent(delimiter)));
      if (url.protocol !== "file:" || (url.hostname !== "" && url.hostname.toLowerCase() !== "localhost") || url.username !== "" || url.password !== "" || url.port !== "") return undefined;
      const parts = splitFileTarget(raw);
      const usesDriveAuthority = /^file:\/\/[a-z]:[\\/]/iu.test(raw);
      const pathSource = usesDriveAuthority ? `/${parts.prefix.slice(7)}${parts.path}` : parts.path;
      if (!pathSource.startsWith("/")) return undefined;
      const path = normalizePath(pathSource.replace(/\\([#?])/gu, "$1"));
      const comparison = comparisonPath(path);
      const hashIndex = parts.suffix.indexOf("#");
      const fragment = hashIndex < 0 ? undefined : parts.suffix.slice(hashIndex + 1);
      return {
        kind: "file",
        target: raw,
        path,
        ...(fragment === undefined ? {} : { fragment }),
        identity: `file\u0000${comparison}`,
      };
    } catch {
      return undefined;
    }
  }

  if (UNSUPPORTED_SCHEME_PATTERN.test(raw) && !WINDOWS_PATH_PATTERN.test(raw)) return undefined;
  const parts = splitFileTarget(raw);
  const fragment = parts.suffix === "" ? undefined : parts.suffix.slice(1);
  const path = normalizePath(parts.path.replaceAll("\\#", "#"));
  if (path === "") return undefined;
  return {
    kind: "file",
    target: raw,
    path,
    ...(fragment === undefined ? {} : { fragment }),
    identity: `file\u0000${comparisonPath(path)}`,
  };
}
