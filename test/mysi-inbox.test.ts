import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KeychainStore } from "../src/secrets/keychain.js";
import { Switchboard } from "../src/server.js";
import { InboxStore, LIMITS } from "../src/inbox.js";
import { homePaths, MANIFEST_TEMPLATE, MYSI_SKILL } from "../src/home.js";
import { manifestDigest, parseManifest, pinPathFor, verifyManifestPin, writeManifestPin } from "../src/manifest.js";
import { lintManifest, runDoctor } from "../src/doctor.js";
import { mysiSetup } from "../src/mysi-setup.js";
import { ratingFromCard } from "../src/mysi-inbox.js";
import { mysiCli } from "../src/mysi.js";
import { autopilotRun } from "../src/autopilot.js";
import { connect, Connected } from "../scripts/mcp-client.js";
import { tempHome, tempKeychain, writeTestManifest } from "./helpers.js";

const VALUE = "sb-mysi-inbox-" + "beef".repeat(4);
const OPENROUTER_KEY = "or-dummy-" + "f00d".repeat(4);
const MODELS = ["openai/gpt-6.1-sol", "anthropic/claude-sonnet-5.5", "google/gemini-4-argon"];
const MODEL_TEXT = [...MODELS, "gpt-6.1-sol", "claude-sonnet-5.5", "gemini-4-argon"];

let kc: ReturnType<typeof tempKeychain>;
let home: ReturnType<typeof tempHome>;
let store: KeychainStore;
let sb: Switchboard;
const prevKeychain = process.env.SWITCHBOARD_KEYCHAIN;

const OPENROUTER_ENTRY = `  - name: OPENROUTER_API_KEY
    purpose: dummy model key for tests
    service: switchboard-test
    account: OPENROUTER_API_KEY
    env: OPENROUTER_API_KEY
    hosts: [openrouter.ai]
    http: { header: Authorization, template: "Bearer {value}" }
`;

before(async () => {
  kc = tempKeychain();
  process.env.SWITCHBOARD_KEYCHAIN = kc.path;
  home = tempHome();
  writeTestManifest(home.root, OPENROUTER_ENTRY);
  store = new KeychainStore(kc.path);
  await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, VALUE);
  await store.set({ name: "OPENROUTER_API_KEY", service: "switchboard-test", account: "OPENROUTER_API_KEY" }, OPENROUTER_KEY);
  sb = new Switchboard({ root: home.root, store });
});

after(() => {
  sb?.close();
  home?.cleanup();
  kc?.cleanup();
  if (prevKeychain === undefined) delete process.env.SWITCHBOARD_KEYCHAIN;
  else process.env.SWITCHBOARD_KEYCHAIN = prevKeychain;
});

function assertNoModelIds(text: string, where: string) {
  for (const m of MODEL_TEXT) assert.equal(text.toLowerCase().includes(m.toLowerCase()), false, `${where} leaked ${m}`);
}

/** Option key on a card for the label a given model got on that task (test-only raw access). */
function keyFor(cardId: string, runId: string, taskId: string, model: string): string {
  const label = sb.mysi.outputsForRun(runId).find((o) => o.taskId === taskId && o.model === model)!.blindLabel;
  return sb.inbox.get(cardId).options.find((o) => o.label === label)!.key;
}

// ---------------------------------------------------------------- key setup

test("template: a new Home's manifest has OPENROUTER_API_KEY (http only, openrouter.ai) and doctor has zero errors", () => {
  const m = parseManifest(MANIFEST_TEMPLATE);
  const s = m.secrets.find((x) => x.name === "OPENROUTER_API_KEY")!;
  assert.ok(s, "template entry");
  assert.deepEqual(s.hosts, ["openrouter.ai"]);
  assert.deepEqual(s.http, { header: "Authorization", template: "Bearer {value}" });
  assert.deepEqual(s.commands, []);
  assert.equal(lintManifest(m).filter((f) => f.severity === "error").length, 0);
});

