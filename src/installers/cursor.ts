import { existsSync, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { Plan, SetupOptions, serverCommand, planSkillLinks, planJsonEdit, hookCommand, OUR_HOOK_RE } from "./common.js";
import { cursorConfigDir } from "../cursor.js";

/** Cursor hook events and timeouts (seconds). postToolUse delivers the memory matched by beforeSubmitPrompt. */
export const CURSOR_HOOK_EVENTS: Record<string, number> = {
  sessionStart: 15,
  beforeSubmitPrompt: 10,
  postToolUse: 5,
  stop: 15,
  sessionEnd: 15,
};

/**
 * Insert or replace Switchboard's entry for each event in Cursor's flat `hooks` object
 * (`{ event: [{ command, timeout }] }`); other entries are kept in place.
 */
export function upsertCursorHooks(hooks: any, command: string, events: Record<string, number>): any {
  const out: Record<string, unknown> = hooks && typeof hooks === "object" && !Array.isArray(hooks) ? { ...hooks } : {};
  for (const [ev, timeout] of Object.entries(events)) {
    const want = { command, timeout };
    const list: any[] = Array.isArray(out[ev]) ? (out[ev] as any[]) : [];
    const next: any[] = [];
    let placed = false;
    for (const h of list) {
      if (!(typeof h?.command === "string" && OUR_HOOK_RE.test(h.command))) next.push(h);
      else if (!placed) {
        next.push(want);
        placed = true;
      }
    }
    if (!placed) next.push(want);
    out[ev] = next;
  }
  return out;
}

function hasSwitchboardLink(root: string, dir: string): boolean {
  const home = resolve(root, "skills");
  try {
    return readdirSync(dir).some((n) => {
      const p = join(dir, n);
      return lstatSync(p).isSymbolicLink() && dirname(resolve(dir, readlinkSync(p))) === home;
    });
  } catch {
    return false;
  }
}

/**
 * Cursor (editor, cursor-agent, T3 Code's Cursor provider). Formats from Cursor's docs and the
 * Cursor SDK bundled in T3 Code; not run against a live Cursor build (no cursor-agent CLI here).
 * - MCP: `mcpServers.switchboard` in <dir>/mcp.json. The server's MCP `instructions` reach the model.
 * - Hooks: <dir>/hooks.json (`version: 1`). Context comes from sessionStart; see src/cursor.ts.
 * - Instructions: no global rules file exists (User Rules live in the app), so the start-here
 *   rule is part of the sessionStart context.
 * - Skills: Cursor already reads ~/.claude/skills and ~/.codex/skills. Links go into <dir>/skills
 *   only when Claude Code's skills dir has no Switchboard links, so no skill is listed twice.
 */
export function planCursor(opts: SetupOptions): Plan {
  const dir = opts.configDir ?? cursorConfigDir();
  const notes = [`config dir: ${dir}`];
  const { command, args } = serverCommand();
  const want = { type: "stdio", command, args, env: { SWITCHBOARD_HOME: opts.root } };
  const mcp = planJsonEdit(join(dir, "mcp.json"), (cfg) => {
    if (JSON.stringify(cfg.mcpServers?.switchboard) !== JSON.stringify(want)) cfg.mcpServers = { ...(cfg.mcpServers ?? {}), switchboard: want };
  });
  const hooks = planJsonEdit(join(dir, "hooks.json"), (cfg) => {
    if (cfg.version === undefined) cfg.version = 1;
    cfg.hooks = upsertCursorHooks(cfg.hooks, hookCommand(opts.root, "cursor"), CURSOR_HOOK_EVENTS);
  });
  notes.push("hooks: sessionStart injects shared memory and the start-here rule; beforeSubmitPrompt matches memory, handed over at the next postToolUse; stop/sessionEnd capture the session");
  notes.push("Cursor also runs Claude Code's hooks from ~/.claude/settings.json; once these are installed, those step aside inside Cursor");
  const claudeSkills = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills");
  let links: Plan["links"] = [];
  if (!opts.configDir && existsSync(claudeSkills) && hasSwitchboardLink(opts.root, claudeSkills)) {
    notes.push(`skills: Cursor already reads ${claudeSkills}, which links the Home skills; no second copy in ${join(dir, "skills")}`);
  } else {
    links = planSkillLinks(opts.root, join(dir, "skills"), notes);
  }
  notes.push("restart Cursor (or reload the window) so it picks up mcp.json; hooks.json reloads on save");
  return { harness: "cursor", status: "UNTESTED", files: [mcp, hooks], links, notes };
}
