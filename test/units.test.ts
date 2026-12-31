import assert from "node:assert/strict";
import { test } from "node:test";
import { PRICES, createBudget, locateQuote } from "../src/index.ts";
import { costUsd } from "../src/pricing.ts";

test("bills the whole request at the higher rate from 200k prompt tokens", () => {
  const usage = { cachedInputTokens: 0, outputTokens: 0 };
  assert.equal(costUsd(PRICES["grok-4.7"]!, { ...usage, inputTokens: 199_999 }), 0.399998);
  assert.equal(costUsd(PRICES["grok-4.7"]!, { ...usage, inputTokens: 200_000 }), 0.8);
});

test("a budget settles each reservation once", () => {
  const budget = createBudget({ limitUsd: 1, spentUsd: 0.25 });
  const held = budget.reserve(0.5);
  assert.ok(!(held instanceof Promise));
  assert.equal(budget.remainingUsd, 0.25);
  assert.throws(() => budget.reserve(0.3), { code: "budget" });
  held.settle(0.25);
  held.settle(0.25);
  assert.equal(budget.spentUsd, 0.5);
  assert.equal(budget.remainingUsd, 0.5);
});

test("a budget refuses amounts that are not numbers", () => {
  assert.throws(() => createBudget({ limitUsd: NaN }), { code: "config" });
  assert.throws(() => createBudget({ limitUsd: 1 }).reserve(NaN), { code: "budget" });
});

const TEXT = "Dosage\r\nAdults take “no more” than 15 mg\n   per day – with ﬁltered water.\nDo not take it with café crème.";

test("finds a quote despite case, spacing and typography, and says where", () => {
  const at = locateQuote('adults take "no more" than 15 mg per day - with filtered water', TEXT);
  assert.equal(at?.line, 2);
  assert.equal(TEXT.slice(at!.start, at!.end), "Adults take “no more” than 15 mg\n   per day – with ﬁltered water");
  assert.equal(locateQuote("cafe\u0301 cre\u0300me", TEXT)?.line, 4);
});

for (const [why, quote, text] of [
  ["a dropped word", "Do take it with café crème", TEXT],
  ["a changed number", "Adults take “no more” than 50 mg", TEXT],
  ["the end of a longer number", "5 mg per day", "Take 15 mg per day"],
  ["the end of a decimal", "5 mg per day", "Take 2.5 mg per day"],
  ["the start of a decimal", "take up to 2", "take up to 2.5 mg"],
  ["a lost minus sign", "5 degrees C", "Store at -5 degrees C"],
  ["the start of a longer word", "the patient is well", "the patient is wellington"],
  ["part of a hyphenated word", "refundable deposit of 500", "A non-refundable deposit of 500 is due."],
  ["the start of a contraction", "The tenant can", "The tenant can't keep a cat."],
  ["the start of a contraction with a curly apostrophe", "The tenant can", "The tenant can’t keep a cat."],
  ["a decimal without its point", "5 mg per day", "Take .5 mg per day"],
  ["part of a fraction", "2 tablet daily", "Take 1/2 tablet daily"],
  ["the end of a spaced number", "000 euros in total", "Pay 1 000 euros in total"],
  ["the start of a spaced number", "The total is 1", "The total is 1 000 euros"],
  ["part of a time", "Quiet hours start at 22", "Quiet hours start at 22:30."],
  ["the end of a range", "15 mg per day", "Take 10–15 mg per day"],
  ["a number without its comparison sign", "5 mg per day", "Take <5 mg per day"],
  ["a decimal cut after its point", "take up to 2.", "take up to 2.5 mg"],
  ["part of a Korean word", "가능합니다 환불", "불가능합니다 환불"],
  ["part of a Hindi word", "मान्य है यह", "अमान्य है यह"],
  ["joined passages", "Adults take ... per day", TEXT],
  ["a quote too short to prove anything", "15 mg", TEXT],
] as const) {
  test(`does not accept ${why}`, () => assert.equal(locateQuote(quote, text), null));
}

for (const [why, quote, text] of [
  ["next to an unspaced em dash", "rent is due on Monday", "Remember—rent is due on Monday—always."],
  ["in capitals with a final sigma", "ΟΔΟΣ ΑΘΗΝΩΝ", "οδος αθηνων"],
  ["with an ellipsis character", "wait... then go", "Wait… then go"],
  ["with accents typed in another order", "Vie\u0302\u0323t Nam dong", "Vi\u1ec7t Nam dong"],
  ["after a year", "500 people attended", "In 2024 500 people attended"],
  ["inside quotation marks", "Pets are allowed", "It says 'Pets are allowed'."],
] as const) {
  test(`finds a quote ${why}`, () => assert.ok(locateQuote(quote, text)));
}

test("skips a cut-off match and finds the real one after it", () => {
  assert.equal(locateQuote("5 mg per day", "15 mg per day\n5 mg per day")?.line, 2);
});

test("works for text without spaces and outside the basic plane", () => {
  assert.equal(locateQuote("東京は日本の首都です", "😀\n日本について。東京は日本の首都ですよ。")?.line, 2);
});

test("stays fast on a long source", () => {
  const long = `${"lorem ipsum dolor sit amet ".repeat(40_000)}the needle is here`;
  const started = performance.now();
  assert.ok(locateQuote("the needle is here", long));
  assert.ok(performance.now() - started < 5_000);
});
