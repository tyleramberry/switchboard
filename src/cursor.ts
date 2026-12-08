import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { homePaths } from "./home.js";
import { HookInput, normaliseEvent, runHook } from "./context.js";
import { OUR_HOOK_RE, startHereRule } from "./installers/common.js";

/**
 * Cursor hooks (the editor, `cursor-agent`, T3 Code's Cursor provider). Differences from Claude Code:
 * - sessionStart returns `{ additional_context }`; that is the only event that adds context up front.
 * - beforeSubmitPrompt can only allow or block, so the memory matching a prompt is held and handed
 *   over by the next postToolUse (`{ additional_context }` after that tool's result).
 * - Cursor also runs Claude Code's ~/.claude/settings.json hooks ("third-party hooks", on by default),
 *   so `hook claude-code` sees Cursor payloads too. It acts as `cursor` until Cursor's own hooks are
 *   installed, then steps aside so nothing runs twice.
 * - Cursor has no global instructions file (User Rules live in the app), so the start-here rule
 *   rides along with the sessionStart context.
 */

export function cursorConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CURSOR_CONFIG_DIR || join(homedir(), ".cursor");
}

export function isCursorPayload(input: HookInput): boolean {
  return typeof input.cursor_version === "string";
}

/** Switchboard's own entries are in <cursor dir>/hooks.json. */
export function cursorHooksInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const cfg = JSON.parse(readFileSync(join(cursorConfigDir(env), "hooks.json"), "utf8"));
    return Object.values(cfg?.hooks ?? {}).some(
      (list) => Array.isArray(list) && list.some((h: any) => typeof h?.command === "string" && OUR_HOOK_RE.test(h.command) && / hook cursor\b/.test(h.command)),
    );
  } catch {
    return false;
  }
}

/** Which harness a hook call really belongs to; null: let the other hook handle it. */
export function routeHook(harness: string, input: HookInput, env: NodeJS.ProcessEnv = process.env): string | null {
  if (harness !== "claude-code" || !isCursorPayload(input)) return harness;
  return cursorHooksInstalled(env) ? null : "cursor";
}

// ---------------------------------------------------------------- held prompt context

const PENDING_TTL_MS = 3600_000;

interface Pending {
  [sessionId: string]: { at: number; text: string };
}

function pendingPath(root: string): string {
  return join(homePaths(root).state, "cursor-pending.json");
}

function loadPending(root: string): Pending {
  try {
    return JSON.parse(readFileSync(pendingPath(root), "utf8"));
  } catch {
    return {};
  }
}

function savePending(root: string, p: Pending, now: number): void {
  for (const k of Object.keys(p)) if (now - p[k].at > PENDING_TTL_MS) delete p[k];
  mkdirSync(homePaths(root).state, { recursive: true });
  const file = pendingPath(root);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(p), { mode: 0o600 });
  renameSync(tmp, file);
}

export function holdPromptContext(root: string, sessionId: string, text: string, now = Date.now()): void {
  const p = loadPending(root);
  p[sessionId] = { at: now, text };
  savePending(root, p, now);
}

/** The held context for this session (once), "" for none. */
export function takePromptContext(root: string, sessionId: string, now = Date.now()): string {
  if (!existsSync(pendingPath(root))) return "";
  const p = loadPending(root);
  const e = p[sessionId];
  if (!e) return "";
  delete p[sessionId];
  savePending(root, p, now);
  return now - e.at > PENDING_TTL_MS ? "" : e.text;
}

// ---------------------------------------------------------------- entry

export interface CursorHookResult {
  /** JSON to print on stdout, or null for nothing. */
  output: Record<string, unknown> | null;
}

/**
 * Handle one Cursor hook event. `compat`: called through Claude Code's hooks, so answer in Claude's
 * nested format (the shape Cursor is known to accept there) and skip what those hooks cannot finish.
 */
export async function runCursorHook(root: string, input: HookInput, opts: { compat?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<CursorHookResult> {
  const env = opts.env ?? process.env;
  if (!existsSync(homePaths(root).agents)) return { output: null };
  const name = (input.hook_event_name ?? "").replace(/[_\s-]/g, "").toLowerCase();
  const sid = String(input.session_id || input.conversation_id || "");
  const ev: HookInput = {
    ...input,
    session_id: sid,
    cwd: input.cwd || (Array.isArray(input.workspace_roots) && input.workspace_roots[0]) || env.CURSOR_PROJECT_DIR || "",
  };
  if (name === "posttooluse") {
    const text = sid && !opts.compat ? takePromptContext(root, sid) : "";
    return { output: text ? { additional_context: text } : null };
  }
  const event = normaliseEvent(name);
  if (!event) return { output: null };
  const text = await runHook(root, "cursor", ev, { env });
  if (event === "UserPromptSubmit") {
    if (text && sid && !opts.compat) holdPromptContext(root, sid, text);
    return { output: opts.compat ? null : { continue: true } };
  }
  if (event === "SessionStart") {
    const full = [text, startHereRule(root)].filter(Boolean).join("\n\n");
    return {
      output: opts.compat ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: full } } : { additional_context: full },
    };
  }
  return { output: null };
}