test("mysi setup adds the entry to an existing pinned manifest once, keeps the old text, re-pins, and doctor passes", () => {
  const h = tempHome();
  try {
    writeTestManifest(h.root);
    const path = homePaths(h.root).manifest;
    const before = readFileSync(path, "utf8");
    writeManifestPin(path);

    const r = mysiSetup(h.root);
    assert.deepEqual(r.added, ["OPENROUTER_API_KEY"]);
    assert.deepEqual(r.existing, []);
    const after = readFileSync(path, "utf8");
    assert.ok(after.startsWith(before.trimEnd()), "existing manifest text (and comments) preserved");
    assert.equal(r.pinned, manifestDigest(path));
    assert.equal(readFileSync(pinPathFor(path), "utf8").trim(), manifestDigest(path));
    assert.doesNotThrow(() => verifyManifestPin(path));
    assert.equal(r.findings.filter((f) => f.severity === "error").length, 0, JSON.stringify(r.findings));
    assert.equal(runDoctor(path).filter((f) => f.severity === "error").length, 0);
    const entry = parseManifest(after).secrets.find((s) => s.name === "OPENROUTER_API_KEY")!;
    assert.deepEqual(entry.hosts, ["openrouter.ai"]);
    assert.equal(entry.http?.header, "Authorization");
    assert.equal(parseManifest(after).secrets[0].name, "TEST_TOKEN");

    const again = mysiSetup(h.root);
    assert.deepEqual(again.added, []);
    assert.deepEqual(again.existing, ["OPENROUTER_API_KEY"]);
    assert.equal(again.pinned, null);
    assert.equal(readFileSync(path, "utf8"), after, "idempotent: second run changes nothing");

    const nous = mysiSetup(h.root, { providers: ["openrouter", "nous"] });
    assert.deepEqual(nous.added, ["NOUS_API_KEY"]);
    assert.deepEqual(nous.existing, ["OPENROUTER_API_KEY"]);
    assert.deepEqual(parseManifest(readFileSync(path, "utf8")).secrets.find((s) => s.name === "NOUS_API_KEY")!.hosts, ["inference-api.nousresearch.com"]);
    assert.doesNotThrow(() => verifyManifestPin(path));
    assert.equal(runDoctor(path).filter((f) => f.severity === "error").length, 0);
  } finally {
    h.cleanup();
  }
});

test("mysi setup refuses a manifest whose pin no longer matches (never blesses someone else's edit)", () => {
  const h = tempHome();
  try {
    writeTestManifest(h.root);
    const path = homePaths(h.root).manifest;
    writeManifestPin(path);
    writeFileSync(path, readFileSync(path, "utf8") + "    # sneaky edit\n");
    const tampered = readFileSync(path, "utf8");
    assert.throws(() => mysiSetup(h.root), /changed since it was pinned/);
    assert.equal(readFileSync(path, "utf8"), tampered);
  } finally {
    h.cleanup();
  }
});

test("mysi setup handles a flow-style or unindented secrets list without changing other entries", () => {
  for (const text of ["version: 1\nsecrets: []\n", "version: 1\nsecrets:\n- name: OTHER\n  hosts: [example.org]\n  http: { header: X-Key, template: \"{value}\" }\nextra: kept\n"]) {
    const h = tempHome();
    try {
      const path = homePaths(h.root).manifest;
      writeFileSync(path, text);
      const r = mysiSetup(h.root);
      assert.deepEqual(r.added, ["OPENROUTER_API_KEY"]);
      const m = parseManifest(readFileSync(path, "utf8"));
      assert.ok(m.secrets.some((s) => s.name === "OPENROUTER_API_KEY"));
      if (text.includes("OTHER")) {
        assert.equal(m.secrets[0].name, "OTHER");
        assert.match(readFileSync(path, "utf8"), /extra: kept/);
      }
      assert.ok(r.wasUnpinned);
      assert.doesNotThrow(() => verifyManifestPin(path));
    } finally {
      h.cleanup();
    }
  }
});

