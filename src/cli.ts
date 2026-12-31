#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { askSources, type AskResult, type Source } from "./ask.ts";
import { createBudget } from "./budget.ts";
import { GrokError } from "./errors.ts";
import { createGrok } from "./grok.ts";

const HELP = `Ask Grok a question about text files. Every quote is checked against the file.

Usage: grok-guard "<question>" <file...> [options]

  --limit <usd>    Most to spend on this question (default 0.10)
  --model <id>     Model to use (default grok-4.3)
  --json           Print the full result as JSON
  -h, --help       Show this help

The API key is read from XAI_API_KEY. The files are sent to xAI.

Exit codes: 0 answered and every quote found, 1 error, 2 not answered or a quote was not found.`;

const EXIT = { ok: 0, error: 1, ungrounded: 2 } as const;

function format(result: AskResult): string {
  const lines = [result.answer ?? "The files do not answer this question.", ""];
  for (const quote of result.quotes) lines.push(`  ${quote.source}:${quote.line}  "${quote.text.replace(/\s+/g, " ")}"`);
  for (const quote of result.missingQuotes) lines.push(`  NOT FOUND in ${quote.source}  "${quote.text}"`);
  if (result.answer !== null && result.quotes.length + result.missingQuotes.length === 0) lines.push("  No quote was given for this answer.");
  const isEstimate = result.calls.some((call) => call.isEstimate);
  lines.push("", `Cost: $${result.costUsd.toFixed(4)}${isEstimate ? " (estimated)" : ""}`);
  return lines.join("\n");
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      limit: { type: "string", default: "0.10" },
      model: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return EXIT.ok;
  }
  const [question, ...files] = positionals;
  if (!question || files.length === 0) {
    console.error(HELP);
    return EXIT.error;
  }
  const limitUsd = Number(values.limit);
  if (!(limitUsd > 0)) throw new GrokError("config", "--limit must be an amount above zero, such as 0.10.");

  const sources: Source[] = await Promise.all(files.map(async (name) => ({ name, text: await readFile(name, "utf8") })));
  const baseUrl = process.env.XAI_BASE_URL;
  const grok = createGrok({
    apiKey: process.env.XAI_API_KEY,
    budget: createBudget({ limitUsd }),
    ...(values.model ? { model: values.model } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  });
  const result = await askSources(grok, { question, sources });
  console.log(values.json ? JSON.stringify(result, null, 2) : format(result));
  return result.isGrounded ? EXIT.ok : EXIT.ungrounded;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = EXIT.error;
  },
);
