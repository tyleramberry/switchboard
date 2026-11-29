/**
 * `switchboard doctor` — lint the secrets manifest and Home health.
 *
 * The red team proved the point of this tool: the LAB test profile (interpreter
 * allowlisted, /usr/bin/curl with args [".*"]) is exactly what doctor flags as
 * ERROR-level before an agent ever runs it. Doctor never reads secret values; it
 * only looks at names, programs, regexes, hosts and pin state.
 */
import { Manifest, SecretSpec, loadManifest, ManifestError } from "./manifest.js";
import { opNotFoundMessage, resolveOpBin } from "./secrets/onepassword.js";

export type Severity = "error" | "warning" | "info";

export interface DoctorFinding {
  severity: Severity;
  secret?: string;
  message: string;
  hint: string;
}

/** Programs that can be told, via arguments, to send data anywhere. */
const RISKY_PROGRAMS = new Set([
  "curl", "wget", "ftp", "sftp", "ftp-url", "http", "https",
  "openssl", "tee", "mail", "sendmail", "logger", "syslog",
]);

/** Arg patterns that match literally anything. */
function isCatchAll(pattern: string): boolean {
  try {
    const re = new RegExp(`^(?:${pattern})$`);
    // probe strings that only a catch-all accepts
    return re.test("-x 1.2.3.4:9 --data @/etc/passwd -K /tmp/x -o /dev/stdout \"'; rm -rf ~\"");
  } catch {
    return true; // broken regex: parse would have refused it anyway
  }
}

function base(program: string): string {
  return program.split("/").pop() ?? program;
}

/** op://vault/item/field (field optional). */
const OP_URI_RE = /^op:\/\/[^/]+\/[^/]+(?:\/[^/]+)?$/;

/**
 * Static checks for `store: 1password` entries. NEVER reads a value: it only
 * resolves the `op` binary and validates the vault/item/field reference shape.
 */
function lintOnePassword(s: SecretSpec, env: NodeJS.ProcessEnv): DoctorFinding[] {
  if (s.store !== "1password") return [];
  const label = s.name;
  const out: DoctorFinding[] = [];
  if (!resolveOpBin(env)) {
    out.push({
      severity: "error",
      secret: label,
      message: opNotFoundMessage(env),
      hint: "install the 1Password CLI, or set SWITCHBOARD_OP_BIN to its full path (doctor only checks availability; it never reads a value)",
    });
  }
  const account = (s.account ?? "").trim();
  if (!account) {
    out.push({
      severity: "error",
      secret: label,
      message: "1password entry has no account (item name or op:// reference)",
      hint: "set `account` to the 1Password item name, or a full op://vault/item/field reference",
    });
  } else if (account.startsWith("op://")) {
    if (!OP_URI_RE.test(account)) {
      out.push({
        severity: "warning",
        secret: label,
        message: `account '${account}' is not a valid op://vault/item/field reference`,
        hint: "use op://<vault>/<item>/<field> (vault and item required, field recommended)",
      });
    }
  } else {
    if (account.includes("/")) {
      out.push({
        severity: "warning",
        secret: label,
        message: `account '${account}' contains '/', which is not valid in an item name`,
        hint: "for an explicit field, use a full op://vault/item/field reference instead",
      });
    }
    if (!(s.service ?? "").trim()) {
      out.push({
        severity: "info",
        secret: label,
        message: "no service (vault) set; reads default to the Switchboard vault",
        hint: "name the vault explicitly so a rename cannot silently break reads",
      });
    }
  }
  return out;
}

