import { existsSync, readdirSync, statSync, Dirent } from "node:fs";
import { join } from "node:path";
import { Candidate, ParsedSession, cleanPrompt, pushFile, readJsonl, textParts } from "./capture.js";

/**
 * Cursor agent transcripts (the editor, `cursor-agent`, and T3 Code's Cursor provider):
 * <cursorDir>/projects/<slug>/agent-transcripts/<id>/<id>.jsonl, one `{ role, message: { content } }`
 * row per message. Rows carry no timestamps and no cwd: the start time comes from the
 * `<timestamp>` Cursor puts in each user message, the folder from the project slug.
 * Subagent runs live in <id>/subagents/ and are never read.
 */

const EDIT_TOOLS = new Set(["Write", "StrReplace", "Edit", "MultiEdit", "EditNotebook", "Delete"]);
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Monday, Dec 7, 2026, 7:23 PM (UTC-7)" or "... 2:29 AM (UTC)" -> ISO, else "". */
export function cursorStamp(text: string): string {
  const m = /<timestamp>[^<]*?(\w{3})\w* (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})\s*(AM|PM)?\s*\(UTC(?:([+-])(\d{1,2})(?::?(\d{2}))?)?\)/i.exec(text);
  if (!m) return "";
  const mon = MONTHS.indexOf(m[1].toLowerCase());
  if (mon < 0) return "";
  const ap = m[6]?.toUpperCase();
  let h = Number(m[4]);
  if (ap === "PM" && h < 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  const sign = m[7] === "-" ? -1 : 1;
  const off = m[7] ? sign * (Number(m[8]) * 60 + Number(m[9] ?? 0)) : 0;
  const t = Date.UTC(Number(m[3]), mon, Number(m[2]), h, Number(m[5])) - off * 60_000;
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

const slugCache = new Map<string, string>();

/**
 * Cursor names a project folder after its path with every non-alphanumeric character turned
 * into "-" (/Users/me/my_app -> Users-me-my-app), so the path is found by walking the disk.
 * "" when nothing matches (deleted folder, "empty-window", numeric ids).
 */
export function cursorProjectDir(slug: string, fsRoot = "/"): string {
  const key = `${fsRoot}\0${slug}`;
  const hit = slugCache.get(key);
  if (hit !== undefined) return hit;
  const norm = (n: string) => n.replace(/[^A-Za-z0-9]/g, "-");
  const walk = (dir: string, rest: string, depth: number): string | null => {
    if (!rest) return dir;
    if (depth > 16) return null;
    let ents: Dirent[];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    const names = ents
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
      .filter((n) => rest === norm(n) || rest.startsWith(`${norm(n)}-`))
      .sort((a, b) => b.length - a.length);
    for (const n of names) {
      const r = walk(join(dir, n), rest.slice(n.length + 1), depth + 1);
      if (r) return r;
    }
    return null;
  };
  const out = /^[A-Za-z0-9]/.test(slug) ? walk(fsRoot, slug, 0) ?? "" : "";
  slugCache.set(key, out);
  return out;
}

export interface CursorMeta {
  cwd?: string;
  lastMs?: number;
  birthMs?: number;
}

export function parseCursorTranscript(file: string, id: string, meta: CursorMeta = {}): ParsedSession | null {
  const rows = readJsonl(file);
  const s: ParsedSession = {
    harness: "cursor", id, title: "", cwd: meta.cwd ?? "", branch: "", startedAt: "",
    lastAt: meta.lastMs ? new Date(meta.lastMs).toISOString() : "", prompts: [], files: [], lastReply: "", interactive: true,
  };
  for (const o of rows) {
    const content = o?.message?.content;
    if (o?.role === "user") {
      const raw = textParts(content, ["text"]).join("\n");
      if (!s.startedAt) s.startedAt = cursorStamp(raw);
      const t = cleanPrompt(raw);
      if (t) s.prompts.push(t);
    } else if (o?.role === "assistant") {
      const reply = textParts(content, ["text"]).join("\n").trim();
      if (reply) s.lastReply = reply;
      if (!Array.isArray(content)) continue;
      for (const p of content) {
        if (p?.type === "tool_use" && EDIT_TOOLS.has(p.name)) pushFile(s.files, p.input?.path ?? p.input?.file_path ?? p.input?.target_notebook);
      }
    }
  }
  if (!s.startedAt && meta.birthMs) s.startedAt = new Date(meta.birthMs).toISOString();
  if (!s.lastAt) s.lastAt = s.startedAt;
  return s;
}

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** One candidate per conversation id; the same id can sit under several project folders. */
export function cursorCandidates(dir: string, sinceMs: number): Candidate[] {
  const projects = join(dir, "projects");
  if (!existsSync(projects)) return [];
  const byId = new Map<string, Candidate>();
  for (const p of entries(projects)) {
    if (!p.isDirectory()) continue;
    const tdir = join(projects, p.name, "agent-transcripts");
    for (const e of entries(tdir)) {
      const file = e.isDirectory() ? join(tdir, e.name, `${e.name}.jsonl`) : e.name.endsWith(".jsonl") ? join(tdir, e.name) : "";
      if (!file) continue;
      let st;
      try {
        st = statSync(file);
      } catch {
        continue;
      }
      if (!st.isFile() || st.mtimeMs < sinceMs) continue;
      const id = e.isDirectory() ? e.name : e.name.slice(0, -".jsonl".length);
      const prev = byId.get(id);
      if (prev && prev.lastMs >= st.mtimeMs) continue;
      const slug = p.name;
      const { mtimeMs, birthtimeMs } = st;
      byId.set(id, {
        harness: "cursor",
        id,
        sig: `${mtimeMs}:${st.size}`,
        lastMs: mtimeMs,
        parse: () => parseCursorTranscript(file, id, { cwd: cursorProjectDir(slug), lastMs: mtimeMs, birthMs: birthtimeMs }),
      });
    }
  }
  return [...byId.values()];
}
