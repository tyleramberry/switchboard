import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TodoStore, TodoError } from "../src/todos.js";
import { startUi, UiHandle } from "../src/ui/server.js";
import { KeychainStore } from "../src/secrets/keychain.js";
import { writeManifestPin } from "../src/manifest.js";
import { tempHome, tempKeychain, writeTestManifest } from "./helpers.js";

const CLI = join(fileURLToPath(new URL(".", import.meta.url)), "..", "src", "cli.js");
const SECRET = "sb-dummy-todo-" + "beef".repeat(5);
const MARKER = "store-marker-" + "c0de".repeat(4); // stands in for a stored secret in pure-store tests

// ---------------------------------------------------------------------------
// Web UI harness (shared by the /api/todos tests at the bottom of this file)
// ---------------------------------------------------------------------------
let kc: ReturnType<typeof tempKeychain>;
let home: ReturnType<typeof tempHome>;
let ui: UiHandle;
const seen: string[] = [];

before(async () => {
  kc = tempKeychain();
  home = tempHome();
  writeTestManifest(home.root);
  writeManifestPin(join(home.root, "secrets.manifest.yaml"));
  const store = new KeychainStore(kc.path);
  await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, SECRET);
  ui = await startUi({ root: home.root, port: 0, store });
});

after(async () => {
  await ui?.close();
  home?.cleanup();
  kc?.cleanup();
});

