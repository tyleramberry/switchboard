import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { SecretStore, SecretRef, SecretStoreError } from "./store.js";

/**
 * 1Password CLI (`op`) backend for Switchboard secrets.
 *
 * Design rules (see docs/sprint-6-architecture.md §5, S1/S2):
 * - `spawn(..., { shell: false })` only, with a cleaned environment.
 * - A secret VALUE is never placed on a command line: reads use `op read
 *   op://<vault>/<item>/<field>`, writes pipe an item JSON template to `op item
 *   create -` / `op item edit` on stdin. argv is world-readable via `ps`.
 * - Errors are actionable (missing binary, not signed in, Touch ID required) and
 *   never echo a value: any value that could appear in `op`'s own error output is
 *   redacted before the error leaves this module.
 *
 * SecretRef mapping:
 *   service -> 1Password vault   (default "Switchboard")
 *   account -> item name, or a full `op://vault/item/field` reference
 *   field   -> "credential" (the API_CREDENTIAL field), unless `account` is a
 *              full op:// reference that names its own field
 */

export const DEFAULT_VAULT = "Switchboard";
export const DEFAULT_FIELD = "credential";

/** Where `op` usually lives when PATH lookup is unavailable (launchd, cron). */
const FALLBACK_BINS = ["/opt/homebrew/bin/op", "/usr/local/bin/op"];
const DEFAULT_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * Env vars that are safe and necessary to hand to `op` (auth/session only, never a
 * Switchboard secret value). Everything else in process.env is dropped.
 */
const OP_ENV_PASSTHROUGH = [
  "OP_SERVICE_ACCOUNT_TOKEN",
  "OP_CONNECT_HOST",
  "OP_CONNECT_TOKEN",
  "OP_ACCOUNT",
  "OP_BIOMETRIC_UNLOCK_ENABLED",
  "OP_CACHE",
];

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function isExecutable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the `op` binary. `SWITCHBOARD_OP_BIN` wins (used by tests to point at a
 * mock `op`); otherwise PATH; otherwise the usual Homebrew install dirs. Returns
 * null when no usable binary is found, so callers can raise an actionable error
 * instead of an opaque ENOENT.
 */
export function resolveOpBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.SWITCHBOARD_OP_BIN?.trim();
  if (explicit) return isExecutable(explicit) ? explicit : null;
  for (const dir of (env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const cand = join(dir, "op");
    if (isExecutable(cand)) return cand;
  }
  for (const cand of FALLBACK_BINS) if (isExecutable(cand)) return cand;
  return null;
}

/** The path the operator asked for, for error messages. */
function configuredBin(env: NodeJS.ProcessEnv): string | undefined {
  const explicit = env.SWITCHBOARD_OP_BIN?.trim();
  return explicit || undefined;
}

export function opNotFoundMessage(env: NodeJS.ProcessEnv = process.env): string {
  const configured = configuredBin(env);
  return (
    `1Password CLI (op) not found${configured ? ` at ${configured} (SWITCHBOARD_OP_BIN)` : ""}. ` +
    `Install it (\`brew install 1password-cli\`), put it on PATH, or set SWITCHBOARD_OP_BIN to its full path.`
  );
}

/** Minimal, clean environment for the `op` child process. */
export function opChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {
    PATH: env.PATH && env.PATH.trim() ? env.PATH : DEFAULT_PATH,
    HOME: env.HOME && env.HOME.trim() ? env.HOME : homedir(),
    LANG: env.LANG || "en_US.UTF-8",
  };
  for (const k of OP_ENV_PASSTHROUGH) if (env[k]) out[k] = env[k];
  return out;
}

interface RefParts {
  /** Canonical op:// reference used for reads. */
  uri: string;
  vault: string;
  item: string;
  field: string;
}

const URI_RE = /^op:\/\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/;

/** op error text that means "the item/field simply is not there". */
const NOT_FOUND_RE =
  /isn't an item|is not an item|isn't a field|is not a field|could not find|not found|no such|doesn't exist|no item named|no field named/i;
const SIGNED_OUT_RE =
  /not currently signed in|not signed in|are you signed in|sign in|session (?:has )?expired|no accounts? (?:found|configured|signed in)/i;
const BIOMETRIC_RE =
  /biometric|touch ?id|approve (?:the )?(?:request|prompt)|authentication (?:was )?(?:cancel|required|denied)/i;

function firstLine(s: string): string {
  return (s.trim().split(/\r?\n/, 1)[0] ?? "").trim();
}

function run(bin: string, args: string[], opts: { env: NodeJS.ProcessEnv; stdin?: string }): Promise<RunResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { shell: false, stdio: ["pipe", "pipe", "pipe"], env: opts.env });
    } catch (e) {
      resolve({ code: -1, stdout: "", stderr: (e as Error).message });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (r: RunResult) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    // A missing binary surfaces here; make it actionable via code -1 + the message.
    child.on("error", (e: NodeJS.ErrnoException) => finish({ code: -1, stdout, stderr: stderr || e.message }));
    child.on("close", (code) => finish({ code: code ?? -1, stdout, stderr }));
    child.stdin.on("error", () => {
      /* ignore EPIPE when op exits before reading stdin */
    });
    child.stdin.end(opts.stdin ?? "");
  });
}

/** Replace any occurrence of a known value so it can never reach a log or a caller. */
function redact(text: string, ...values: string[]): string {
  let out = text;
  for (const v of values) if (v && v.length >= 4) out = out.split(v).join("[redacted]");
  return out;
}

