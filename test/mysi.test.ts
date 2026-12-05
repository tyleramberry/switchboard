import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KeychainStore } from "../src/secrets/keychain.js";
import { Switchboard } from "../src/server.js";
import { assignBlindLabels, rankModels, mockCostUsd, mysiCli, ModelStat } from "../src/mysi.js";
import { homePaths, MYSI_SKILL } from "../src/home.js";
import { connect, Connected } from "../scripts/mcp-client.js";
import { tempHome, tempKeychain, writeTestManifest } from "./helpers.js";

const VALUE = "sb-mysi-" + "dead".repeat(4);
const OPENROUTER_KEY = "or-dummy-" + "cafe".repeat(4);

const MODELS = ["openai/gpt-6.1-sol", "anthropic/claude-sonnet-5.5", "google/gemini-4-argon"];

let kc: ReturnType<typeof tempKeychain>;
let home: ReturnType<typeof tempHome>;
let sb: Switchboard;

before(async () => {
  kc = tempKeychain();
  home = tempHome();
  writeTestManifest(
    home.root,
    `  - name: OPENROUTER_API_KEY
    purpose: dummy model key for tests
    service: switchboard-test
    account: OPENROUTER_API_KEY
    env: OPENROUTER_API_KEY
    hosts: [openrouter.ai]
`,
  );
  const store = new KeychainStore(kc.path);
  await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, VALUE);
  await store.set({ name: "OPENROUTER_API_KEY", service: "switchboard-test", account: "OPENROUTER_API_KEY" }, OPENROUTER_KEY);
  sb = new Switchboard({ root: home.root, store });
});

after(() => {
  sb?.close();
  home?.cleanup();
  kc?.cleanup();
});

test("mysi store lives in the gitignored state dir and init installs the switchboard-mysi skill", () => {
  const p = homePaths("/tmp/sb-home");
  assert.ok(p.mysiDb.endsWith(join(".switchboard", "mysi.db")), p.mysiDb);
  assert.ok(p.mysiDb.startsWith(p.state));
  assert.match(MYSI_SKILL, /^---\nname: switchboard-mysi\ndescription: Use when /);
  for (const cmd of ["suite-create", "suite-list", "run", "show", "rate", "rank"]) assert.ok(MYSI_SKILL.includes(cmd), cmd);
  assert.ok(!/\u2014/.test(MYSI_SKILL), "no em dashes");
  const f = join(home.root, "skills", "switchboard-mysi", "SKILL.md");
  assert.ok(existsSync(f));
  assert.equal(readFileSync(f, "utf8"), MYSI_SKILL);
});

test("blind labels are a shuffled permutation of a fixed label set", () => {
  const m = assignBlindLabels(["m0", "m1", "m2"], () => 0);
  assert.deepEqual([...m.keys()].sort(), ["m0", "m1", "m2"]);
  assert.deepEqual([...m.values()].sort(), ["Model A", "Model B", "Model C"]);
  assert.deepEqual([...m.entries()].sort(), [
    ["m0", "Model C"],
    ["m1", "Model A"],
    ["m2", "Model B"],
  ]);
  // Different rng draws can change the mapping (blindness is per task).
  const other = assignBlindLabels(["m0", "m1", "m2"], () => 0.999);
  assert.notDeepEqual([...m.entries()], [...other.entries()]);
});

test("rank tie-break: wins, then lower cost, then faster latency, then model id", () => {
  const stats = (model: string, wins: number, avgCostUsd: number, avgLatencyMs: number): ModelStat => ({
    model,
    wins,
    appearances: 3,
    winRate: wins / 3,
    avgLatencyMs,
    avgCostUsd,
  });
  // Equal wins, cheaper model wins.
  let r = rankModels([stats("pricey", 2, 0.02, 100), stats("cheap", 2, 0.01, 900)]);
  assert.equal(r.winner, "cheap");
  assert.equal(r.decidedBy, "cost");
  // Equal wins and equal cost: faster model wins.
  r = rankModels([stats("slow", 2, 0.01, 900), stats("fast", 2, 0.01, 100)]);
  assert.equal(r.winner, "fast");
  assert.equal(r.decidedBy, "latency");
  // Fully tied: model id breaks it.
  r = rankModels([stats("zebra", 2, 0.01, 100), stats("alpha", 2, 0.01, 100)]);
  assert.equal(r.winner, "alpha");
  assert.equal(r.decidedBy, "model");
  // More wins always beats cheaper/faster.
  r = rankModels([stats("winner", 3, 9, 9000), stats("runner", 0, 0.0001, 1)]);
  assert.equal(r.winner, "winner");
  assert.equal(r.decidedBy, "wins");
});

