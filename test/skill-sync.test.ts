import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import YAML from "yaml";
import { initHome } from "../src/home.js";
import { KeychainStore } from "../src/secrets/keychain.js";
import { Switchboard } from "../src/server.js";
import { runHook } from "../src/context.js";
import { hermesManagedNames, readOnlyDeps, skillSyncLocations, switchboardDeps, syncSkills, SkillSyncReport } from "../src/skill-sync.js";
import { tempKeychain, writeTestManifest } from "./helpers.js";

const VALUE = "sb-dummy-skillsync-" + "c0de".repeat(5);
let kc: ReturnType<typeof tempKeychain>;
let store: KeychainStore;

before(async () => {
  kc = tempKeychain();
  store = new KeychainStore(kc.path);
  await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, VALUE);
});

after(() => kc?.cleanup());

function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "sb-skillsync-"));
  const root = join(base, "home");
  initHome(root);
  writeTestManifest(root);
  const claude = join(base, "claude", "skills");
  const codex = join(base, "codex", "skills");
  const hermesHome = join(base, "hermes");
  const hermes = join(hermesHome, "skills");
  for (const d of [claude, codex, hermes]) mkdirSync(d, { recursive: true });
  for (const d of [claude, codex]) symlinkSync(join(root, "skills", "switchboard-handoff"), join(d, "switchboard-handoff"));
  writeFileSync(join(hermesHome, "config.yaml"), YAML.stringify({ skills: { external_dirs: [join(root, "skills")] } }));
  const env = { CLAUDE_CONFIG_DIR: join(base, "claude"), CODEX_HOME: join(base, "codex"), HERMES_HOME: hermesHome };
  const sb = new Switchboard({ root, store });
  return {
    base,
    root,
    claude,
    codex,
    hermes,
    hermesHome,
    env,
    sb,
    sync: (o: { dryRun?: boolean } = {}) => syncSkills(switchboardDeps(sb), { env, ...o }),
    cleanup: () => {
      sb.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

function skill(dir: string, name: string, body: string, extra: Record<string, string> = {}): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "SKILL.md"), `---\nname: ${name}\ndescription: test skill\n---\n\n${body}\n`);
  for (const [f, c] of Object.entries(extra)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), c);
  }
  return d;
}

function age(path: string, minutesAgo: number): void {
  const t = (Date.now() - minutesAgo * 60_000) / 1000;
  utimesSync(path, t, t);
}

const isLinkTo = (p: string, target: string) => lstatSync(p).isSymbolicLink() && readlinkSync(p) === target;
const kinds = (r: SkillSyncReport) => r.actions.filter((a) => a.kind !== "keep").map((a) => `${a.kind} ${a.harness}/${a.name}`);
const md = (dir: string, name: string) => readFileSync(join(dir, name, "SKILL.md"), "utf8");