test("CLI: mysi setup prints the single remaining step and exits 0", async () => {
  const h = tempHome();
  const lines: string[] = [];
  const log = console.log;
  console.log = (s: string) => lines.push(String(s));
  try {
    writeTestManifest(h.root);
    writeManifestPin(homePaths(h.root).manifest);
    assert.equal(await mysiCli(h.root, ["setup"]), 0);
    assert.match(lines.join("\n"), /added +OPENROUTER_API_KEY/);
    assert.match(lines.join("\n"), /Next step: switchboard secret set OPENROUTER_API_KEY/);
    assert.equal(await mysiCli(h.root, ["setup", "--provider", "bogus"]), 2);
  } finally {
    console.log = log;
    h.cleanup();
  }
});

// ---------------------------------------------------------------- inbox details column

test("inbox: details is optional, capped at 20k, and an old inbox.db gains the column", () => {
  const h = tempHome();
  try {
    const p = homePaths(h.root);
    mkdirSync(p.state, { recursive: true });
    const db = new DatabaseSync(p.inboxDb);
    db.exec(`CREATE TABLE inbox_cards (id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL, harness TEXT NOT NULL,
      agent TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'p2', blocking_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open', options_json TEXT NOT NULL, artifacts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL,
      snoozed_until TEXT, decision TEXT, feedback TEXT, decided_at TEXT, picked_up_at TEXT, distilled_at TEXT, saved_as_rule INTEGER NOT NULL DEFAULT 0)`);
    db.prepare("INSERT INTO inbox_cards(id,title,summary,harness,options_json,created_at) VALUES (?,?,?,?,?,?)").run(
      "ib_0123456789ab", "old", "old card", "hermes", JSON.stringify([{ key: "1", label: "a" }, { key: "2", label: "b" }]), new Date().toISOString(),
    );
    db.close();
    const s = new InboxStore(h.root);
    try {
      assert.equal(s.get("ib_0123456789ab").details, "");
      const base = { title: "t", summary: "s", options: ["a", "b"], harness: "hermes" };
      assert.equal(s.submit(base).details, "");
      assert.equal(s.submit({ ...base, details: "## Long\n\nbody" }).details, "## Long\n\nbody");
      assert.equal(s.submit({ ...base, details: "x".repeat(LIMITS.details) }).details.length, LIMITS.details);
      assert.throws(() => s.submit({ ...base, details: "x".repeat(LIMITS.details + 1) }), /details is too long/);
    } finally {
      s.close();
    }
    new InboxStore(h.root).close(); // reopening an upgraded db is a no-op
  } finally {
    h.cleanup();
  }
});

test("inboxSubmit refuses a secret in details like any other field", async () => {
  await assert.rejects(sb.inboxSubmit({ title: "t", summary: "s", options: ["a", "b"], harness: "hermes", details: `see ${VALUE}` }), /refused/);
});

// ---------------------------------------------------------------- run --inbox, sweep, rank

