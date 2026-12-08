import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { homePaths } from "./home.js";
import { HookInput, normaliseEvent, runHook } from "./context.js";
import { OUR_HOOK_RE, startHereRule } from "./installers/common.js";

/**
 * Cursor hooks (the editor, `cursor-agent`, T3 Code's Cursor provider). Differences from Claude Code:
 * - Output is flat: `{ additional_context }` from sessionStart and beforeSubmitPrompt (Cursor 3.x,
 *   Cursor SDK 1.5); beforeSubmitPrompt also answers `continue: true`.
 * - Cursor also runs Claude Code's ~/.claude/settings.json hooks ("third-party hooks", on by default)
 *   and reads Claude's nested `hookSpecificOutput` there, so `hook claude-code` sees Cursor payloads
 *   too. It acts as `cursor` until Cursor's own hooks are installed, then steps aside so nothing
 *   runs twice.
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

export interface CursorHookResult {
  /** JSON to print on stdout, or null for nothing. */
  output: Record<string, unknown> | null;
}

/**
 * Handle one Cursor hook event. `compat`: called through Claude Code's hooks, so answer in Claude's
 * nested format, which Cursor maps back by event name.
 */
export async function runCursorHook(root: string, input: HookInput, opts: { compat?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<CursorHookResult> {
  const env = opts.env ?? process.env;
  if (!existsSync(homePaths(root).agents)) return { output: null };
  const event = normaliseEvent(input.hook_event_name);
  if (!event) return { output: null };
  const fromTranscript = typeof input.transcript_path === "string" ? basename(input.transcript_path).replace(/\.jsonl$/, "") : "";
  const ev: HookInput = {
    ...input,
    session_id: ((event === "SessionEnd" || event === "Stop") && fromTranscript) || String(input.session_id || input.conversation_id || ""),
    cwd: input.cwd || (Array.isArray(input.workspace_roots) && input.workspace_roots[0]) || env.CURSOR_PROJECT_DIR || "",
  };
  const text = await runHook(root, "cursor", ev, { env });
  const full = event === "SessionStart" ? [text, startHereRule(root)].filter(Boolean).join("\n\n") : text;
  if (event === "SessionEnd" || event === "Stop") return { output: null };
  if (opts.compat) return { output: full ? { hookSpecificOutput: { hookEventName: event, additionalContext: full } } : null };
  if (event === "UserPromptSubmit") return { output: full ? { continue: true, additional_context: full } : { continue: true } };
  return { output: { additional_context: full } };
}
