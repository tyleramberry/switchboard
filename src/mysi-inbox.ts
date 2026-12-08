/**
 * MySI rating in the Inbox: one blind card per task, decided by Tyler, collected as ratings.
 *
 * A card's options are the task's blind labels ("Model A" ...); its details hold the prompt and
 * every answer under its label. Model ids never reach a card: answers are scrubbed of secret
 * values, credential shapes and the suite's model ids before submit. Decided cards are swept
 * (autopilot, `mysi rank`, `mysi show`, `mysi sweep`) into ratings via the card id -> (run, task)
 * map in mysi.db; once a run has no open cards left, its ranking is saved as a memory note.
 */
import type { Switchboard } from "./server.js";
import { InboxCard, InboxError, LIMITS } from "./inbox.js";
import { MysiError, MysiOutput, MysiRun, MysiSuite, MysiTask, MYSI_LIMITS } from "./mysi.js";
import { REDACTED, Scrubber, TOKEN_PATTERNS } from "./scrub.js";
import { PolicyError } from "./secret-run.js";

export const MYSI_INBOX_HARNESS = "mysi";
/** A card carries at most 4 options, so a suite rated in the Inbox compares at most 4 models. */
export const MYSI_INBOX_MAX_MODELS = LIMITS.maxOptions;
const PROMPT_CAP = 6000;
const RUBRIC_CAP = 1500;
const ANSWER_FLOOR = 400;
const HIDDEN = "[model hidden]";

export interface PublishedCard {
  cardId: string;
  taskId: string;
  labels: string[];
}

export interface PublishResult {
  runId: string;
  cards: PublishedCard[];
  skipped: { taskId: string; reason: string }[];
}

export interface SweepResult {
  recorded: { cardId: string; runId: string; taskId: string; winner: string }[];
  reasked: { cardId: string; newCardId: string; taskId: string }[];
  missing: string[];
  errors: { cardId: string; error: string }[];
  ranked: { runId: string; winner: string | null; memoryPath: string | null }[];
}