function lintSecret(s: SecretSpec, env: NodeJS.ProcessEnv): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const label = s.name;
  out.push(...lintOnePassword(s, env));

  if (!s.purpose.trim()) {
    out.push({ severity: "info", secret: label, message: "no purpose text", hint: "add a one-line purpose so future-you knows what this is for" });
  }
  if (s.timeout_sec > 120) {
    out.push({ severity: "info", secret: label, message: `timeout_sec is ${s.timeout_sec}s`, hint: "over 120s a hung allowlisted command holds the door open; lower it if you can" });
  }

  for (const c of s.commands) {
    const b = base(c.program);
    for (const a of c.args) {
      if (!isCatchAll(a)) continue;
      if (s.unsafe_allow_interpreter) {
        out.push({ severity: "error", secret: label, message: `interpreter ${c.program} is allowlisted AND args pattern \`${a}\` matches anything`, hint: "an interpreter can transform the secret into any encoding before it leaves; the scrubber is a seatbelt, not a control. Drop the interpreter, or pin args to one exact command line" });
      } else if (RISKY_PROGRAMS.has(b)) {
        out.push({ severity: "error", secret: label, message: `${c.program} allowlisted with args pattern \`${a}\` that matches anything`, hint: `${b} can be told to send data anywhere (proxy flags, config files, output files). List the exact flag/argument shapes you need, or use http mode with a host allowlist instead` });
      } else {
        out.push({ severity: "warning", secret: label, message: `args pattern \`${a}\` for ${c.program} matches any argument`, hint: `usually fine for harmless programs like echo, but ${b} will be run with the secret in its environment — narrow the pattern if you can` });
      }
    }
  }

  if (s.http && s.unsafe_allow_interpreter) {
    out.push({ severity: "warning", secret: label, message: "http mode and an interpreter allowlist on the same secret", hint: "http mode is the safer path; if you need both, question the interpreter first" });
  }

  for (const h of s.hosts) {
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "0.0.0.0") {
      out.push({ severity: "info", secret: label, message: `host allowlist contains local address ${h}`, hint: "local servers see the secret; make sure that's intended" });
    }
    if (h.includes("*")) {
      out.push({ severity: "warning", secret: label, message: `host allowlist pattern ${h} uses a wildcard`, hint: "wildcards widen fast (*.example.com also matches not-example.com.junk) — list exact hosts" });
    }
  }

  return out;
}

/** Lint a parsed manifest (values never involved). */
export function lintManifest(m: Manifest, env: NodeJS.ProcessEnv = process.env): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  for (const s of m.secrets) out.push(...lintSecret(s, env));
  if (!m.secrets.length) {
    out.push({ severity: "info", message: "no secrets declared", hint: "add entries to secrets.manifest.yaml, then `switchboard pin`" });
  }
  return out;
}

/**
 * Full doctor run over a manifest path: lint findings plus loadManifest's own warnings, or a
 * single error when the manifest cannot be loaded (bad YAML, tampered pin). Shared by the CLI
 * and the web UI so both report the same thing.
 */
export function runDoctor(manifestPath: string, env: NodeJS.ProcessEnv = process.env): DoctorFinding[] {
  try {
    const m = loadManifest(manifestPath);
    return [...lintManifest(m, env), ...m.warnings.map((w) => ({ severity: "warning" as const, message: w, hint: "" }))];
  } catch (e) {
    if (e instanceof ManifestError) {
      return [{ severity: "error", message: `manifest not loadable: ${e.message}`, hint: "fix or re-pin the manifest (`switchboard pin`) before any secret can be used" }];
    }
    throw e;
  }
}

const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

export function formatFindings(findings: DoctorFinding[]): string[] {
  const lines: string[] = [];
  const sorted = [...findings].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  let last = "";
  for (const f of sorted) {
    if (f.severity !== last) {
    lines.push("", `${f.severity.toUpperCase()}${f.severity === "error" ? " 🚨" : f.severity === "warning" ? " ⚠️" : " ℹ️"}`);
    last = f.severity;
    }
    const who = f.secret ? `[${f.secret}] ` : "";
    lines.push(`  - ${who}${f.message}`);
    if (f.hint) lines.push(`      → ${f.hint}`);
  }
  return lines;
}