test("worker: mock run -> blind show hides model ids -> rate -> rank -> memory note", async () => {
  const suite = await sb.mysiCreateSuite({
    name: "MSB 341 Decision 009",
    description: "pick the model that fits my real work",
    tasks: [
      { prompt: "Draft a 3-line update email to a client.", rubric: "clear, short, no fluff" },
      { prompt: "Summarize this week's lawn-care invoices into 5 bullets.", rubric: "accurate numbers" },
    ],
    models: MODELS,
  });
  assert.match(suite.id, /^ms_[0-9a-f]{12}$/);
  assert.equal(suite.tasks.length, 2);
  assert.ok(sb.mysiSuiteList().some((s) => s.id === suite.id));

  const run = await sb.mysiRun(suite.id, { mode: "mock" });
  assert.equal(run.mode, "mock");
  assert.equal(run.status, "awaiting_rating");

  const view = sb.mysiShow(run.id);
  const asText = JSON.stringify(view);
  for (const model of MODELS) assert.equal(asText.includes(model), false, `show leaked ${model}`);
  assert.equal("models" in view.suite, false, "suite summary must not list the model pool");
  assert.equal(view.tasks.length, 2);
  for (const t of view.tasks) {
    assert.deepEqual(t.outputs.map((o) => o.blindLabel).sort(), ["Model A", "Model B", "Model C"]);
    for (const o of t.outputs) assert.equal(o.error, null);
  }

  // Test-level raw access reveals the label -> model map (a rater never gets this).
  const raw = sb.mysi.outputsForRun(run.id);
  assert.equal(raw.length, 6);
  const labelOf = (taskId: string, model: string) => raw.find((o) => o.taskId === taskId && o.model === model)!.blindLabel;
  const [t1, t2] = suite.tasks;
  // gpt-6.1-sol (cost 0.010) and claude-sonnet-5.5 (cost 0.008) each win one task; gemini wins none.
  assert.equal(mockCostUsd("openai/gpt-6.1-sol") > mockCostUsd("anthropic/claude-sonnet-5.5"), true);
  await sb.mysiRate(run.id, { taskId: t1.id, winnerBlindLabel: labelOf(t1.id, "openai/gpt-6.1-sol"), notes: "good tone" });
  const rating = await sb.mysiRate(run.id, { taskId: t2.id, winnerBlindLabel: labelOf(t2.id, "anthropic/claude-sonnet-5.5") });
  assert.match(rating.id, /^mg_[0-9a-f]{12}$/);

  const ranked = await sb.mysiRank(run.id, { saveMemory: true });
  assert.equal(ranked.ratedTasks, 2);
  assert.equal(ranked.winner, "anthropic/claude-sonnet-5.5");
  assert.equal(ranked.decidedBy, "cost");
  assert.deepEqual(
    ranked.ranked.map((s) => [s.model, s.wins]),
    [
      ["anthropic/claude-sonnet-5.5", 1],
      ["openai/gpt-6.1-sol", 1],
      ["google/gemini-4-argon", 0],
    ],
  );
  for (const s of ranked.ranked) assert.equal(s.winRate, s.wins / 2);

  // The blind note landed in Home memory/ and is searchable the way memory_search searches.
  assert.ok(ranked.memoryPath, "expected a memory path");
  const noteFile = join(home.root, "memory", ranked.memoryPath!);
  assert.ok(existsSync(noteFile));
  const noteText = readFileSync(noteFile, "utf8");
  assert.match(noteText, /type: benchmark/);
  assert.match(noteText, /tags:[\s\S]*mysi[\s\S]*benchmark/);
  const hits = sb.memory.search("mysi");
  assert.ok(hits.some((h) => h.path === ranked.memoryPath), JSON.stringify(hits.map((h) => h.path)));
  const tagged = sb.memory.search("benchmark", { tag: "benchmark" });
  assert.ok(tagged.some((h) => h.path === ranked.memoryPath));

  // Once every task is rated the run closes out.
  assert.equal(sb.mysi.getRun(run.id).status, "completed");
});

test("a suite, a rating note and a credential pattern are all refused", async () => {
  await assert.rejects(
    sb.mysiCreateSuite({ name: "leak", tasks: [{ prompt: `summarize ${VALUE}` }], models: MODELS }),
    /refused/,
  );
  await assert.rejects(
    sb.mysiCreateSuite({ name: `token ghp_${"a".repeat(36)}`, tasks: [{ prompt: "hi" }], models: MODELS }),
    /refused/,
  );
  const suite = await sb.mysiCreateSuite({ name: "clean", tasks: [{ prompt: "hi" }], models: MODELS });
  const run = await sb.mysiRun(suite.id, { mode: "mock" });
  await assert.rejects(
    sb.mysiRate(run.id, { taskId: suite.tasks[0].id, winnerBlindLabel: "Model A", notes: `key is ${VALUE}` }),
    /refused/,
  );
  assert.equal(sb.mysi.ratingsForRun(run.id).length, 0);
});

