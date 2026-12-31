import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { askSources, createGrok } from "../src/index.ts";
import { fakeXai, says } from "./fake-xai.ts";

const sources = [
  { name: "lease.txt", text: "Rent is due on the first.\nPets are not allowed." },
  { name: "rules.txt", text: "Quiet hours start at 22:00." },
];
const PETS = { source: 1, text: "Pets are not allowed." };

async function ask(reply: unknown) {
  await using xai = await fakeXai(says(reply));
  const result = await askSources(createGrok({ apiKey: "k", baseUrl: xai.baseUrl }), { question: "Pets?", sources });
  return { result, prompt: xai.received[0]!.body.input[0].content as string };
}

test("returns checked quotes with their file and line", async () => {
  const { result, prompt } = await ask({ answer: "No.", quotes: [PETS] });
  assert.equal(result.isGrounded, true);
  assert.equal(result.quotes[0]?.source, "lease.txt");
  assert.equal(result.quotes[0]?.line, 2);
  assert.match(prompt, /Quiet hours[\s\S]*Question: Pets\?/);
});

test("flags invented quotes, quotes from the wrong file and unknown files", async () => {
  const { result } = await ask({
    answer: "Yes.",
    quotes: [PETS, { source: 1, text: "Pets are allowed." }, { source: 2, text: "Pets are not allowed." }, { source: 9, text: "Pets are not allowed." }],
  });
  assert.equal(result.isGrounded, false);
  assert.equal(result.quotes.length, 1);
  assert.deepEqual(result.missingQuotes.map((q) => q.source), ["lease.txt", "rules.txt", "source 9"]);
});

test("an answer without quotes, or no answer, is not grounded", async () => {
  assert.equal((await ask({ answer: "No.", quotes: [] })).result.isGrounded, false);
  const none = (await ask({ answer: null, quotes: [] })).result;
  assert.equal(none.answer, null);
  assert.equal(none.isGrounded, false);
});

test("needs a source", async () => {
  await assert.rejects(askSources(createGrok({ apiKey: "k" }), { question: "Pets?", sources: [] }), { code: "config" });
});

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function runCli(args: string[], baseUrl = "http://127.0.0.1:9"): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env, XAI_API_KEY: "k", XAI_BASE_URL: baseUrl };
    execFile(process.execPath, [CLI, ...args], { env }, (err, stdout, stderr) => {
      resolve({ code: err ? Number(err.code) : 0, stdout, stderr });
    });
  });
}

test("the command prints checked quotes and exits by result", async () => {
  const dir = await mkdtemp(join(tmpdir(), "grok-guard-"));
  try {
    const file = join(dir, "lease.txt");
    await writeFile(file, sources[0]!.text);
    await using xai = await fakeXai(says({ answer: "No.", quotes: [PETS] }), says({ answer: "Yes.", quotes: [{ source: 1, text: "Pets are allowed." }] }));

    const good = await runCli(["Pets?", file], xai.baseUrl);
    assert.equal(good.code, 0);
    assert.match(good.stdout, /^No\.\n\n {2}.*lease\.txt:2 {2}"Pets are not allowed\."\n\nCost: \$0\.0020\n$/);

    const bad = await runCli(["Pets?", file], xai.baseUrl);
    assert.equal(bad.code, 2);
    assert.match(bad.stdout, /NOT FOUND/);

    const tight = await runCli(["Pets?", file, "--limit", "0.001"], xai.baseUrl);
    assert.equal(tight.code, 1);
    assert.match(tight.stderr, /limit is left/);
    assert.equal(xai.received.length, 2);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("the command explains itself and rejects bad input", async () => {
  const [help, empty, limit, missing] = await Promise.all([
    runCli(["--help"]),
    runCli([]),
    runCli(["Q", CLI, "--limit", "lots"]),
    runCli(["Q", "no-such-file.txt"]),
  ]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage/);
  assert.deepEqual([empty.code, limit.code, missing.code], [1, 1, 1]);
  assert.match(limit.stderr, /--limit/);
});
