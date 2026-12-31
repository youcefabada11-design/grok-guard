import { GrokError } from "./errors.ts";

/** The parts of a Responses API reply that are used here. */
export interface GrokReply {
  status?: string;
  output?: { type: string; content?: { type: string; text?: string }[] }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    cost_in_usd_ticks?: number | null;
  };
}

export interface PostOptions {
  url: string;
  apiKey: string;
  body: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/** Thrown when xAI may have done the work, and billed for it, without the answer arriving. */
export class LostReplyError extends GrokError {}

const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 10_000;
const FIRST_RETRY_WAIT_MS = 500;
const MAX_ERROR_DETAIL = 300;

/** The connection was never made, so nothing was sent or billed. */
const NEVER_CONNECTED = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/** xAI turned the request away before doing any work, so it is safe to send again. */
const TURNED_AWAY = new Set([429, 503]);

function abortedError(): GrokError {
  return new GrokError("aborted", "The call was cancelled.");
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortedError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryWaitMs(retryAfter: string | null, attempt: number): number {
  const seconds = Number(retryAfter);
  return Math.min(seconds > 0 ? seconds * 1000 : FIRST_RETRY_WAIT_MS * 2 ** attempt, MAX_RETRY_WAIT_MS);
}

function assertSendableKey(key: string): void {
  if (!key) throw new GrokError("auth", "No xAI API key. Set XAI_API_KEY or pass `apiKey`.");
  // fetch() quotes a header it cannot send in its error message, which would put the key in the logs.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new GrokError("auth", "The xAI API key has a space or an unexpected character in it.");
}

async function httpError(response: Response, key: string): Promise<GrokError> {
  const detail = (await response.text().catch(() => "")).replaceAll(key, "[key]").slice(0, MAX_ERROR_DETAIL);
  const { status } = response;
  // xAI answers a wrong key with a 400.
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(detail))) {
    return new GrokError("auth", "xAI refused the request. Check the API key, and that the account has credits.");
  }
  const message = `xAI returned ${status}: ${detail}`;
  // Any other server error can come after the work was done.
  return status >= 500 && !TURNED_AWAY.has(status) ? new LostReplyError("failed", message) : new GrokError("failed", message);
}

function connectionError(err: unknown, callerSignal?: AbortSignal): LostReplyError {
  if (callerSignal?.aborted) return new LostReplyError("aborted", "The call was cancelled.");
  if (err instanceof Error && err.name === "TimeoutError") return new LostReplyError("timeout", "Grok took too long to answer.");
  return new LostReplyError("failed", "The connection to xAI was lost before the reply arrived.", { cause: err });
}

function neverConnected(err: unknown): boolean {
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === "string" && NEVER_CONNECTED.has(cause.code);
}

/**
 * Sends one request. It tries again only when xAI turned the request away or was never reached: sending again after a
 * lost reply could pay twice for the same answer.
 */
export async function post(options: PostOptions): Promise<GrokReply> {
  const { url, body, timeoutMs, signal } = options;
  const key = options.apiKey.trim();
  assertSendableKey(key);

  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortedError();
    const timeout = AbortSignal.timeout(timeoutMs);
    let retryAfter: string | null = null;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.ok) {
        const reply: unknown = await response.json();
        if (typeof reply !== "object" || reply === null) throw new LostReplyError("failed", "xAI sent a reply that could not be read.");
        return reply;
      }
      const error = await httpError(response, key);
      if (!TURNED_AWAY.has(response.status) || attempt >= MAX_RETRIES) throw error;
      retryAfter = response.headers.get("retry-after");
    } catch (err) {
      if (err instanceof GrokError) throw err;
      if (!neverConnected(err)) throw connectionError(err, signal);
      if (attempt >= MAX_RETRIES) throw new GrokError("failed", "xAI could not be reached.", { cause: err });
    }
    await wait(retryWaitMs(retryAfter, attempt), signal);
  }
}
