import { join } from "node:path";
import { Plan, SetupOptions } from "./common.js";

/**
 * Grok Bot. MANUAL path. Grok Bot is a desktop app whose bots run on a per-account cloud
 * computer, so there is no local config file to register a stdio MCP server in (the old
 * `~/.grokbot/grokbot.json` target is not read by the app). Switchboard reaches Grok Bot the
 * other way round: `switchboard delegate --to grokbot` messages a bot through `gbot`
 * (npm grok-bot-cli), which reuses the signed-in desktop session.
 */
export function planGrokbot(opts: SetupOptions): Plan {
  const skills = join(opts.root, "skills");
  return {
    harness: "grokbot",
    status: "manual",
    files: [],
    links: [],
    notes: [
      "Grok Bot bots run on a cloud computer; there is no local MCP config for Switchboard to write.",
      "Delegate to a bot (Hermes as Chief of Staff -> Grok Bot):",
      "  npm i -g grok-bot-cli          # the `gbot` CLI; open Grok Bot and sign in once",
      "  gbot bots list                 # first run asks macOS for Keychain access: click Always Allow",
      `  SWITCHBOARD_HOME=${opts.root} switchboard delegate send --to grokbot --target <bot name> --task "..."`,
      "Share Home skills with every bot on the account:",
      `  gbot skills add ${join(skills, "switchboard-handoff")}`,
      "Let bots use Home memory on this Mac: Grok Bot Settings -> Computer -> Execution on this computer,",
      `  then a bot can run: SWITCHBOARD_HOME=${opts.root} switchboard search "<query>"`,
    ],
  };
}
