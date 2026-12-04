import { normalizeContext, type Api, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";

const SESSION_NAME_TIMEOUT_MS = 10_000;
const SESSION_NAME_MAX_INPUT_CHARS = 4_000;
export const DEFAULT_SESSION_NAME_MAX_LENGTH = 60;
const FALLBACK_SESSION_NAME_MAX_WORDS = 6;
const RELAY_HANDOFF_FIRST_LINE = /^Relay\s+"([^"\n]+)"\s+leg\s+(\d+)\s+begins now\.?\s*(?:\n|$)/;

/**
 * Default title instruction. It names the request's own language so a
 * non-English workspace gets titles it can scan in the words it wrote, while an
 * English workspace keeps English titles.
 */
export const DEFAULT_SESSION_NAME_PROMPT =
  "Generate a concise title for a coding-agent chat session. Write the title in the language of the request.";
/**
 * Appended to every instruction, including a configured one: titles are stored
 * and displayed verbatim, so the model is asked to return a single bare title.
 */
const SESSION_NAME_OUTPUT_CONTRACT =
  "Return only the title, with no quotes or punctuation wrapper.";

export interface SessionNameOptions {
  /** Replaces the built-in title instruction; the output contract still applies. */
  prompt?: string;
  /** Maximum accepted title length in Unicode code points. */
  maxLength?: number;
}

export function deterministicSessionName(firstMessage: unknown): string | undefined {
  if (typeof firstMessage !== "string") return undefined;

  return relayHandoffSessionName(firstMessage.trimStart());
}

export type SessionNameGeneration =
  | { ok: true; title: string }
  | {
      ok: false;
      reason:
        | "stream-error"
        | "no-completion"
        | "incomplete-stop"
        | "non-text-content"
        | "empty"
        | "unusable";
    };

export async function generateShortSessionName<TApi extends Api>(
  streamFn: StreamFn,
  model: Model<TApi>,
  firstMessage: string,
  options: SessionNameOptions = {},
): Promise<SessionNameGeneration> {
  const maxLength = resolveMaxLength(options.maxLength);
  const context = {
    systemPrompt: `${options.prompt ?? DEFAULT_SESSION_NAME_PROMPT}\n${SESSION_NAME_OUTPUT_CONTRACT}`,
    messages: [{
      role: "user" as const,
      content: `Create a short title for this request:\n\n${truncateInput(firstMessage)}`,
      timestamp: Date.now(),
    }],
  };
  const stream = await streamFn(model, normalizeContext(context), {
    maxTokens: 256,
    signal: AbortSignal.timeout(SESSION_NAME_TIMEOUT_MS),
  });

  let finalMessage: AssistantMessage | undefined;
  for await (const event of stream) {
    if (event.type === "error") return { ok: false, reason: "stream-error" };
    if (event.type === "done") finalMessage = event.message;
  }
  if (finalMessage === undefined) return { ok: false, reason: "no-completion" };
  if (finalMessage.stopReason !== "stop") return { ok: false, reason: "incomplete-stop" };
  if (finalMessage.content.some((block) => block.type !== "text" && block.type !== "thinking")) {
    return { ok: false, reason: "non-text-content" };
  }
  const normalized = normalizeSessionName(textFromAssistant(finalMessage));
  if (normalized === undefined) return { ok: false, reason: "empty" };
  if (!isUsableSessionTitle(normalized)) return { ok: false, reason: "unusable" };
  return { ok: true, title: shortenSessionName(normalized, maxLength) };
}