test("--inbox: one card per task, labels as options, prompt and answers in details, no model ids", async () => {
  const suite = await sb.mysiCreateSuite({
    name: "Inbox rating",
    tasks: [
      { prompt: "Draft a 3-line update email to a client.", rubric: "clear, short" },
      { prompt: "Summarize this week's invoices into 5 bullets.\nSecond line of context." },
    ],
    models: MODELS,
  });
  const { run, inbox } = await sb.mysiRunToInbox(suite.id, { mode: "mock" });
  assert.equal(run.status, "awaiting_rating");
  assert.ok(inbox);
  assert.equal(inbox.cards.length, 2);
  assert.deepEqual(inbox.skipped, []);
  for (const [i, pub] of inbox.cards.entries()) {
    const card = sb.inbox.get(pub.cardId);
    assert.equal(card.harness, "mysi");
    assert.equal(card.status, "open");
    assert.ok(card.title.startsWith(`MySI ${i + 1}/2: `), card.title);
    assert.ok(card.title.length <= LIMITS.title);
    assert.deepEqual(card.options.map((o) => o.label), ["Model A", "Model B", "Model C"]);
    assert.ok(card.details.includes(suite.tasks[i].prompt.split("\n")[0]));
    for (const l of ["Model A", "Model B", "Model C"]) assert.ok(card.details.includes(`## ${l}`), l);
    assertNoModelIds(JSON.stringify(card), `card ${card.id}`);
  }
  assert.equal(sb.mysi.inboxLinks({ runId: run.id, status: "open" }).length, 2);

  // Publishing again is a no-op: both tasks are already waiting.
  const again = await sb.mysiPublishInbox(run.id);
  assert.equal(again.cards.length, 0);
  assert.deepEqual(again.skipped.map((s) => s.reason), ["already waiting in the Inbox", "already waiting in the Inbox"]);

  // Deciding a card records nothing until a sweep runs; the sweep records the rating.
  const [c1, c2] = inbox.cards;
  const [t1, t2] = suite.tasks;
  await sb.inboxDecide(c1.cardId, { decision: keyFor(c1.cardId, run.id, t1.id, "openai/gpt-6.1-sol"), feedback: "good tone" });
  assert.equal(sb.mysi.ratingsForRun(run.id).length, 0);
  let swept = await sb.mysiSweepInbox();
  assert.equal(swept.recorded.length, 1);
  assert.deepEqual(swept.ranked, []);
  const r1 = sb.mysi.ratingsForRun(run.id)[0];
  assert.equal(r1.taskId, t1.id);
  assert.equal(r1.notes, "good tone");
  assert.equal(sb.mysi.outputsForRun(run.id).find((o) => o.taskId === t1.id && o.blindLabel === r1.winnerBlindLabel)!.model, "openai/gpt-6.1-sol");
  // Blind view after one rating still hides models.
  assertNoModelIds(JSON.stringify(sb.mysiShow(run.id)), "show");

  // A free-text decision that names no label is asked again on a fresh card.
  await sb.inboxDecide(c2.cardId, { decision: "both are fine honestly" });
  swept = await sb.mysiSweepInbox();
  assert.equal(swept.recorded.length, 0);
  assert.equal(swept.reasked.length, 1);
  const reask = sb.inbox.get(swept.reasked[0].newCardId);
  assert.match(reask.summary, /asked again/);
  assert.equal(sb.mysi.inboxLinks({ runId: run.id }).find((l) => l.cardId === c2.cardId)!.status, "unreadable");

  // Free text naming a label counts as the pick, the text becomes notes; last card -> ranking note.
  const claude = sb.mysi.outputsForRun(run.id).find((o) => o.taskId === t2.id && o.model === "anthropic/claude-sonnet-5.5")!.blindLabel;
  await sb.inboxDecide(reask.id, { decision: `${claude.toLowerCase()}, shorter` });
  swept = await sb.mysiSweepInbox();
  assert.equal(swept.recorded.length, 1);
  assert.equal(swept.recorded[0].winner, claude);
  assert.equal(sb.mysi.ratingsForRun(run.id).find((r) => r.taskId === t2.id)!.notes, `${claude.toLowerCase()}, shorter`);
  assert.equal(swept.ranked.length, 1);
  const { memoryPath, winner } = swept.ranked[0];
  assert.equal(winner, "anthropic/claude-sonnet-5.5");
  assert.ok(memoryPath && existsSync(join(home.root, "memory", memoryPath)));
  assert.match(readFileSync(join(home.root, "memory", memoryPath), "utf8"), /type: benchmark/);
  assert.equal(sb.mysi.getRun(run.id).status, "completed");

  // Sweeping again neither re-rates nor writes a second note; rank reuses the sweep's note.
  swept = await sb.mysiSweepInbox();
  assert.deepEqual([swept.recorded.length, swept.ranked.length], [0, 0]);
  const ranking = await sb.mysiRankAfterSweep(run.id, { saveMemory: false });
  assert.equal(ranking.ratedTasks, 2);
});