function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const st = lstatSync(p);
      out.push(`${p} ${st.isSymbolicLink() ? `-> ${readlinkSync(p)}` : st.isFile() ? readFileSync(p, "utf8") : "dir"}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

test("skillSyncLocations covers the flat harness dirs plus nested Hermes", () => {
  const locs = skillSyncLocations({ CLAUDE_CONFIG_DIR: "/x/claude", CODEX_HOME: "/x/codex", HERMES_HOME: "/x/hermes" });
  assert.deepEqual(locs.find((l) => l.harness === "claude-code"), { harness: "claude-code", dir: "/x/claude/skills", layout: "flat" });
  assert.deepEqual(locs.find((l) => l.harness === "hermes"), { harness: "hermes", dir: "/x/hermes/skills", layout: "nested" });
});

test("a new harness skill is imported into Home, linked back, and linked into the other harnesses", async () => {
  const s = sandbox();
  try {
    skill(s.claude, "new-one", "Made in Claude.", { "references/notes.md": "ref" });
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["import claude-code/new-one"]);
    assert.match(md(join(s.root, "skills"), "new-one"), /Made in Claude/);
    assert.equal(readFileSync(join(s.root, "skills", "new-one", "references", "notes.md"), "utf8"), "ref");
    assert.ok(isLinkTo(join(s.claude, "new-one"), join(s.root, "skills", "new-one")));
    assert.ok(isLinkTo(join(s.codex, "new-one"), join(s.root, "skills", "new-one")), "linked out to codex too");
    assert.ok(r.healed["codex"].includes("new-one"));
    assert.ok(r.backups && existsSync(join(r.backups, "claude-code", "new-one", "SKILL.md")), "original kept as a backup");
    assert.deepEqual(kinds(await s.sync()), [], "second run is a no-op");
  } finally {
    s.cleanup();
  }
});

test("an identical copy becomes a link; a non-skill folder and foreign links are left alone", async () => {
  const s = sandbox();
  try {
    skill(join(s.root, "skills"), "same", "Same text.");
    skill(s.claude, "same", "Same text.");
    mkdirSync(join(s.claude, "synced", "bucket"), { recursive: true });
    writeFileSync(join(s.claude, "synced", "manifest.json"), "{}");
    mkdirSync(join(s.base, "elsewhere", "composio"), { recursive: true });
    symlinkSync(join(s.base, "elsewhere", "composio"), join(s.claude, "composio"));
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["link claude-code/same"]);
    assert.ok(isLinkTo(join(s.claude, "same"), join(s.root, "skills", "same")));
    assert.ok(lstatSync(join(s.claude, "synced")).isDirectory() && !existsSync(join(s.root, "skills", "synced")));
    assert.ok(r.skipped.some((x) => x.name === "synced" && /no SKILL\.md/.test(x.reason)));
    assert.ok(r.skipped.some((x) => x.name === "composio" && /something else/.test(x.reason)));
    assert.equal(readlinkSync(join(s.claude, "composio")), join(s.base, "elsewhere", "composio"));
  } finally {
    s.cleanup();
  }
});

test("local data stays in the harness folder: first contact keeps people.md out of Home", async () => {
  const s = sandbox();
  try {
    skill(join(s.root, "skills"), "contacts", "Find people.");
    skill(s.claude, "contacts", "Find people.", { "people.md": "Jane Roe, 555-0100", ".runs/log": "x" });
    const r = await s.sync();
    assert.deepEqual(kinds(r), []);
    const keep = r.actions.find((a) => a.name === "contacts")!;
    assert.equal(keep.mode, "mirror");
    assert.deepEqual(keep.local, [".runs", "people.md"]);
    assert.ok(lstatSync(join(s.claude, "contacts")).isDirectory(), "kept as a real folder");
    assert.ok(!existsSync(join(s.root, "skills", "contacts", "people.md")));
    assert.deepEqual(kinds(await s.sync()), []);
  } finally {
    s.cleanup();
  }
});

test("only the harness copy changed: it is imported; only Home changed: the harness copy follows", async () => {
  const s = sandbox();
  try {
    skill(join(s.root, "skills"), "brief", "v1");
    skill(s.claude, "brief", "v1", { ".runs/state": "local" });
    await s.sync();
    writeFileSync(join(s.claude, "brief", "SKILL.md"), "---\nname: brief\ndescription: test skill\n---\n\nv2 from Claude\n");
    let r = await s.sync();
    assert.deepEqual(kinds(r), ["import claude-code/brief"]);
    assert.match(md(join(s.root, "skills"), "brief"), /v2 from Claude/);
    assert.ok(!existsSync(join(s.root, "skills", "brief", ".runs")), "runtime data not imported");
    assert.ok(lstatSync(join(s.claude, "brief")).isDirectory());

    writeFileSync(join(s.root, "skills", "brief", "SKILL.md"), "---\nname: brief\ndescription: test skill\n---\n\nv3 from Home\n");
    r = await s.sync();
    assert.deepEqual(kinds(r), ["mirror claude-code/brief"]);
    assert.match(md(s.claude, "brief"), /v3 from Home/);
    assert.equal(readFileSync(join(s.claude, "brief", ".runs", "state"), "utf8"), "local");
    assert.equal(r.actions.filter((a) => a.kind === "conflict").length, 0);
  } finally {
    s.cleanup();
  }
});

test("Home changed while the harness put back its old copy: the harness folder becomes a link", async () => {
  const s = sandbox();
  try {
    skill(join(s.root, "skills"), "tool", "old");
    skill(s.claude, "tool", "old");
    await s.sync();
    assert.ok(lstatSync(join(s.claude, "tool")).isSymbolicLink());
    rmSync(join(s.claude, "tool"));
    skill(s.claude, "tool", "old");
    writeFileSync(join(s.root, "skills", "tool", "SKILL.md"), "---\nname: tool\ndescription: test skill\n---\n\nnew in Home\n");
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["link claude-code/tool"]);
    assert.match(r.actions[0].reason, /Home has a newer edit/);
    assert.match(md(s.claude, "tool"), /new in Home/);
  } finally {
    s.cleanup();
  }
});

test("both changed: newer wins, loser backed up, exactly one Inbox card, and the decision is applied next sync", async () => {
  const s = sandbox();
  try {
    skill(join(s.root, "skills"), "plan", "base");
    skill(s.claude, "plan", "base", { ".runs/x": "1" });
    await s.sync();
    const homeMd = join(s.root, "skills", "plan", "SKILL.md");
    writeFileSync(homeMd, "---\nname: plan\ndescription: test skill\n---\n\nHome edit\n");
    age(homeMd, 30);
    writeFileSync(join(s.claude, "plan", "SKILL.md"), "---\nname: plan\ndescription: test skill\n---\n\nClaude edit\n");

    let r = await s.sync();
    assert.deepEqual(kinds(r), ["conflict claude-code/plan"]);
    const c = r.actions[0];
    assert.equal(c.winner, "harness");
    assert.match(md(join(s.root, "skills"), "plan"), /Claude edit/);
    assert.match(readFileSync(join(r.backups!, "home", "plan", "SKILL.md"), "utf8"), /Home edit/, "loser backed up");
    const open = s.sb.inbox.list("open");
    assert.equal(open.length, 1);
    assert.equal(open[0].id, c.card);
    assert.deepEqual(open[0].options.map((o) => o.label), ["Keep the claude-code version", "Keep the Home version", "I'll merge them myself"]);

    r = await s.sync();
    assert.deepEqual(kinds(r), [], "no second card, nothing to do while the card is open");
    assert.equal(s.sb.inbox.list("open").length, 1);

    await s.sb.inboxDecide(c.card!, { decision: "2" });
    r = await s.sync();
    assert.deepEqual(kinds(r), ["decision claude-code/plan", "mirror claude-code/plan"]);
    assert.match(md(join(s.root, "skills"), "plan"), /Home edit/);
    assert.match(md(s.claude, "plan"), /Home edit/);
    assert.equal(readFileSync(join(s.claude, "plan", ".runs", "x"), "utf8"), "1");
    assert.equal(r.pending.length, 0);
    assert.deepEqual(kinds(await s.sync()), []);
  } finally {
    s.cleanup();
  }
});

test("never-synced copies that differ: the newer copy wins and one card opens", async () => {
  const s = sandbox();
  try {
    const home = skill(join(s.root, "skills"), "radar", "home version");
    age(join(home, "SKILL.md"), 60);
    skill(s.claude, "radar", "claude version");
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["conflict claude-code/radar"]);
    assert.match(md(join(s.root, "skills"), "radar"), /claude version/);
    assert.ok(lstatSync(join(s.claude, "radar")).isSymbolicLink());
    assert.equal(s.sb.inbox.list("open").length, 1);
    await s.sb.inboxDecide(r.actions[0].card!, { decision: "1" });
    const r2 = await s.sync();
    assert.deepEqual(kinds(r2), ["decision claude-code/radar"]);
    assert.match(md(join(s.root, "skills"), "radar"), /claude version/);
  } finally {
    s.cleanup();
  }
});

test("the same new skill in two harnesses resolves in a fixed order (claude-code, then codex)", async () => {
  const s = sandbox();
  try {
    const a = skill(s.claude, "dup", "claude take");
    age(join(a, "SKILL.md"), 10);
    skill(s.codex, "dup", "codex take");
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["import claude-code/dup", "conflict codex/dup"]);
    assert.match(md(join(s.root, "skills"), "dup"), /codex take/, "newer copy wins");
    assert.match(readFileSync(join(r.backups!, "home", "dup", "SKILL.md"), "utf8"), /claude take/);
    assert.equal(s.sb.inbox.list("open").length, 1);
    assert.ok(isLinkTo(join(s.claude, "dup"), join(s.root, "skills", "dup")));
    assert.ok(isLinkTo(join(s.codex, "dup"), join(s.root, "skills", "dup")));
  } finally {
    s.cleanup();
  }
});

test("Hermes: bundled, hub-installed and shipped skills are skipped; a user skill is imported and symlinked", async () => {
  const s = sandbox();
  try {
    writeFileSync(join(s.hermes, ".bundled_manifest"), "bundled-one:abc123\n");
    mkdirSync(join(s.hermes, ".hub"), { recursive: true });
    writeFileSync(join(s.hermes, ".hub", "lock.json"), JSON.stringify({ version: 1, installed: { "hub-one": { install_path: "creative/hub-one" } } }));
    const agent = join(s.hermesHome, "hermes-agent");
    skill(join(agent, "optional-skills", "research"), "optional-one", "optional");
    skill(join(agent, "skills", "old"), "dropped-builtin", "shipped once");
    const git = (...a: string[]) => spawnSync("git", ["-C", agent, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "ship");
    git("rm", "-rq", "skills/old");
    git("commit", "-qm", "drop");
    for (const n of ["bundled-one", "hub-one", "optional-one", "dropped-builtin"]) skill(join(s.hermes, "creative"), n, "built in");
    skill(join(s.hermes, "productivity"), "my-hermes-skill", "Tyler made this in Hermes.");
    skill(join(s.hermes, "mlops", "evaluation"), "deep-user-skill", "nested two levels");
    assert.ok(hermesManagedNames(s.hermes).has("hub-one"));

    const r = await s.sync();
    assert.deepEqual(kinds(r).sort(), ["import hermes/deep-user-skill", "import hermes/my-hermes-skill"]);
    assert.deepEqual(r.skipped.filter((x) => x.harness === "hermes").map((x) => x.name).sort(), ["bundled-one", "dropped-builtin", "hub-one", "optional-one"]);
    for (const n of ["bundled-one", "hub-one", "optional-one", "dropped-builtin"]) {
      assert.ok(!existsSync(join(s.root, "skills", n)));
      assert.ok(lstatSync(join(s.hermes, "creative", n)).isDirectory());
    }
    assert.ok(isLinkTo(join(s.hermes, "productivity", "my-hermes-skill"), join(s.root, "skills", "my-hermes-skill")));
    assert.ok(isLinkTo(join(s.claude, "my-hermes-skill"), join(s.root, "skills", "my-hermes-skill")), "a Hermes skill reaches Claude");
    assert.deepEqual(kinds(await s.sync()), []);
  } finally {
    s.cleanup();
  }
});

test("a harness dir not wired to this Home is never touched", async () => {
  const s = sandbox();
  try {
    rmSync(join(s.codex, "switchboard-handoff"));
    writeFileSync(join(s.hermesHome, "config.yaml"), "skills:\n  external_dirs: [/somewhere/else]\n");
    skill(s.codex, "codex-only", "x");
    skill(join(s.hermes, "cat"), "hermes-only", "x");
    const r = await s.sync();
    assert.deepEqual(kinds(r), []);
    assert.deepEqual(r.locations.filter((l) => !l.wired).map((l) => l.harness).sort(), ["codex", "cursor", "hermes"]);
    assert.ok(lstatSync(join(s.codex, "codex-only")).isDirectory());
  } finally {
    s.cleanup();
  }
});

test("a skill holding a secret value or a token is refused and left where it is", async () => {
  const s = sandbox();
  try {
    skill(s.claude, "leaky", `Use token ${VALUE} for the API.`);
    skill(s.claude, "tokeny", "", { "scripts/run.sh": `export GH=ghp_${"a".repeat(36)}\n` });
    skill(s.claude, "unscannable", "", { "assets/big.txt": "x".repeat(1024 * 1024 + 1) });
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["refuse claude-code/leaky", "refuse claude-code/tokeny", "refuse claude-code/unscannable"]);
    for (const a of r.actions) assert.doesNotMatch(a.reason, new RegExp(VALUE));
    assert.match(r.actions[0].reason, /stored secret value/);
    assert.match(r.actions[1].reason, /credential pattern/);
    assert.match(r.actions[2].reason, /too large to scan/);
    assert.ok(!existsSync(join(s.root, "skills", "unscannable")));
    assert.ok(!existsSync(join(s.root, "skills", "leaky")) && !existsSync(join(s.root, "skills", "tokeny")));
    assert.ok(lstatSync(join(s.claude, "leaky")).isDirectory());
    assert.doesNotMatch(readFileSync(join(s.root, ".switchboard", "audit.jsonl"), "utf8"), new RegExp(VALUE));
  } finally {
    s.cleanup();
  }
});

test("a skills dir inside a git repo keeps real folders (synced file by file, never replaced by links)", async () => {
  const s = sandbox();
  try {
    spawnSync("git", ["init", "-q", join(s.base, "codex")]);
    skill(join(s.root, "skills"), "shared", "same");
    skill(s.codex, "shared", "same");
    skill(s.codex, "fresh", "new in codex");
    const r = await s.sync();
    assert.deepEqual(kinds(r), ["import codex/fresh"]);
    const loc = r.locations.find((l) => l.harness === "codex")!;
    assert.equal(loc.gitRepo, realpathSync(join(s.base, "codex")));
    assert.ok(lstatSync(join(s.codex, "shared")).isDirectory());
    assert.ok(lstatSync(join(s.codex, "fresh")).isDirectory());
    assert.match(md(join(s.root, "skills"), "fresh"), /new in codex/);
    assert.deepEqual(kinds(await s.sync()), []);
  } finally {
    s.cleanup();
  }
});

test("dry run (and the read-only deps) change nothing on disk", async () => {
  const s = sandbox();
  try {
    skill(s.claude, "new-one", "x");
    skill(join(s.root, "skills"), "same", "y");
    skill(s.claude, "same", "y");
    skill(join(s.hermes, "cat"), "hermes-new", "z");
    const before = listing(s.base);
    const r = await syncSkills(await readOnlyDeps(s.root, { SWITCHBOARD_KEYCHAIN: kc.path }), { env: s.env, dryRun: true });
    assert.deepEqual(kinds(r), ["import claude-code/new-one", "link claude-code/same", "import hermes/hermes-new"]);
    assert.deepEqual(listing(s.base), before);
    assert.ok(!existsSync(join(s.root, ".switchboard", "skill-sync.json")));
  } finally {
    s.cleanup();
  }
});

test("SWITCHBOARD_SKILL_SYNC=off disables the pass", async () => {
  const s = sandbox();
  try {
    skill(s.claude, "new-one", "x");
    const r = await syncSkills(switchboardDeps(s.sb), { env: { ...s.env, SWITCHBOARD_SKILL_SYNC: "off" } });
    assert.deepEqual(r.actions, []);
    assert.ok(lstatSync(join(s.claude, "new-one")).isDirectory());
  } finally {
    s.cleanup();
  }
});

test("the SessionStart hook imports a skill another harness wrote and says so", async () => {
  const s = sandbox();
  try {
    writeFileSync(join(s.root, "secrets.manifest.yaml"), "version: 1\nsecrets: []\n");
    skill(s.claude, "from-claude", "Claude wrote this before hitting its limit.");
    const sources = { claudeDir: join(s.base, "nope-claude"), codexDir: join(s.base, "nope-codex"), hermesDir: join(s.base, "nope-hermes") };
    const text = await runHook(s.root, "hermes", { hook_event_name: "SessionStart", session_id: "h1", cwd: s.base }, { env: s.env, sources });
    assert.match(text, /imported 1 skill\(s\).*from-claude \(from claude-code\)/);
    assert.ok(existsSync(join(s.root, "skills", "from-claude", "SKILL.md")));
    assert.ok(lstatSync(join(s.claude, "from-claude")).isSymbolicLink());
  } finally {
    s.cleanup();
  }
});
