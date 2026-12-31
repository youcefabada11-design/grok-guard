# grok-guard

Three things an app needs before it can put [Grok](https://docs.x.ai) in front of users:

- **Typed replies.** Pass a Zod schema, get data that matches it or a clear error.
- **A spending limit checked before each call.** Money is reserved before a request is sent, so calls running at the same time can't all spend the same last cent.
- **Quotes that are really there.** Grok cites your documents, and code checks that every quote is in the text, word for word.

TypeScript, Node 20.3 or later, no dependencies besides Zod 4. Unofficial: not made or endorsed by xAI.

> **Status: 0.1, early.** Tested against a local stand-in for the xAI API. Not yet run against the live API.

## Install

Not on npm yet. From source:

```sh
git clone https://github.com/youcefabada11-design/grok-guard.git
cd grok-guard && npm install && npm run build
```

## Ask your files, from the terminal

```sh
export XAI_API_KEY=...
node dist/cli.js "Can I keep a cat?" lease.txt --limit 0.05
```

The output looks like this:

```
No, the lease does not allow pets.

  lease.txt:2  "Pets are not allowed."

Cost: $0.0020
```

It exits with 0 when every quote was found and 2 when one was not, so scripts can rely on it. It reads text files, and their contents are sent to xAI.

## Typed replies with a limit

```ts
import { z } from "zod";
import { createBudget, createGrok } from "grok-guard";

const budget = createBudget({ limitUsd: 5 });
const grok = createGrok({ apiKey: process.env.XAI_API_KEY, budget });

const { data, costUsd } = await grok.json({
  schema: z.object({ vendor: z.string(), total: z.number() }),
  prompt: "Invoice from Northwind Paper, 41.50 euros in total.",
});
```

A reply that doesn't match the schema is asked for once more with the problems listed. Both calls count towards `costUsd` and the limit.

## Answers with checked quotes

```ts
import { askSources } from "grok-guard";

const result = await askSources(grok, {
  question: "Can I keep a cat?",
  sources: [{ name: "lease.txt", text: leaseText }],
});

result.answer;        // null when the sources don't say
result.quotes;        // [{ source: "lease.txt", line: 2, text: "Pets are not allowed.", start, end }]
result.missingQuotes; // quotes that are not in the source Grok named
result.isGrounded;    // an answer, at least one quote, and none missing
```

`locateQuote(quote, text)` does the check on its own and works with any model. Case, spacing, curly quotes, dashes and ligatures may differ. Words and numbers may not, and a quote can't start or end in the middle of one: "5 mg per day" is not found in "15 mg per day" or "2.5 mg per day", nor "refundable deposit" in "non-refundable deposit".

## What it does not promise

- **A found quote is not a proven answer.** The check shows that the passage exists. It does not show that the answer follows from it, or that nothing important sits next to it.
- **The limit can be passed by the calls already running.** Each reservation covers the prompt, `maxOutputTokens` and an allowance for reasoning, and all three use estimates. xAI has no setting that caps reasoning, so a call that thinks for unusually long can cost more than was reserved. Once that is settled, new calls stop. For a hard stop, also limit the credits on your xAI account.
- **`createBudget` lives in one process.** To share a limit between servers, or keep it through a restart, implement the two-method `Budget` interface over your database. If `settle` or `onCall` throws, the error goes to `console.error` and you still get the reply.

## How money is counted

| What happens | What is counted |
|---|---|
| xAI replies | The cost xAI reports, or list price if it reports none |
| xAI turns the request away (429 or 503) | Nothing. Tried up to three times |
| xAI can't be reached | Nothing. Tried up to three times |
| Timeout, cancelled, dropped after sending, or another 5xx | The full reservation, since xAI may still bill it. Not sent again |

List prices for `grok-4.3` (the default) and `grok-4.7` are built in, including the higher rate from 200,000 prompt tokens. Use the `prices` option for other models. `onCall` receives a record of every billed request, for logging.

## Errors

Everything thrown on purpose is a `GrokError` with a `code`: `auth`, `budget`, `config`, `timeout`, `aborted`, `truncated`, `invalid_output` or `failed`. The API key is never part of a message.

## Develop

Needs Node 24.

```sh
npm test
npm run typecheck
```

Grew out of the AI layer of [Cram.ai](https://cramai.study), a study planner. MIT licensed.