export function assertInboxable(suite: MysiSuite): void {
  if (suite.models.length > MYSI_INBOX_MAX_MODELS) {
    throw new MysiError(
      `suite ${suite.id} compares ${suite.models.length} models; an Inbox card holds at most ${MYSI_INBOX_MAX_MODELS} options. ` +
        `Make a suite with ${MYSI_INBOX_MAX_MODELS} or fewer models, or rate this one with \`switchboard mysi rate\`.`,
    );
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Model ids, their name after the vendor slash, the vendor and the model family ("As Claude,
 * made by Anthropic") must not appear on a card. Whole words only, so ordinary words survive.
 */
function modelNeedles(models: string[]): RegExp | null {
  const parts = new Set<string>();
  for (const m of models) {
    parts.add(m);
    const [vendor, tail] = m.includes("/") ? [m.slice(0, m.indexOf("/")), m.slice(m.indexOf("/") + 1)] : ["", m];
    if (tail.length >= 4) parts.add(tail);
    if (vendor.length >= 3) parts.add(vendor);
    const family = tail.split(/[-:.\d]/)[0];
    if (family.length >= 3) parts.add(family);
  }
  const list = [...parts].filter(Boolean).sort((a, b) => b.length - a.length).map(escapeRe);
  return list.length ? new RegExp(`(?<![A-Za-z0-9])(?:${list.join("|")})(?![A-Za-z0-9])`, "gi") : null;
}

/** Remove secret values (every encoding), credential shapes and model ids from card text. */
export function cardSafe(text: string, sc: Scrubber, models: string[]): string {
  let out = sc.scrub(text).text;
  for (const re of TOKEN_PATTERNS) out = out.replace(new RegExp(re.source, "g"), REDACTED);
  const needles = modelNeedles(models);
  return needles ? out.replace(needles, HIDDEN) : out;
}

function clip(s: string, max: number, marker = "..."): string {
  return s.length <= max ? s : s.slice(0, Math.max(0, max - marker.length)).trimEnd() + marker;
}

function shortTask(prompt: string): string {
  const first = prompt.split("\n").find((l) => l.trim()) ?? prompt;
  return first.replace(/\s+/g, " ").trim();
}

function labelOrder(a: MysiOutput, b: MysiOutput): number {
  return a.blindLabel.localeCompare(b.blindLabel);
}

/** Card fields for one task. Exported for tests; everything returned is already card-safe. */
export function buildTaskCard(
  ctx: { run: MysiRun; suite: MysiSuite; task: MysiTask; index: number; outputs: MysiOutput[]; sc: Scrubber; reask?: boolean },
): { title: string; summary: string; details: string; options: string[] } | { skip: string } {
  const { run, suite, task, index, sc } = ctx;
  const safe = (t: string) => cardSafe(t, sc, suite.models);
  const outputs = [...ctx.outputs].sort(labelOrder);
  const good = outputs.filter((o) => !o.error);
  if (good.length < 2) return { skip: "fewer than two models answered this task" };
  const n = suite.tasks.length;
  const prefix = `MySI ${index + 1}/${n}: `;
  const title = prefix + clip(safe(shortTask(task.prompt)), LIMITS.title - prefix.length);
  const summary = clip(
    (ctx.reask ? "Your earlier answer did not name one of the labels, so this task is asked again. " : "") +
      `Blind rating for "${safe(suite.name)}", task ${index + 1} of ${n}. Read the answers under Details and pick the one you prefer. ` +
      "Feedback or free text is saved as notes. Models are revealed only after every task is rated.",
    LIMITS.summary,
  );
  const more = `\n\n_(truncated; full answer: switchboard mysi show ${run.id})_`;
  const head = [
    "## Task",
    "",
    clip(safe(task.prompt), PROMPT_CAP, more),
    ...(task.rubric ? ["", `**Rubric:** ${clip(safe(task.rubric), RUBRIC_CAP)}`] : []),
    "",
    "Labels are shuffled for every task.",
  ].join("\n");
  const sections = outputs.map((o) => ({ o, header: `\n\n---\n\n## ${o.blindLabel}\n\n` }));
  const fixed = head.length + sections.reduce((a, s) => a + s.header.length, 0) + 200;
  const budget = Math.max(ANSWER_FLOOR, Math.floor((LIMITS.details - fixed) / Math.max(1, outputs.length)));
  const body = sections
    .map(({ o, header }) => header + (o.error ? "_(no answer: the request to this model failed)_" : clip(safe(o.responseText) || "_(empty answer)_", budget, more)))
    .join("");
  return { title, summary, details: clip(head + body, LIMITS.details), options: good.map((o) => o.blindLabel) };
}

async function submitTaskCard(sb: Switchboard, run: MysiRun, suite: MysiSuite, task: MysiTask, sc: Scrubber, reask = false): Promise<PublishedCard | { skip: string }> {
  const index = suite.tasks.findIndex((t) => t.id === task.id);
  const outputs = sb.mysi.outputsForRun(run.id).filter((o) => o.taskId === task.id);
  const built = buildTaskCard({ run, suite, task, index, outputs, sc, reask });
  if ("skip" in built) return built;
  const card = await sb.inboxSubmit({ ...built, harness: MYSI_INBOX_HARNESS, project: "mysi", priority: "p2", blockingCount: 0 });
  sb.mysi.linkCard(card.id, run.id, task.id);
  return { cardId: card.id, taskId: task.id, labels: built.options };
}

/** Publish one card per task not already rated or waiting. Idempotent per run. */
export async function publishRunToInbox(sb: Switchboard, runId: string): Promise<PublishResult> {
  const run = sb.mysi.getRun(runId);
  const suite = sb.mysi.getSuite(run.suiteId);
  assertInboxable(suite);
  if (run.status === "failed") throw new MysiError(`run ${runId} failed; nothing to rate`, "conflict");
  const sc = await sb.scrubber();
  const rated = new Set(sb.mysi.ratingsForRun(runId).map((r) => r.taskId));
  const waiting = new Set(sb.mysi.inboxLinks({ runId, status: "open" }).map((l) => l.taskId));
  const res: PublishResult = { runId, cards: [], skipped: [] };
  for (const task of suite.tasks) {
    if (rated.has(task.id)) res.skipped.push({ taskId: task.id, reason: "already rated" });
    else if (waiting.has(task.id)) res.skipped.push({ taskId: task.id, reason: "already waiting in the Inbox" });
    else {
      const r = await submitTaskCard(sb, run, suite, task, sc);
      if ("skip" in r) res.skipped.push({ taskId: task.id, reason: r.skip });
      else res.cards.push(r);
    }
  }
  return res;
}

/** The blind label a decided card picked, plus notes. Free text may name a label ("Model B, shorter"). */
export function ratingFromCard(card: InboxCard): { winner: string | null; notes: string } {
  const opt = card.options.find((o) => o.key === card.decision);
  const free = opt ? "" : (card.decision ?? "").trim();
  let winner = opt?.label ?? null;
  if (!winner && free) {
    const m = /\bmodel\s+([a-z])\b/i.exec(free) ?? /^([a-z])[.!]?$/i.exec(free);
    const cand = m ? `Model ${m[1].toUpperCase()}` : null;
    if (cand && card.options.some((o) => o.label === cand)) winner = cand;
  }
  const notes = [free, (card.feedback ?? "").trim()].filter(Boolean).join("\n");
  return { winner, notes: clip(notes, MYSI_LIMITS.notes) };
}

/** Turn decided MySI cards into ratings; rank runs that have no open cards left. */
export async function sweepMysiInbox(sb: Switchboard, opts: { runId?: string } = {}): Promise<SweepResult> {
  const res: SweepResult = { recorded: [], reasked: [], missing: [], errors: [], ranked: [] };
  let sc: Scrubber | null = null;
  for (const link of sb.mysi.inboxLinks({ status: "open", runId: opts.runId })) {
    let card: InboxCard;
    try {
      card = sb.inbox.get(link.cardId);
    } catch (e) {
      if (e instanceof InboxError && e.code === "not_found") {
        sb.mysi.settleLink(link.cardId, "missing");
        res.missing.push(link.cardId);
        continue;
      }
      throw e;
    }
    if (card.status !== "resolved") continue;
    const { winner, notes } = ratingFromCard(card);
    try {
      if (!winner) {
        const run = sb.mysi.getRun(link.runId);
        const suite = sb.mysi.getSuite(run.suiteId);
        const task = suite.tasks.find((t) => t.id === link.taskId);
        if (!task) throw new MysiError(`task ${link.taskId} is no longer in suite ${suite.id}`);
        sc ??= await sb.scrubber();
        sb.mysi.settleLink(link.cardId, "unreadable", "decision named no label");
        const again = await submitTaskCard(sb, run, suite, task, sc, true);
        if ("cardId" in again) res.reasked.push({ cardId: link.cardId, newCardId: again.cardId, taskId: task.id });
        continue;
      }
      try {
        await sb.mysiRate(link.runId, { taskId: link.taskId, winnerBlindLabel: winner, notes });
      } catch (e) {
        if (!(e instanceof PolicyError) || !notes) throw e;
        await sb.mysiRate(link.runId, { taskId: link.taskId, winnerBlindLabel: winner, notes: "" });
      }
      sb.mysi.settleLink(link.cardId, "recorded", winner);
      res.recorded.push({ cardId: link.cardId, runId: link.runId, taskId: link.taskId, winner });
    } catch (e) {
      const error = (e as Error).message.slice(0, 300);
      sb.mysi.settleLink(link.cardId, "error", error);
      res.errors.push({ cardId: link.cardId, error });
    }
  }
  for (const runId of sb.mysi.unrankedInboxRuns()) {
    if (opts.runId && runId !== opts.runId) continue;
    const links = sb.mysi.inboxLinks({ runId });
    if (links.some((l) => l.status === "open") || !links.some((l) => l.status === "recorded")) continue;
    const ranking = await sb.mysiRank(runId, { saveMemory: true });
    sb.mysi.markInboxRunRanked(runId, ranking.memoryPath ?? null);
    res.ranked.push({ runId, winner: ranking.winner, memoryPath: ranking.memoryPath ?? null });
  }
  return res;
}

export function sweepLine(r: SweepResult): string {
  const parts = [`recorded ${r.recorded.length} rating(s)`];
  if (r.reasked.length) parts.push(`re-asked ${r.reasked.length}`);
  if (r.errors.length) parts.push(`${r.errors.length} error(s)`);
  for (const k of r.ranked) parts.push(`ranked ${k.runId}: winner ${k.winner ?? "none"}${k.memoryPath ? ` (memory/${k.memoryPath})` : ""}`);
  return parts.join(", ");
}