test("real-model answers on a card are scrubbed of secrets, credential shapes and self-named models, and capped", async () => {
  const suite = await sb.mysiCreateSuite({ name: "scrub", tasks: [{ prompt: "Introduce yourself." }], models: MODELS.slice(0, 2) });
  const stub = (async (_url: any, init: any) => {
    const model = JSON.parse(init.body).model as string;
    const [vendor, name] = model.split("/");
    const family = name.split("-")[0];
    const content =
      `Hi, I am ${name.toUpperCase()} (${model}). As ${family[0].toUpperCase() + family.slice(1)}, made by ${vendor}, I'd say hello. ` +
      `Token ${VALUE} and ghp_${"a".repeat(36)}. ` + "lorem ipsum ".repeat(3000);
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }), { status: 200 });
  }) as unknown as typeof fetch;
  const scoped = new Switchboard({ root: home.root, store, mysiFetch: stub });
  try {
    const { run, inbox } = await scoped.mysiRunToInbox(suite.id, { mode: "openrouter" });
    assert.equal(run.status, "awaiting_rating");
    const card = scoped.inbox.get(inbox!.cards[0].cardId);
    assert.ok(card.details.length <= LIMITS.details, String(card.details.length));
    assert.match(card.details, /truncated; full answer: switchboard mysi show mr_/);
    assert.match(card.details, /\[model hidden\]/);
    assert.match(card.details, /REDACTED/);
    assert.equal(card.details.includes(VALUE), false);
    assert.equal(card.details.includes(OPENROUTER_KEY), false);
    assert.equal(/ghp_a{36}/.test(card.details), false);
    assertNoModelIds(JSON.stringify(card), "real-mode card");
    for (const word of ["openai", "anthropic", "gpt", "claude"]) {
      assert.equal(new RegExp(`\\b${word}\\b`, "i").test(card.details), false, `details leaked ${word}`);
    }
    assert.match(card.details, /I'd say hello/);
  } finally {
    scoped.close();
  }
});