function raw(method: string, path: string, opts: { headers?: Record<string, string>; body?: unknown } = {}) {
  return new Promise<{ status: number; text: string; json: any }>((ok, fail) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = request(
      { host: "127.0.0.1", port: ui.port, method, path, headers: { ...(body ? { "content-type": "application/json" } : {}), ...opts.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          seen.push(text);
          let json: any = null;
          try { json = JSON.parse(text); } catch { /* not json */ }
          ok({ status: res.statusCode ?? 0, text, json });
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}
const call = (method: string, path: string, body?: unknown) => raw(method, path, { headers: { "x-switchboard-token": ui.token }, body });

// ---------------------------------------------------------------------------
// 1. Store: CRUD, filters, comments, complete flow, secret gate
// ---------------------------------------------------------------------------
test("TodoStore: create defaults, personal vs agent, filters, comments, complete flow", async () => {
  const h = tempHome();
  const store = new TodoStore(h.root, { leakCheck: async (t) => (t.includes(MARKER) ? "content contains a stored secret value" : null) });
  try {
    const p = await store.create({ title: "Buy milk" });
    assert.match(p.id, /^td_[0-9a-f]{12}$/);
    assert.equal(p.project, "General");
    assert.equal(p.section, "Today");
    assert.equal(p.ownerType, "personal");
    assert.equal(p.assignee, "tyler");
    assert.equal(p.status, "todo");
    assert.equal(p.priority, "p2");
    assert.equal(p.createdBy, "tyler");
    assert.equal(p.completedAt, null);

    const a = await store.create({ title: "Ship the tasks tab", ownerType: "agent", assignee: "frontend-dev", project: "switchboard", section: "This Week", priority: "p1", dueDate: "2030-01-02" });
    assert.equal(a.ownerType, "agent");
    assert.equal(a.assignee, "frontend-dev");
    assert.equal(a.dueDate, "2030-01-02");

    // filters
    assert.deepEqual(store.list({ owner: "personal" }).todos.map((t) => t.id), [p.id]);
    assert.deepEqual(store.list({ owner: "agent" }).todos.map((t) => t.id), [a.id]);
    assert.deepEqual(store.list({ assignee: "frontend-dev" }).todos.map((t) => t.id), [a.id]);
    assert.deepEqual(store.list({ project: "switchboard" }).todos.map((t) => t.id), [a.id]);
    assert.deepEqual(store.list({ status: "done" }).todos, []);
    assert.deepEqual(store.list({ section: "This Week" }).todos.map((t) => t.id), [a.id]);
    assert.deepEqual(store.list({ q: "milk" }).todos.map((t) => t.id), [p.id]);
    const all = store.list();
    assert.equal(all.total, 2);
    assert.equal(all.summary.byOwner.personal, 1);
    assert.equal(all.summary.byOwner.agent, 1);
    assert.equal(all.summary.byStatus.todo, 2);

    // comments
    const c = await store.comment(p.id, { author: "tyler", body: "2% please" });
    assert.match(c.id, /^tc_[0-9a-f]{12}$/);
    assert.equal(store.comments(p.id).length, 1);
    assert.ok(store.get(p.id).updatedAt >= c.createdAt);

    // complete flow
    const done = await store.complete(p.id, { note: "got it" });
    assert.equal(done.todo.status, "done");
    assert.ok(done.todo.completedAt);
    assert.ok(done.comment);
    assert.equal(done.comment!.body, "got it");
    await assert.rejects(store.complete(p.id), (e: any) => e instanceof TodoError && e.code === "conflict");
    assert.deepEqual(store.list({ status: "done" }).todos.map((t) => t.id), [p.id]);

    // reopen clears completedAt
    const reopened = await store.update(p.id, { status: "todo" });
    assert.equal(reopened.status, "todo");
    assert.equal(reopened.completedAt, null);

    // validation
    await assert.rejects(store.create({ title: "" }), TodoError);
    await assert.rejects(store.create({ title: "x", ownerType: "agent" }), /agent tasks need an assignee/);
    await assert.rejects(store.create({ title: "x", priority: "p9" }), /priority must be one of/);
    await assert.rejects(store.create({ title: "x", dueDate: "tomorrow" }), /due date must be YYYY-MM-DD/);
    await assert.rejects(store.create({ title: "x", project: "has space" }), /project must be letters/);
    assert.throws(() => store.get("td_ffffffffffff"), (e: any) => e instanceof TodoError && e.code === "not_found");
    assert.throws(() => store.get("nope"), (e: any) => e instanceof TodoError && e.code === "invalid");
    await assert.rejects(store.update(p.id, {}), /nothing to update/);

    // secret gate: refuse on create/update/comment, and nothing is written
    const n = store.list().total;
    await assert.rejects(store.create({ title: `leak ${MARKER}` }), (e: any) => /refused/.test(e.message));
    await assert.rejects(store.update(a.id, { description: `leak ${MARKER}` }), /refused/);
    await assert.rejects(store.comment(a.id, { author: "hermes", body: `leak ${MARKER}` }), /refused/);
    assert.equal(store.list().total, n);
    assert.equal(store.get(a.id).description, "");

    // delete removes the todo and its comments
    assert.deepEqual(store.delete(a.id), { ok: true, id: a.id });
    assert.throws(() => store.get(a.id), (e: any) => e instanceof TodoError && e.code === "not_found");
  } finally {
    store.close();
    h.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. CLI round-trip
// ---------------------------------------------------------------------------
test("CLI: todo add/list/show/update/comment/complete/delete round trip", () => {
  const h = tempHome();
  writeTestManifest(h.root);
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, "todo", ...args], { encoding: "utf8", env: { ...process.env, SWITCHBOARD_HOME: h.root } });
    let json: any = null;
    try { json = JSON.parse(r.stdout); } catch { /* human output */ }
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
  };
  try {
    const p = cli(["add", "--title", "Buy milk", "--json"]);
    assert.equal(p.code, 0, p.stderr);
    assert.match(p.json.todo.id, /^td_/);
    assert.equal(p.json.todo.ownerType, "personal");
    assert.equal(p.json.todo.assignee, "tyler");

    const a = cli(["add", "--title", "Ship tasks", "--owner", "agent", "--assignee", "frontend-dev", "--priority", "p1", "--project", "switchboard", "--json"]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(a.json.todo.assignee, "frontend-dev");

    const agentList = cli(["list", "--owner", "agent", "--json"]);
    assert.equal(agentList.code, 0, agentList.stderr);
    assert.deepEqual(agentList.json.todos.map((t: any) => t.title), ["Ship tasks"]);
    assert.equal(cli(["list", "--json"]).json.total, 2);

    const human = cli(["list"]);
    assert.match(human.stdout, /Buy milk/);
    assert.match(human.stdout, /p1/);

    const cm = cli(["comment", a.json.todo.id, "--author", "frontend-dev", "--body", "starting now", "--json"]);
    assert.equal(cm.code, 0, cm.stderr);
    assert.match(cm.json.comment.id, /^tc_/);

    const show = cli(["show", a.json.todo.id, "--json"]);
    assert.equal(show.json.comments.length, 1);
    assert.equal(show.json.comments[0].author, "frontend-dev");

    const done = cli(["complete", a.json.todo.id, "--note", "merged", "--json"]);
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.json.todo.status, "done");
    assert.ok(done.json.todo.completedAt);
    assert.equal(done.json.comment.body, "merged");

    const re = cli(["update", a.json.todo.id, "--status", "todo", "--priority", "p3", "--json"]);
    assert.equal(re.json.todo.status, "todo");
    assert.equal(re.json.todo.completedAt, null);
    assert.equal(re.json.todo.priority, "p3");

    assert.equal(cli(["delete", p.json.todo.id]).code, 0);
    assert.equal(cli(["show", p.json.todo.id]).code, 1);

    // usage + secret errors
    assert.equal(cli(["add", "--desc", "no title"]).code, 2);
    assert.equal(cli(["bogus"]).code, 2);
    const leak = cli(["add", "--title", "token ghp_" + "a".repeat(36)]);
    assert.equal(leak.code, 1);
    assert.match(leak.stderr, /refused/);
    assert.equal(leak.stderr.includes("ghp_"), false);
  } finally {
    h.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Web UI API: auth, CRUD round-trip, secret refused + scrubbed
// ---------------------------------------------------------------------------
test("/api/todos requires the token", async () => {
  assert.equal((await raw("GET", "/api/todos")).status, 401);
  assert.equal((await raw("POST", "/api/todos", { body: { title: "x" } })).status, 401);
  assert.equal((await raw("PATCH", "/api/todos/td_000000000000", { body: { status: "done" } })).status, 401);
  assert.equal((await call("GET", "/api/todos")).status, 200);
});

test("/api/todos CRUD round-trip, comments, and complete", async () => {
  const created = await call("POST", "/api/todos", { title: "Review PR", ownerType: "agent", assignee: "backend-dev", priority: "p1", project: "switchboard", section: "This Week" });
  assert.equal(created.status, 201, created.text);
  const id = created.json.todo.id;
  assert.match(id, /^td_/);

  const personal = await call("POST", "/api/todos", { title: "Personal errand" });
  assert.equal(personal.json.todo.ownerType, "personal");

  const list = await call("GET", "/api/todos?owner=agent");
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.todos.map((t: any) => t.id), [id]);
  assert.ok(list.json.total >= 1);
  assert.ok(list.json.summary.byOwner.agent >= 1);

  // missing assignee on an agent task is a 400
  assert.equal((await call("POST", "/api/todos", { title: "no owner", ownerType: "agent" })).status, 400);
  // bad id is a 400
  assert.equal((await call("GET", "/api/todos/nope")).status, 400);

  const patched = await call("PATCH", `/api/todos/${id}`, { status: "in_progress", priority: "p0" });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.todo.status, "in_progress");
  assert.equal(patched.json.todo.priority, "p0");

  const comment = await call("POST", `/api/todos/${id}/comments`, { author: "backend-dev", body: "on it" });
  assert.equal(comment.status, 201, comment.text);
  const comments = await call("GET", `/api/todos/${id}/comments`);
  assert.equal(comments.json.comments.length, 1);
  assert.equal(comments.json.comments[0].author, "backend-dev");

  const done = await call("PATCH", `/api/todos/${id}`, { status: "done" });
  assert.equal(done.json.todo.status, "done");
  assert.ok(done.json.todo.completedAt);

  assert.equal((await call("DELETE", `/api/todos/${id}`)).status, 200);
  assert.equal((await call("GET", `/api/todos/${id}`)).status, 404);
});

test("/api/todos refuses a stored secret and scrubs on read", async () => {
  const leak = await call("POST", "/api/todos", { title: `token ${SECRET}` });
  assert.equal(leak.status, 422, leak.text);
  assert.equal(leak.text.includes(SECRET), false, "the refused response must not echo the value");

  const ok = await call("POST", "/api/todos", { title: "ok", ownerType: "personal" });
  const leakComment = await call("POST", `/api/todos/${ok.json.todo.id}/comments`, { author: "tyler", body: `key ghp_${"a".repeat(36)}` });
  assert.equal(leakComment.status, 422);

  // Plant a raw row directly in the DB (as a legacy/other-writer value would be) and prove the
  // read path scrubs it before it can leave the process.
  const db = new DatabaseSync(join(home.root, ".switchboard", "todos.db"));
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO todos(id,title,description,project,section,owner_type,assignee,status,priority,due_date,created_by,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
  ).run("td_00000000dead", "planted", `leak ${SECRET}`, "General", "Today", "personal", "tyler", "todo", "p2", null, "tyler", now, now);
  db.close();

  const read = await call("GET", "/api/todos");
  assert.equal(read.status, 200);
  assert.equal(read.text.includes(SECRET), false, "read path must scrub the planted value");
  assert.match(read.text, /\[REDACTED:secret\]/);
});

test("no /api/todos response ever contained the secret value", () => {
  assert.ok(seen.length > 0);
  for (const body of seen) assert.equal(body.includes(SECRET), false);
});