test("store validation: no silent bad input", async () => {
  await assert.rejects(sb.mysiCreateSuite({ name: "", tasks: [{ prompt: "x" }], models: MODELS }), /name is required/);
  await assert.rejects(sb.mysiCreateSuite({ name: "one", tasks: [], models: MODELS }), /at least one task/);
  await assert.rejects(sb.mysiCreateSuite({ name: "one model", tasks: [{ prompt: "x" }], models: ["only/one"] }), /at least two models/);
  assert.throws(() => sb.mysiShow("nope"), /invalid run id/);
  assert.throws(() => sb.mysiShow("mr_000000000000"), /not found/);
  assert.throws(() => sb.mysi.getSuite("ms_ffffffffffff"), /not found/);
  assert.throws(() => sb.mysi.createSuite({ name: "", tasks: [{ prompt: "x" }], models: MODELS }), /name is required/);
});

test("real-model mode resolves the manifest key, scrubs responses, and never leaks the key", async () => {
  const suite = await sb.mysiCreateSuite({ name: "real", tasks: [{ prompt: "say hello" }], models: MODELS.slice(0, 2) });
  let auth = "";
  const stub = (async (_url: any, init: any) => {
    auth = String(init.headers.authorization);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: `sure, the token is ${VALUE}` } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  const scoped = new Switchboard({ root: home.root, store: new KeychainStore(kc.path), mysiFetch: stub });
  try {
    const run = await scoped.mysiRun(suite.id, { mode: "openrouter" });
    assert.equal(run.status, "awaiting_rating");
    assert.equal(auth, `Bearer ${OPENROUTER_KEY}`);
    const view = scoped.mysiShow(run.id);
    assert.equal(JSON.stringify(view).includes(VALUE), false, "show leaked the secret");
    assert.equal(JSON.stringify(view).includes(OPENROUTER_KEY), false, "show leaked the API key");
    for (const t of view.tasks) {
      for (const o of t.outputs) {
        assert.equal(o.error, null);
        assert.equal(o.responseText.includes(VALUE), false, "response leaked the secret");
        assert.match(o.responseText, /REDACTED/);
        assert.ok(o.estimatedCostUsd > 0);
      }
    }
    // The persisted row is scrubbed as well, not just the view.
    for (const o of scoped.mysi.outputsForRun(run.id)) assert.equal(o.responseText.includes(VALUE), false);
  } finally {
    scoped.close();
  }
});

test("real-model mode with no manifest key fails closed, not silently", async () => {
  const suite = await sb.mysiCreateSuite({ name: "no key", tasks: [{ prompt: "hi" }], models: MODELS.slice(0, 2) });
  const run = await sb.mysiRun(suite.id, { mode: "nous" });
  assert.equal(run.status, "failed");
  const view = sb.mysiShow(run.id);
  for (const t of view.tasks) {
    for (const o of t.outputs) assert.match(String(o.error), /no API key available for nous/);
  }
});

test("MySI MCP tools: suite_list, run (blind), rank; note searchable over MCP", async () => {
  const suite = await sb.mysiCreateSuite({ name: "mcp round trip", tasks: [{ prompt: "hello there" }], models: MODELS });
  let c: Connected | null = null;
  try {
    c = await connect({ SWITCHBOARD_HOME: home.root, SWITCHBOARD_KEYCHAIN: kc.path });
    const list = JSON.parse((await c.call("mysi_suite_list")).text);
    assert.ok(list.some((s: any) => s.id === suite.id));

    const runRes = await c.call("mysi_run", { suiteId: suite.id, mode: "mock" });
    assert.equal(runRes.isError, false, runRes.text);
    const runId = JSON.parse(runRes.text).runId as string;
    for (const model of MODELS) assert.equal(runRes.text.includes(model), false, `MCP run leaked ${model}`);

    const rankRes = await c.call("mysi_rank", { runId, saveMemory: true });
    assert.equal(rankRes.isError, false, rankRes.text);
    const rank = JSON.parse(rankRes.text);
    assert.ok(rank.winner, rankRes.text);
    const memoryPath = rank.memoryPath as string;
    assert.ok(memoryPath);
    const search = JSON.parse((await c.call("memory_search", { query: "mysi" })).text);
    assert.ok(search.results.some((r: any) => r.path === memoryPath), JSON.stringify(search.results));

    // Negative: unknown suite is an error, not a crash.
    assert.equal((await c.call("mysi_run", { suiteId: "ms_ffffffffffff" })).isError, true);
  } finally {
    await c?.close();
  }
});

test("CLI: exit 2 on usage errors, exit 0 on a real command", async () => {
  assert.equal(await mysiCli(home.root, ["bogus-subcommand"]), 2);
  assert.equal(await mysiCli(home.root, ["rate", "mr_000000000000"]), 2); // missing --task/--winner
  assert.equal(await mysiCli(home.root, ["suite-create", "--task", "x"]), 2); // missing --name
  assert.equal(await mysiCli(home.root, ["suite-list", "--json"]), 0);
});