export interface OnePasswordOptions {
  /** Environment used to resolve `op` and its auth. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
}

export class OnePasswordStore implements SecretStore {
  readonly kind = "1password";
  private readonly env: NodeJS.ProcessEnv;

  constructor(opts: OnePasswordOptions = {}) {
    this.env = opts.env ?? process.env;
  }

  /** Map a SecretRef onto 1Password's vault/item/field coordinates. */
  private refInfo(ref: SecretRef): RefParts {
    const account = (ref.account ?? "").trim();
    if (account.startsWith("op://")) {
      const m = URI_RE.exec(account);
      if (!m) {
        throw new SecretStoreError(
          `invalid 1Password reference for ${ref.name}: '${account}' (expected op://vault/item/field)`,
        );
      }
      return { uri: account, vault: m[1], item: m[2], field: m[3] ?? DEFAULT_FIELD };
    }
    const vault = (ref.service ?? "").trim() || DEFAULT_VAULT;
    if (!account) {
      throw new SecretStoreError(
        `1Password secret ${ref.name} has no item name (set 'account' in secrets.manifest.yaml)`,
      );
    }
    return { uri: `op://${vault}/${account}/${DEFAULT_FIELD}`, vault, item: account, field: DEFAULT_FIELD };
  }

  private async exec(args: string[], stdin?: string): Promise<RunResult> {
    const bin = resolveOpBin(this.env);
    if (!bin) throw new SecretStoreError(opNotFoundMessage(this.env));
    return run(bin, args, { env: opChildEnv(this.env), stdin });
  }

  private error(action: string, ref: SecretRef, r: RunResult, value?: string): SecretStoreError {
    const detail = redact(firstLine(r.stderr || r.stdout), value ?? "");
    if (SIGNED_OUT_RE.test(r.stderr + r.stdout)) {
      return new SecretStoreError(
        `1Password is not signed in (op ${action} for ${ref.name} failed): ${detail}. ` +
          `Run \`op signin\` (Touch ID may be required) and retry.`,
      );
    }
    if (BIOMETRIC_RE.test(r.stderr + r.stdout)) {
      return new SecretStoreError(
        `1Password needs interactive approval (op ${action} for ${ref.name} failed): ${detail}. ` +
          `Approve the Touch ID prompt, or run \`op signin\`.`,
      );
    }
    return new SecretStoreError(
      `op ${action} failed for ${ref.name} (exit ${r.code})${detail ? ": " + detail : ""}`,
    );
  }

  async get(ref: SecretRef): Promise<string | null> {
    const p = this.refInfo(ref);
    const r = await this.exec(["read", p.uri]);
    if (r.code === 0) return r.stdout.replace(/\r?\n$/, "");
    // A real "absent" exit code is >0; -1 means op never ran (spawn failure).
    if (r.code > 0 && (NOT_FOUND_RE.test(r.stderr) || NOT_FOUND_RE.test(r.stdout))) return null;
    throw this.error("read", ref, r);
  }

  async has(ref: SecretRef): Promise<boolean> {
    return (await this.get(ref)) !== null;
  }

  async set(ref: SecretRef, value: string): Promise<void> {
    const p = this.refInfo(ref);
    // Does the item already exist? (Names are not secret values.)
    const existing = await this.exec(["item", "get", p.item, "--vault", p.vault, "--format", "json"]);
    const itemAbsent = existing.code > 0 && NOT_FOUND_RE.test(existing.stderr + existing.stdout);
    if (existing.code !== 0 && !itemAbsent) {
      throw this.error("item get", ref, existing, value);
    }

    if (existing.code === 0) {
      let doc: ItemDocument;
      try {
        doc = JSON.parse(existing.stdout) as ItemDocument;
      } catch {
        throw new SecretStoreError(`op item get returned unparsable JSON for ${ref.name}; cannot update it safely`);
      }
      const r = await this.exec(
        ["item", "edit", p.item, "--vault", p.vault],
        JSON.stringify(upsertField(doc, p.field, value)),
      );
      if (r.code !== 0) throw this.error("item edit", ref, r, value);
      return;
    }

    const created = {
      title: p.item,
      category: "API_CREDENTIAL",
      fields: [{ id: p.field, label: p.field, type: "CONCEALED", value }],
    };
    // `op item create --vault <v> -` reads an item JSON template from stdin.
    const r = await this.exec(["item", "create", "--vault", p.vault, "-"], JSON.stringify(created));
    if (r.code !== 0) throw this.error("item create", ref, r, value);
    // op can exit 0 without persisting; confirm by reading back (never echoes the value).
    if (!(await this.has(ref))) {
      throw new SecretStoreError(`op item create reported success but ${ref.name} could not be read back`);
    }
  }

  async delete(ref: SecretRef): Promise<boolean> {
    const p = this.refInfo(ref);
    const r = await this.exec(["item", "delete", p.item, "--vault", p.vault]);
    if (r.code === 0) return true;
    if (r.code > 0 && (NOT_FOUND_RE.test(r.stderr) || NOT_FOUND_RE.test(r.stdout))) return false;
    throw this.error("item delete", ref, r);
  }
}

interface ItemField {
  id?: string;
  label?: string;
  type?: string;
  value?: string;
  [k: string]: unknown;
}

interface ItemDocument {
  title?: string;
  fields?: ItemField[];
  [k: string]: unknown;
}

/** Set (or add) a concealed field in an item JSON document from `op item get`. */
function upsertField(doc: ItemDocument, field: string, value: string): ItemDocument {
  const fields: ItemField[] = Array.isArray(doc.fields) ? [...doc.fields] : [];
  const i = fields.findIndex((f) => f && (f.id === field || f.label === field));
  const next: ItemField = { id: field, label: field, type: "CONCEALED", value };
  if (i >= 0) fields[i] = { ...fields[i], ...next };
  else fields.push(next);
  return { ...doc, fields };
}
