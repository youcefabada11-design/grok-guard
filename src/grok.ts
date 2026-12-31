import { z } from "zod";
import type { Budget } from "./budget.ts";
import { GrokError } from "./errors.ts";
import { LostReplyError, post, type GrokReply } from "./http.ts";
import { parseJsonReply } from "./json.ts";
import { PRICES, costUsd, estimateTokens, priceOf, type ModelPrice, type TokenUsage } from "./pricing.ts";

export type Effort = "low" | "medium" | "high" | "xhigh";

export interface CallRecord extends TokenUsage {
  model: string;
  costUsd: number;
  /** True when xAI sent no usable figure, so `costUsd` is the amount that was reserved. */
  isEstimate: boolean;
}

export interface GrokOptions {
  apiKey: string | undefined;
  /** Checked before every call. Without one there is no limit. */
  budget?: Budget;
  /** Default: "grok-4.3". */
  model?: string;
  /** Default: "low". */
  effort?: Effort;
  /** Prices for models this version does not know, or to correct one. */
  prices?: Record<string, ModelPrice>;
  /** Default: two minutes. */
  timeoutMs?: number;
  /** Called after every billed request, retries included. */
  onCall?: (record: CallRecord) => void;
  /** Default: "https://api.grok.com/v1". */
  baseUrl?: string;
}

export interface JsonOptions<S extends z.ZodType> {
  schema: S;
  prompt: string;
  system?: string;
  model?: string;
  effort?: Effort;
  /** Limits the visible reply. xAI does not count reasoning tokens towards it. Default: 4,000. */
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface JsonResult<T> {
  data: T;
  /** What this result cost, including a first reply that had to be asked for again. */
  costUsd: number;
  calls: CallRecord[];
}

export interface Grok {
  /** One reply that matches the schema. A reply that does not is asked for once more, with the problems listed. */
  json<S extends z.ZodType>(options: JsonOptions<S>): Promise<JsonResult<z.output<S>>>;
}

const DEFAULT_BASE_URL = "https://api.grok.com/v1";
const DEFAULT_MODEL = "grok-4.3";
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 4_000;
const MAX_ATTEMPTS = 2;
const MAX_ISSUES_REPORTED = 6;
const TICKS_PER_USD = 10_000_000_000;

/** Room left for reasoning when reserving money. These are guesses: xAI has no setting that caps reasoning. */
const REASONING_ALLOWANCE: Record<Effort, number> = { low: 2_000, medium: 8_000, high: 20_000, xhigh: 40_000 };

interface Request {
  body: string;
  model: string;
  price: ModelPrice;
  estimateUsd: number;
}

function toJsonSchema(schema: z.ZodType): object {
  const { $schema: _, ...json } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  return json;
}

function textOf(reply: GrokReply): string {
  return (reply.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .map((part) => (part.type === "output_text" ? (part.text ?? "") : ""))
    .join("");
}

function recordOf(reply: GrokReply, request: Request): CallRecord {
  const { model, price, estimateUsd } = request;
  const usage = reply.usage;
  const inputTokens = usage?.input_tokens ?? 0;
  const tokens: TokenUsage = {
    inputTokens,
    cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
    // xAI's docs show reasoning inside output_tokens in one place and outside it in another. The total has it either way.
    outputTokens: Math.max(usage?.output_tokens ?? 0, (usage?.total_tokens ?? 0) - inputTokens),
  };
  if (typeof usage?.cost_in_usd_ticks === "number") {
    return { model, ...tokens, costUsd: usage.cost_in_usd_ticks / TICKS_PER_USD, isEstimate: false };
  }
  if (usage?.input_tokens === undefined) return { model, ...tokens, costUsd: estimateUsd, isEstimate: true };
  return { model, ...tokens, costUsd: costUsd(price, tokens), isEstimate: false };
}

function describeIssues(raw: unknown, error: z.ZodError | undefined): string {
  if (raw === undefined || !error) return "the reply was not JSON";
  return error.issues
    .slice(0, MAX_ISSUES_REPORTED)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/** The reply is already paid for, so a broken logger or budget store is reported instead of losing it. */
async function runHook(name: string, hook: () => unknown): Promise<void> {
  try {
    await hook();
  } catch (err) {
    console.error(`[grok-guard] ${name} failed`, err);
  }
}

export function createGrok(options: GrokOptions): Grok {
  const prices = { ...PRICES, ...options.prices };
  const url = `${(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "")}/responses`;

  function buildRequest(call: JsonOptions<z.ZodType>, feedback: string): Request {
    const model = call.model ?? options.model ?? DEFAULT_MODEL;
    const effort = call.effort ?? options.effort ?? "low";
    const maxOutputTokens = call.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const price = priceOf(model, prices);
    const body = JSON.stringify({
      model,
      ...(call.system ? { instructions: call.system } : {}),
      input: [{ role: "user", content: feedback ? `${call.prompt}\n\n${feedback}` : call.prompt }],
      text: { format: { type: "json_schema", name: "reply", schema: toJsonSchema(call.schema) } },
      reasoning: { effort },
      max_output_tokens: maxOutputTokens,
      store: false,
    });
    const estimateUsd = costUsd(price, {
      inputTokens: estimateTokens(body),
      cachedInputTokens: 0,
      outputTokens: maxOutputTokens + REASONING_ALLOWANCE[effort],
    });
    return { body, model, price, estimateUsd };
  }

  /** Sends one request with its cost reserved first and settled after, however it ends. */
  async function send(request: Request, signal?: AbortSignal): Promise<{ reply: GrokReply; record: CallRecord }> {
    const { body, model, estimateUsd } = request;
    const reservation = await options.budget?.reserve(estimateUsd);
    let reply: GrokReply;
    try {
      reply = await post({ url, apiKey: options.apiKey ?? "", body, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal });
    } catch (err) {
      const mayBeBilled = err instanceof LostReplyError;
      await runHook("settle", () => reservation?.settle(mayBeBilled ? estimateUsd : 0));
      if (mayBeBilled) {
        const record = { model, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: estimateUsd, isEstimate: true };
        await runHook("onCall", () => options.onCall?.(record));
      }
      throw err;
    }
    const record = recordOf(reply, request);
    await runHook("settle", () => reservation?.settle(record.costUsd));
    await runHook("onCall", () => options.onCall?.(record));
    return { reply, record };
  }

  return {
    async json(call) {
      const calls: CallRecord[] = [];
      let feedback = "";
      let issues = "";
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const { reply, record } = await send(buildRequest(call, feedback), call.signal);
        calls.push(record);
        if (reply.status === "failed") throw new GrokError("failed", "xAI could not produce a reply.");
        const raw = parseJsonReply(textOf(reply));
        const parsed = await call.schema.safeParseAsync(raw);
        if (raw !== undefined && parsed.success) return { data: parsed.data, costUsd: calls.reduce((sum, c) => sum + c.costUsd, 0), calls };
        // Asking again would be cut off at the same place.
        if (reply.status === "incomplete") {
          throw new GrokError("truncated", "The reply was cut off before it was complete. Raise maxOutputTokens or ask for less.");
        }
        issues = describeIssues(raw, parsed.error);
        feedback = `Your previous reply did not match the required format (${issues}). Reply again with these problems fixed.`;
      }
      throw new GrokError("invalid_output", `Grok's reply did not match the schema after ${MAX_ATTEMPTS} attempts (${issues}).`);
    },
  };
}
