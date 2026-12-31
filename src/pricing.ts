import { GrokError } from "./errors.ts";

/** US dollars per million tokens. */
export interface Rate {
  input: number;
  cachedInput: number;
  output: number;
}

export interface ModelPrice extends Rate {
  /** From this many prompt tokens, the whole request is billed at `rate`. */
  long?: { fromTokens: number; rate: Rate };
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  /** Every token billed as output, reasoning included. */
  outputTokens: number;
}

const LONG_PROMPT_TOKENS = 200_000;

/** List prices from https://docs.x.ai/developers/models, read on 2026-12-31. */
export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "grok-4.3": {
    input: 1.25,
    cachedInput: 0.2,
    output: 2.5,
    long: { fromTokens: LONG_PROMPT_TOKENS, rate: { input: 2.5, cachedInput: 0.4, output: 5 } },
  },
  "grok-4.7": {
    input: 2,
    cachedInput: 0.5,
    output: 6,
    long: { fromTokens: LONG_PROMPT_TOKENS, rate: { input: 4, cachedInput: 1, output: 12 } },
  },
};

export function priceOf(model: string, prices: Readonly<Record<string, ModelPrice>>): ModelPrice {
  const price = Object.hasOwn(prices, model) ? prices[model] : undefined;
  if (!price) throw new GrokError("config", `No price is known for "${model}". Add it with the \`prices\` option.`);
  return price;
}

export function costUsd(price: ModelPrice, usage: TokenUsage): number {
  const rate = price.long && usage.inputTokens >= price.long.fromTokens ? price.long.rate : price;
  const fresh = usage.inputTokens - usage.cachedInputTokens;
  return (fresh * rate.input + usage.cachedInputTokens * rate.cachedInput + usage.outputTokens * rate.output) / 1_000_000;
}

const BYTES_PER_TOKEN = 3;

/** A deliberately high guess: English averages about four bytes per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(new TextEncoder().encode(text).length / BYTES_PER_TOKEN);
}
