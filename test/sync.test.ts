import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initHome } from "../src/home.js";
import { Switchboard } from "../src/server.js";
import { SecretStore } from "../src/secrets/store.js";
import { changedFiles, scanForLeaks, syncInitRemote, syncPull, syncPush, syncRun, syncStatus } from "../src/sync.js";

const IDENT = ["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false"];

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8", shell: false });
}

/** A fake SecretStore: kind must match the manifest's `store` so allValues() reads it. */
class FakeStore implements SecretStore {
  readonly kind = "keychain";
  constructor(private readonly value: string | null = null) {}
  async get(): Promise<string | null> {
    return this.value;
  }
  async has(): Promise<boolean> {
    return this.value !== null;
  }
  async set(): Promise<void> {}
  async delete(): Promise<boolean> {
    return false;
  }
}

function sb(root: string, value: string | null = null): Switchboard {
  return new Switchboard({ root, store: new FakeStore(value) });
}

/** Simulate Mac A (air-home), Mac B (mini-home), and a bare git remote between them. */
function rig(): { base: string; air: string; mini: string; bare: string; cleanup: () => void } {
  const base = mkdtempSync(join(tmpdir(), "sb-sync-"));
  const air = join(base, "air-home");
  const mini = join(base, "mini-home");
  const bare = join(base, "bare.git");
  initHome(air);
  initHome(mini);
  const init = spawnSync("git", ["init", "--bare", "-b", "main", bare], { encoding: "utf8", shell: false });
  assert.equal(init.status, 0, init.stderr);
  syncInitRemote(air, bare);
  syncInitRemote(mini, bare);
  return { base, air, mini, bare, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/** Establish a shared baseline: Mac A commits its scaffold and pushes; Mac B adopts it. */
async function baseline(r: ReturnType<typeof rig>): Promise<void> {
  const a = await syncRun(r.air, { sb: sb(r.air) });
  assert.equal(a.ok, true, a.detail ?? "");
  assert.equal(a.pushed, true, a.detail ?? "");
  const m = await syncPull(r.mini);
  assert.equal(m.ok, true, m.detail ?? "");
  assert.equal(m.updated, true);
}

test("sync: memory note and skill written on Mac A reach Mac B and are searchable", async () => {
  const r = rig();
  try {
    await baseline(r);

    const sbAir = sb(r.air);
    sbAir.memory.write({ title: "Lockstep note", body: "A unique marker: zebraquuxplover", type: "note", tags: ["sync"] });
    sbAir.close();
    mkdirSync(join(r.air, "skills", "synced-skill"), { recursive: true });
    writeFileSync(join(r.air, "skills", "synced-skill", "SKILL.md"), "---\nname: synced-skill\ndescription: synced across Macs.\n---\n\nbody\n");

    const push = await syncPush(r.air, { message: "air: initial", sb: sb(r.air) });
    assert.equal(push.ok, true);
    assert.equal(push.committed, true);
    assert.equal(push.pushed, true, push.detail ?? "");

    // Mac B is one commit behind until it pulls (behind is measured against the last fetch).
    git(r.mini, ["fetch", "origin"]);
    assert.equal(syncStatus(r.mini).behind, 1);

    const pull = await syncPull(r.mini);
    assert.equal(pull.ok, true, pull.detail ?? "");
    assert.equal(pull.updated, true);
    assert.ok(pull.memoryIndex, "memory index should be re-synced after pull");

    // memory_search on Mac B immediately finds the note written on Mac A.
    const sbMini = sb(r.mini);
    const hits = sbMini.memory.search("zebraquuxplover");
    sbMini.close();
    assert.ok(hits.length >= 1, "Mac B must find Mac A's note right after pull");
    assert.ok(hits.some((h) => h.path.includes("lockstep-note")), JSON.stringify(hits));
    assert.ok(existsSync(join(r.mini, "skills", "synced-skill", "SKILL.md")), "skill should sync too");
  } finally {
    r.cleanup();
  }
});

test("sync: a fresh Home adopts an existing remote branch without losing identical files", async () => {
  const r = rig();
  try {
    const a = await syncRun(r.air, { sb: sb(r.air) });
    assert.equal(a.pushed, true, a.detail ?? "");
    // mini has no commits yet; pull must adopt the remote rather than fail on untracked files.
    const m = await syncPull(r.mini);
    assert.equal(m.ok, true, m.detail ?? "");
    assert.equal(m.updated, true);
    assert.equal(syncStatus(r.mini).clean, true);
  } finally {
    r.cleanup();
  }
});

test("sync: bidirectional non-conflicting edits reconcile with syncRun", async () => {
  const r = rig();
  try {
    await baseline(r);

    writeFileSync(join(r.air, "memory", "from-air.md"), "---\ntitle: From Air\ntype: note\ndate: 2026-01-02\n---\n\nair side\n");
    writeFileSync(join(r.mini, "memory", "from-mini.md"), "---\ntitle: From Mini\ntype: note\ndate: 2026-01-02\n---\n\nmini side\n");

    const airRun = await syncRun(r.air, { message: "air: from-air", sb: sb(r.air) });
    assert.equal(airRun.ok, true, airRun.detail ?? "");
    git(r.mini, ["fetch", "origin"]);
    assert.equal(syncStatus(r.mini).behind, 1);

    const miniRun = await syncRun(r.mini, { message: "mini: from-mini", sb: sb(r.mini) });
    assert.equal(miniRun.ok, true, miniRun.detail ?? "");
    assert.equal(miniRun.committed, true, "mini should commit its own edit");
    assert.equal(miniRun.pull?.updated, true, "mini should pull air's commit");
    assert.equal(miniRun.pushed, true);

    assert.ok(!existsSync(join(r.air, "memory", "from-mini.md")), "air has not pulled yet");
    await syncPull(r.air);
    assert.ok(existsSync(join(r.air, "memory", "from-air.md")));
    assert.ok(existsSync(join(r.air, "memory", "from-mini.md")), "air should now have mini's note");
    assert.ok(existsSync(join(r.mini, "memory", "from-air.md")));
    assert.ok(existsSync(join(r.mini, "memory", "from-mini.md")));

    const tree = git(r.bare, ["ls-tree", "-r", "--name-only", "HEAD"]);
    for (const f of ["memory/from-air.md", "memory/from-mini.md", "AGENTS.md"]) {
      assert.ok(tree.stdout.includes(f), `remote should contain ${f}: ${tree.stdout}`);
    }
  } finally {
    r.cleanup();
  }
});

test("sync: a conflicting pull aborts cleanly and reports the conflict", async () => {
  const r = rig();
  try {
    await baseline(r);

    const shared = join(r.air, "memory", "shared.md");
    writeFileSync(shared, "---\ntitle: Shared\ntype: note\ndate: 2026-01-01\n---\n\noriginal\n");
    const p1 = await syncPush(r.air, { sb: sb(r.air) });
    assert.equal(p1.pushed, true, p1.detail ?? "");
    const m1 = await syncPull(r.mini);
    assert.equal(m1.ok, true, m1.detail ?? "");

    // Mac A edits and pushes.
    writeFileSync(shared, "---\ntitle: Shared\ntype: note\ndate: 2026-01-01\n---\n\nAIR VERSION\n");
    const p = await syncPush(r.air, { sb: sb(r.air) });
    assert.equal(p.pushed, true, p.detail ?? "");

    // Mac B edits the same file and commits locally (not pushed).
    const miniShared = join(r.mini, "memory", "shared.md");
    writeFileSync(miniShared, "---\ntitle: Shared\ntype: note\ndate: 2026-01-01\n---\n\nMINI VERSION\n");
    git(r.mini, ["add", "-A"]);
    const c = git(r.mini, [...IDENT, "commit", "-m", "mini local edit"]);
    assert.equal(c.status, 0, c.stderr);

    const pull = await syncPull(r.mini);
    assert.equal(pull.ok, false);
    assert.equal(pull.conflict, true);
    assert.ok(pull.conflictFiles.includes("memory/shared.md"), JSON.stringify(pull.conflictFiles));

    // Home is not corrupted: Mac B still has its own committed content, no rebase in progress.
    assert.match(readFileSync(miniShared, "utf8"), /MINI VERSION/);
    assert.ok(!existsSync(join(r.mini, ".git", "rebase-merge")), "no rebase-merge left behind");
    assert.ok(!existsSync(join(r.mini, ".git", "rebase-apply")), "no rebase-apply left behind");
    const st = git(r.mini, ["status", "--porcelain"]);
    assert.ok(!/^(UU|AA|DD|AU|UA|UD|DU)/m.test(st.stdout), `no unmerged entries: ${st.stdout}`);

    // Mac A's pushed commit is intact on the remote.
    assert.ok(git(r.bare, ["ls-tree", "-r", "--name-only", "HEAD"]).stdout.includes("memory/shared.md"));
  } finally {
    r.cleanup();
  }
});

test("sync: a planted stored secret makes syncPush REFUSE before committing", async () => {
  const r = rig();
  try {
    const secret = "ZZSECRETVALUEZZ123456";
    writeFileSync(join(r.air, "memory", "leak.md"), `---\ntitle: Leak\ntype: note\ndate: 2026-01-01\n---\n\nthe token is ${secret}\n`);

    const res = await syncPush(r.air, { sb: sb(r.air, secret) });
    assert.equal(res.ok, false);
    assert.equal(res.refused, true);
    assert.equal(res.committed, false);
    assert.equal(res.pushed, false);
    assert.ok(res.leaks.some((l) => l.file === "memory/leak.md"), JSON.stringify(res.leaks));

    // Nothing was committed and nothing was left staged.
    assert.notEqual(git(r.air, ["rev-parse", "--verify", "--quiet", "HEAD"]).status, 0, "no commit should exist");
    assert.equal(git(r.air, ["diff", "--cached", "--name-only"]).stdout.trim(), "");
  } finally {
    r.cleanup();
  }
});

test("sync: a credential token pattern makes syncPush REFUSE", async () => {
  const r = rig();
  try {
    const token = "ghp_" + "A".repeat(36);
    writeFileSync(join(r.air, "memory", "token.md"), `---\ntitle: Token\ntype: note\ndate: 2026-01-01\n---\n\nhere: ${token}\n`);
    const res = await syncPush(r.air, { sb: sb(r.air) });
    assert.equal(res.refused, true);
    assert.equal(res.committed, false);
    assert.ok(res.leaks.some((l) => l.file === "memory/token.md"), JSON.stringify(res.leaks));
  } finally {
    r.cleanup();
  }
});

test("sync: .switchboard/ ephemeral files are never committed", async () => {
  const r = rig();
  try {
    const s = sb(r.air);
    s.close(); // creates a real .switchboard/index.db
    writeFileSync(join(r.air, ".switchboard", "audit.jsonl"), "{}\n");
    writeFileSync(join(r.air, "memory", "note.md"), "---\ntitle: Note\ntype: note\ndate: 2026-01-01\n---\n\nhello\n");

    const push = await syncPush(r.air, { sb: sb(r.air) });
    assert.equal(push.pushed, true, push.detail ?? "");

    const tracked = git(r.air, ["ls-files"]).stdout.split("\n");
    assert.ok(!tracked.some((f) => f.startsWith(".switchboard/")), `air tracked: ${tracked.join("|")}`);
    const remoteTree = git(r.bare, ["ls-tree", "-r", "--name-only", "HEAD"]).stdout;
    assert.ok(!remoteTree.includes(".switchboard/"), `remote tree: ${remoteTree}`);
    assert.ok(remoteTree.includes("memory/note.md"));
  } finally {
    r.cleanup();
  }
});

test("sync: scanForLeaks refuses a .switchboard path outright", async () => {
  const r = rig();
  try {
    const leaks = await scanForLeaks(r.air, [".switchboard/index.db"], sb(r.air));
    assert.equal(leaks.length, 1);
    assert.match(leaks[0].reason, /\.switchboard/);
  } finally {
    r.cleanup();
  }
});

test("sync: init-remote initializes, sets the remote, and is idempotent", () => {
  const base = mkdtempSync(join(tmpdir(), "sb-sync-init-"));
  try {
    const root = join(base, "fresh-home");
    const bare = join(base, "bare.git");
    spawnSync("git", ["init", "--bare", "-b", "main", bare], { encoding: "utf8", shell: false });

    const first = syncInitRemote(root, bare);
    assert.equal(first.ok, true);
    assert.equal(first.initialized, true);
    assert.equal(syncInitRemote(root, bare).initialized, false, "second call must not re-init");

    const status = syncStatus(root);
    assert.equal(status.isRepo, true);
    assert.equal(status.remoteUrl, bare);
    assert.equal(status.switchboardIgnored, true);
    assert.equal(status.dbIgnored, true);

    const gi = readFileSync(join(root, ".gitignore"), "utf8");
    assert.match(gi, /\.switchboard\//);
    assert.match(gi, /\*\.db\*/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("sync: changedFiles lists every untracked file and ignores gitignored state", () => {
  const r = rig();
  try {
    writeFileSync(join(r.air, "memory", "a.md"), "x");
    writeFileSync(join(r.air, ".switchboard", "index.db"), "db");
    const files = changedFiles(r.air);
    assert.ok(files.includes("memory/a.md"), JSON.stringify(files));
    assert.ok(files.includes("AGENTS.md"), JSON.stringify(files));
    assert.ok(!files.some((f) => f.startsWith(".switchboard/")), JSON.stringify(files));
  } finally {
    r.cleanup();
  }
});
