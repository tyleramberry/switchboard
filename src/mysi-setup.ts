/**
 * `switchboard mysi setup`: add the MySI model-key entries to an existing secrets manifest.
 *
 * Only appends fixed, narrow entries (http only, one host, bearer header); an entry that already
 * exists under the same name is left alone. Refuses to touch a manifest whose pin no longer
 * matches, so re-pinning here can never bless someone else's edit. Never reads a secret value.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import YAML from "yaml";
import { homePaths, NOUS_MANIFEST_ENTRY, OPENROUTER_MANIFEST_ENTRY } from "./home.js";
import { parseManifest, pinPathFor, verifyManifestPin, writeManifestPin } from "./manifest.js";
import { DoctorFinding, lintManifest, runDoctor } from "./doctor.js";

export const MYSI_KEY_PROVIDERS = {
  openrouter: { name: "OPENROUTER_API_KEY", entry: OPENROUTER_MANIFEST_ENTRY },
  nous: { name: "NOUS_API_KEY", entry: NOUS_MANIFEST_ENTRY },
} as const;
export type KeyProvider = keyof typeof MYSI_KEY_PROVIDERS;

export interface MysiSetupResult {
  manifest: string;
  added: string[];
  existing: string[];
  /** sha256 written by the re-pin, or null when nothing changed. */
  pinned: string | null;
  /** True when the manifest had no pin before this run (review the Home git diff). */
  wasUnpinned: boolean;
  findings: DoctorFinding[];
}

/** Append entries as text when the result parses to the same old entries plus the new ones; else edit the YAML document. */
export function appendManifestEntries(text: string, entries: string[]): string {
  const old = YAML.parse(text) ?? {};
  const added = entries.map((e) => YAML.parse(e)[0]);
  const expected = JSON.stringify({ ...old, secrets: [...(Array.isArray(old.secrets) ? old.secrets : []), ...added] });
  if (Array.isArray(old.secrets) && old.secrets.length) {
    const candidate = text.replace(/\s*$/, "\n") + entries.join("");
    try {
      if (JSON.stringify(YAML.parse(candidate)) === expected) return candidate;
    } catch {
      /* not a trailing block list: fall through to the document edit */
    }
  }
  const doc = YAML.parseDocument(text);
  if (YAML.isSeq(doc.get("secrets")) && (doc.get("secrets") as YAML.YAMLSeq).items.length) {
    for (const a of added) doc.addIn(["secrets"], doc.createNode(a));
  } else doc.set("secrets", doc.createNode([...(Array.isArray(old.secrets) ? old.secrets : []), ...added]));
  const out = doc.toString();
  if (JSON.stringify(YAML.parse(out)) !== expected) throw new Error("could not add the MySI entries without changing other manifest content; add them by hand");
  return out;
}

export function mysiSetup(root: string, opts: { providers?: KeyProvider[]; env?: NodeJS.ProcessEnv } = {}): MysiSetupResult {
  const path = homePaths(root).manifest;
  if (!existsSync(path)) throw new Error(`no manifest at ${path}; run \`switchboard init\` first`);
  const wasUnpinned = !existsSync(pinPathFor(path));
  verifyManifestPin(path);
  const text = readFileSync(path, "utf8");
  const current = parseManifest(text);
  const wanted = [...new Set(opts.providers?.length ? opts.providers : (["openrouter"] as KeyProvider[]))].map((p) => MYSI_KEY_PROVIDERS[p]);
  const missing = wanted.filter((w) => !current.secrets.some((s) => s.name === w.name));
  const res: MysiSetupResult = {
    manifest: path,
    added: missing.map((m) => m.name),
    existing: wanted.filter((w) => !missing.includes(w)).map((w) => w.name),
    pinned: null,
    wasUnpinned,
    findings: [],
  };
  if (missing.length) {
    const next = appendManifestEntries(text, missing.map((m) => m.entry));
    const errors = lintManifest(parseManifest(next), opts.env).filter((f) => f.severity === "error" && res.added.includes(f.secret ?? ""));
    if (errors.length) throw new Error(`refusing to add entries doctor rejects: ${errors.map((f) => f.message).join("; ")}`);
    writeFileSync(path, next);
    res.pinned = writeManifestPin(path);
  }
  res.findings = runDoctor(path, opts.env);
  return res;
}