export function fallbackSessionName(
  firstMessage: unknown,
  maxLength?: number,
): string | undefined {
  if (typeof firstMessage !== "string") return undefined;
  let request = firstMessage
    .replace(/<skill name="[^"]+" location="[^"]+">[\s\S]*?<\/skill>/g, "")
    .replace(/```[\s\S]*?```/g, " ")
    .trimStart()
    .replace(/^(?:PM|Project manager)\s*:\s*/i, "")
    .trimStart();
  const leadingMetadata = /^(?:Model tier|Role)\s*:[^\r\n]*(?:\r?\n|$)/i;
  while (leadingMetadata.test(request)) {
    request = request.replace(leadingMetadata, "").trimStart();
  }
  request = request.replace(/^You\s+are\s+(?:the|an|a)\b\s*/i, "");
  const words = request
    .replace(/[`*_#[\](){}<>]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  // A whitespace word budget cannot bound an unspaced script, so a single-token
  // request (Chinese, Japanese, Thai, ...) is cut at its first clause instead of
  // keeping the whole paragraph up to the display cap.
  const fallback = words.length > 1
    ? words.slice(0, FALLBACK_SESSION_NAME_MAX_WORDS).join(" ")
    : firstClause(words[0] ?? "");
  return cleanSessionName(fallback, maxLength);
}

export function normalizeSessionName(value: string): string | undefined {
  const title = (value.split("\n", 1)[0] ?? "")
    .replace(/^\s*(title|session title)\s*:\s*/i, "")
    .replace(/^\s*["'`]+|["'`.。，、；：！？…]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return title === "" ? undefined : title;
}

export function isUsableSessionTitle(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return false;
  const words = trimmed.split(/\s+/);
  if (words.length > 8) return false;
  if (/\b(?:no quotes|punctuation wrapper|2-6 words?|the user wants|we need|need to (?:produce|infer|craft))\b/i.test(value)) {
    return false;
  }
  const lastWord = (words.at(-1) ?? "").replace(/[.,!?;:]+$/g, "");
  return !/^(?:and|or|for|the|a|an|to|with|of|in|on|by)$/i.test(lastWord);
}

export function shortenSessionName(
  value: string,
  maxLength: number = DEFAULT_SESSION_NAME_MAX_LENGTH,
): string {
  const limit = resolveMaxLength(maxLength);
  const points = Array.from(value);
  if (points.length <= limit) return value;
  let cut = limit;
  for (let index = limit; index > 0; index -= 1) {
    if (/\s/u.test(points[index] ?? "")) {
      cut = index;
      break;
    }
  }
  return points.slice(0, cut).join("").trimEnd();
}

export function cleanSessionName(
  value: string,
  maxLength: number = DEFAULT_SESSION_NAME_MAX_LENGTH,
): string | undefined {
  const normalized = normalizeSessionName(value);
  return normalized === undefined ? undefined : shortenSessionName(normalized, maxLength);
}

/** Guards the display cap against a caller passing 0, NaN, or a negative value. */
function resolveMaxLength(value: number | undefined): number {
  return value !== undefined && Number.isInteger(value) && value >= 1
    ? value
    : DEFAULT_SESSION_NAME_MAX_LENGTH;
}

/**
 * The leading clause of unspaced text, cut at a CJK clause mark so a fallback
 * name ends at a natural break instead of at the display cap. Scripts without
 * such marks keep the whole token and are shortened by the display cap.
 */
function firstClause(value: string): string {
  const match = /[。，、；：！？…]/u.exec(value);
  return match !== null && match.index > 0 ? value.slice(0, match.index) : value;
}

function relayHandoffSessionName(firstMessage: string): string | undefined {
  const match = RELAY_HANDOFF_FIRST_LINE.exec(firstMessage);
  if (match === null) return undefined;

  const relayName = match[1]?.replace(/\s+/g, " ").trim();
  const legNumber = match[2];
  if (relayName === undefined || relayName === "" || legNumber === undefined) return undefined;

  const formatted = formatRelaySessionName(relayName, legNumber);
  return formatted === undefined ? undefined : cleanSessionName(formatted);
}

function formatRelaySessionName(relayName: string, legNumber: string): string | undefined {
  const prefix = "Relay ";
  const suffix = ` leg ${legNumber}`;
  const maxRelayNameLength =
    DEFAULT_SESSION_NAME_MAX_LENGTH - Array.from(prefix).length - Array.from(suffix).length;
  if (maxRelayNameLength < 1) return undefined;

  const displayedRelayName = truncateRelayName(relayName, maxRelayNameLength);
  return `${prefix}${displayedRelayName}${suffix}`;
}

function truncateRelayName(relayName: string, maxLength: number): string {
  const points = Array.from(relayName);
  if (points.length <= maxLength) return relayName;
  const prefix = points.slice(0, maxLength).join("");
  const truncated = prefix.replace(/[\s._-]+$/g, "").trim();
  return truncated === "" ? prefix.trim() : truncated;
}

function textFromAssistant(message: AssistantMessage): string {
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

function truncateInput(value: string): string {
  return value.length <= SESSION_NAME_MAX_INPUT_CHARS ? value : `${value.slice(0, SESSION_NAME_MAX_INPUT_CHARS)}…`;
}