test("a failed model is shown as failed but is not an option; its error text (which names the model) stays off the card", async () => {
  const suite = await sb.mysiCreateSuite({ name: "partial", tasks: [{ prompt: "hello" }], models: MODELS });
  const stub = (async (_url: any, init: any) => {
    const model = JSON.parse(init.body).model as string;
    if (model === MODELS[2]) return new Response("upstream down", { status: 502 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "hello back" } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const scoped = new Switchboard({ root: home.root, store, mysiFetch: stub });
  try {
    const { inbox } = await scoped.mysiRunToInbox(suite.id, { mode: "openrouter" });
    const card = scoped.inbox.get(inbox!.cards[0].cardId);
    assert.equal(card.options.length, 2);
    assert.match(card.details, /request to this model failed/);
    assert.equal(card.details.includes("502"), false);
    assertNoModelIds(JSON.stringify(card), "partial card");
  } finally {
    scoped.close();
  }
});

test("--inbox refuses a suite with more than 4 models before spending a run", async () => {
  const five = [...MODELS, "meta/llama-9", "mistral/large-4"];
  const suite = await sb.mysiCreateSuite({ name: "too many", tasks: [{ prompt: "x" }], models: five });
  await assert.rejects(sb.mysiRunToInbox(suite.id, { mode: "mock" }), /at most 4 options/);
  assert.equal(sb.mysi.listRuns(suite.id).length, 0);
});

test("--inbox with no key: the run fails, no card is opened, and the error names the setup steps", async () => {
  const suite = await sb.mysiCreateSuite({ name: "no nous key", tasks: [{ prompt: "x" }], models: MODELS.slice(0, 2) });
  const open = sb.inbox.counts().open;
  const { run, inbox, errors } = await sb.mysiRunToInbox(suite.id, { mode: "nous" });
  assert.equal(run.status, "failed");
  assert.equal(inbox, null);
  assert.equal(sb.inbox.counts().open, open);
  assert.match(errors.join("\n"), /switchboard mysi setup`, then `switchboard secret set NOUS_API_KEY/);
});

test("ratingFromCard: option keys, 'Model X' in free text, a bare letter, and unreadable text", () => {
  const card: any = { options: [{ key: "1", label: "Model A" }, { key: "2", label: "Model B" }], feedback: null };
  assert.deepEqual(ratingFromCard({ ...card, decision: "2", feedback: "crisper" }), { winner: "Model B", notes: "crisper" });
  assert.equal(ratingFromCard({ ...card, decision: "I prefer model a overall" }).winner, "Model A");
  assert.equal(ratingFromCard({ ...card, decision: "B" }).winner, "Model B");
  assert.equal(ratingFromCard({ ...card, decision: "Model C" }).winner, null);
  assert.equal(ratingFromCard({ ...card, decision: "a good one" }).winner, null);
});

test("autopilot and `mysi rank` collect decided cards without anyone asking", async () => {
  const suite = await sb.mysiCreateSuite({ name: "autopilot sweep", tasks: [{ prompt: "one" }, { prompt: "two" }], models: MODELS.slice(0, 2) });
  const { run, inbox } = await sb.mysiRunToInbox(suite.id, { mode: "mock" });
  await sb.inboxDecide(inbox!.cards[0].cardId, { decision: "1" });
  const dirs = join(home.root, "..", "harness-dirs");
  const env = { CLAUDE_CONFIG_DIR: join(dirs, "claude"), CODEX_HOME: join(dirs, "codex"), HERMES_HOME: join(dirs, "hermes") };
  const auto = await autopilotRun(home.root, { sync: false, env });
  assert.equal(auto.mysi.error, undefined);
  assert.equal(auto.mysi.recorded, 1);
  assert.equal(sb.mysi.ratingsForRun(run.id).length, 1);

  await sb.inboxDecide(inbox!.cards[1].cardId, { decision: "2" });
  const lines: string[] = [];
  const log = console.log;
  console.log = (s: string) => lines.push(String(s));
  try {
    assert.equal(await mysiCli(home.root, ["rank", run.id, "--save-memory", "--json"]), 0);
  } finally {
    console.log = log;
  }
  const out = JSON.parse(lines.join("\n"));
  assert.equal(out.ratedTasks, 2);
  assert.ok(out.memoryPath);
  assert.equal(sb.mysi.inboxLinks({ runId: run.id, status: "recorded" }).length, 2);
});

test("MCP mysi_run with inbox: true returns card ids only, never the answers or model ids", async () => {
  const suite = await sb.mysiCreateSuite({ name: "mcp inbox", tasks: [{ prompt: "hello over mcp" }], models: MODELS });
  let c: Connected | null = null;
  try {
    c = await connect({ SWITCHBOARD_HOME: home.root, SWITCHBOARD_KEYCHAIN: kc.path });
    const res = await c.call("mysi_run", { suiteId: suite.id, mode: "mock", inbox: true });
    assert.equal(res.isError, false, res.text);
    const body = JSON.parse(res.text);
    assert.equal(body.cards.length, 1);
    assert.match(body.cards[0].cardId, /^ib_[0-9a-f]{12}$/);
    assert.equal(res.text.includes("Mock response"), false, "answers must not reach the agent");
    assertNoModelIds(res.text, "MCP inbox run");
    assert.equal(sb.inbox.get(body.cards[0].cardId).harness, "mysi");
  } finally {
    await c?.close();
  }
});

test("MYSI_SKILL tells agents to publish to the Inbox, not to ask for ratings in chat", () => {
  assert.match(MYSI_SKILL, /--inbox/);
  assert.match(MYSI_SKILL, /do not ask him to rate in chat/);
  assert.match(MYSI_SKILL, /switchboard mysi setup/);
  assert.ok(!/\u2014/.test(MYSI_SKILL), "no em dashes");
});
