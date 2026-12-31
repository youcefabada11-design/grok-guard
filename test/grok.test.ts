import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { z } from "zod";
import { createBudget, createGrok, type CallRecord } from "../src/index.ts";
import { fails, fakeXai, says } from "./fake-xai.ts";

const schema = z.object({ city: z.string(), note: z.string().optional() });
const call = { schema, prompt: "Capital of France?" };
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("returns typed data and the cost xAI reports", async () => {
  await using xai = await fakeXai(says({ city: "Paris" }));
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });

  const result = await grok.json({ ...call, system: "Be brief." });

  assert.equal(result.data.city, "Paris");
  near(result.costUsd, 0.002);
  const { authorization, body } = xai.received[0]!;
  assert.equal(authorization, "Bearer k");
  assert.equal(body.store, false);
  assert.equal(body.instructions, "Be brief.");
  assert.equal(body.text.format.type, "json_schema");
  assert.deepEqual(body.text.format.schema.required, ["city"]);
});

test("reads JSON wrapped in a fence or a sentence", async () => {
  await using xai = await fakeXai(says('```json\n{"city":"Paris"}\n```'), says('Here: {"city":"Lyon"} Done.'));
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });

  assert.equal((await grok.json(call)).data.city, "Paris");
  assert.equal((await grok.json(call)).data.city, "Lyon");
});

test("asks again once with the problem named, and counts both calls", async () => {
  await using xai = await fakeXai(says({ city: 5 }), says({ city: "Paris" }));
  const budget = createBudget({ limitUsd: 1 });
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget });

  const result = await grok.json(call);

  assert.equal(result.calls.length, 2);
  near(result.costUsd, 0.004);
  near(budget.spentUsd, 0.004);
  assert.match(xai.received[1]!.body.input[0].content, /city: /);
});

test("gives up after a second bad reply", async () => {
  await using xai = await fakeXai(says("no idea"));
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });

  await assert.rejects(grok.json(call), { code: "invalid_output" });
  assert.equal(xai.received.length, 2);
});

test("does not ask again when the reply was cut off", async () => {
  await using xai = await fakeXai(says('{"city":"Par', { status: "incomplete" }));
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });

  await assert.rejects(grok.json(call), { code: "truncated" });
  assert.equal(xai.received.length, 1);
});

test("sends nothing when the call could pass the limit", async () => {
  await using xai = await fakeXai(says({ city: "Paris" }));
  const budget = createBudget({ limitUsd: 0.001 });
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget });

  await assert.rejects(grok.json(call), { code: "budget" });
  assert.equal(xai.received.length, 0);
  assert.equal(budget.reservedUsd, 0);
});

test("calls made at the same time cannot share the same money", async () => {
  await using xai = await fakeXai(says({ city: "Paris" }));
  // One call reserves about $0.016, so only one of these fits.
  const budget = createBudget({ limitUsd: 0.02 });
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget });

  const results = await Promise.allSettled([grok.json(call), grok.json(call), grok.json(call)]);

  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(xai.received.length, 1);
});

test("tries again when xAI is busy, and frees the money when it never answers", async () => {
  const quick = { "retry-after": "0.01" };
  await using xai = await fakeXai(fails(429, "", quick), fails(503, "", quick), says({ city: "Paris" }));
  assert.equal((await createGrok({ apiKey: "k", baseUrl: xai.baseUrl }).json(call)).data.city, "Paris");

  await using busy = await fakeXai(fails(503, "overloaded", quick));
  const budget = createBudget({ limitUsd: 1 });
  await assert.rejects(createGrok({ apiKey: "k", baseUrl: busy.baseUrl, budget }).json(call), { code: "failed", message: /503: overloaded/ });
  assert.equal(busy.received.length, 3);
  assert.equal(budget.remainingUsd, 1);
});

test("counts a timed out call as spent and does not send it again", async () => {
  await using xai = await fakeXai(() => {});
  const budget = createBudget({ limitUsd: 1 });
  const records: CallRecord[] = [];
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget, timeoutMs: 100, onCall: (r) => records.push(r) });

  await assert.rejects(grok.json(call), { code: "timeout" });
  assert.equal(xai.received.length, 1);
  assert.ok(budget.spentUsd > 0);
  assert.equal(budget.reservedUsd, 0);
  assert.equal(records[0]?.isEstimate, true);
});

test("counts a dropped connection as spent and does not send it again", async () => {
  await using xai = await fakeXai((res) => void res.destroy());
  const budget = createBudget({ limitUsd: 1 });

  await assert.rejects(createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget }).json(call), { code: "failed" });
  assert.equal(xai.received.length, 1);
  assert.ok(budget.spentUsd > 0);
});

test("charges nothing when xAI cannot be reached", async () => {
  const gone = await fakeXai(says({}));
  await gone[Symbol.asyncDispose]();
  const budget = createBudget({ limitUsd: 1 });

  await assert.rejects(createGrok({ apiKey: "k", baseUrl: gone.baseUrl, budget }).json(call), { message: /could not be reached/ });
  assert.equal(budget.remainingUsd, 1);
});

test("can be cancelled before, during and between requests", async () => {
  await using xai = await fakeXai(() => {});
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });
  await assert.rejects(grok.json({ ...call, signal: AbortSignal.abort() }), { code: "aborted" });
  assert.equal(xai.received.length, 0);
  await assert.rejects(grok.json({ ...call, signal: AbortSignal.timeout(100) }), { code: "aborted" });

  await using busy = await fakeXai(fails(429, "", { "retry-after": "9" }));
  const budget = createBudget({ limitUsd: 1 });
  const waiting = createGrok({ apiKey: "k", baseUrl: busy.baseUrl, budget });
  await assert.rejects(waiting.json({ ...call, signal: AbortSignal.timeout(300) }), { code: "aborted" });
  assert.equal(budget.remainingUsd, 1);
});

test("never puts the key in an error", async () => {
  await using xai = await fakeXai(fails(400, '{"error":"Incorrect API key provided: secret-key"}'));
  for (const apiKey of ["secret-key", "secret\nkey", "", undefined]) {
    await assert.rejects(createGrok({ apiKey, baseUrl: xai.baseUrl }).json(call), (err: any) => {
      assert.equal(err.code, "auth");
      assert.doesNotMatch(`${err.message}${err.stack}${err.cause}`, /secret/);
      return true;
    });
  }
  assert.equal(xai.received.length, 1);
});

test("works the cost out from list prices when xAI sends no figure, and from the reservation without usage", async () => {
  await using xai = await fakeXai(
    says({ city: "Paris" }, { usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 100, total_tokens: 1300 } }),
    says({ city: "Paris" }, { usage: undefined }),
  );
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });

  near((await grok.json(call)).costUsd, (600 * 1.25 + 400 * 0.2 + 300 * 2.5) / 1e6);
  const unknown = await grok.json(call);
  assert.equal(unknown.calls[0]?.isEstimate, true);
  assert.ok(unknown.costUsd > 0);
});

test("needs a price for a model it does not know", async () => {
  await using xai = await fakeXai(says({ city: "Paris" }));
  const prices = { "grok-next": { input: 1, cachedInput: 1, output: 1 } };

  await assert.rejects(createGrok({ apiKey: "k", baseUrl: xai.baseUrl, model: "grok-next" }).json(call), { code: "config" });
  await createGrok({ apiKey: "k", baseUrl: xai.baseUrl, model: "grok-next", prices }).json(call);
  assert.equal(xai.received[0]!.body.model, "grok-next");
});

test("sends to xAI's documented address by default", async () => {
  const fetching = mock.method(globalThis, "fetch", async () => Response.json({ output: [] }));
  try {
    await assert.rejects(createGrok({ apiKey: "k" }).json(call));
    assert.equal(fetching.mock.calls[0]?.arguments[0], "https://api.grok.com/v1/responses");
  } finally {
    fetching.mock.restore();
  }
});

test("counts a gateway error as spent, since the work may have been done", async () => {
  await using xai = await fakeXai(fails(504), says({ city: "Paris" }));
  const budget = createBudget({ limitUsd: 1 });

  await assert.rejects(createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget }).json(call), { code: "failed", message: /504/ });
  assert.equal(xai.received.length, 1);
  assert.ok(budget.spentUsd > 0);
});

test("a broken logger or budget store does not lose a paid reply", async () => {
  await using xai = await fakeXai(says({ city: "Paris" }), fails(504));
  const logged = mock.method(console, "error", () => {});
  try {
    const grok = createGrok({
      apiKey: "k",
      baseUrl: xai.baseUrl,
      budget: { reserve: () => ({ settle: () => Promise.reject(new Error("database down")) }) },
      onCall: () => {
        throw new Error("logger down");
      },
    });
    assert.equal((await grok.json(call)).data.city, "Paris");
    await assert.rejects(grok.json(call), { message: /504/ });
    assert.equal(logged.mock.callCount(), 4);
  } finally {
    logged.mock.restore();
  }
});

test("settles the reservation when the reply is not an object", async () => {
  await using xai = await fakeXai((res) => void res.end("null"));
  const budget = createBudget({ limitUsd: 1 });

  await assert.rejects(createGrok({ apiKey: "k", baseUrl: xai.baseUrl, budget }).json(call), { code: "failed" });
  assert.equal(budget.reservedUsd, 0);
  assert.ok(budget.spentUsd > 0);
});

test("a null cost falls back to list prices", async () => {
  await using xai = await fakeXai(says({ city: "Paris" }, { usage: { input_tokens: 1000, output_tokens: 0, cost_in_usd_ticks: null } }));
  near((await createGrok({ apiKey: "k", baseUrl: xai.baseUrl }).json(call)).costUsd, 0.00125);
});

test("does not ask again when xAI says the reply failed", async () => {
  await using xai = await fakeXai(says("", { status: "failed" }));
  await assert.rejects(createGrok({ apiKey: "k", baseUrl: xai.baseUrl }).json(call), { code: "failed" });
  assert.equal(xai.received.length, 1);
});

test("a reply that is not JSON never passes, even with an optional schema", async () => {
  await using xai = await fakeXai(says("no idea"));
  const grok = createGrok({ apiKey: "k", baseUrl: xai.baseUrl });
  await assert.rejects(grok.json({ schema: z.string().optional(), prompt: "?" }), { code: "invalid_output" });
});

test("removes the key when an error repeats it", async () => {
  await using xai = await fakeXai(fails(422, `${"x".repeat(290)} Bearer secret-key`));
  await assert.rejects(createGrok({ apiKey: "secret-key", baseUrl: xai.baseUrl }).json(call), (err: any) => {
    assert.match(err.message, /422/);
    assert.doesNotMatch(err.message, /secret/);
    return true;
  });
});
