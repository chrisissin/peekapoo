/**
 * Game rules for the hosted version. Pure functions over plain records, so the same code runs in
 * Lambda, in the local dev server and in tests. Nothing here touches AWS.
 */

export type Verdict = "yes" | "partial" | "no";
export type QuestType = "object" | "attribute" | "wild";
export type Mode = "together" | "anytime";
export type RoundStatus = "live" | "revealed" | "ended";

export const MAX_ATTEMPTS = 4;
export const POINTS: Record<Verdict, number> = { yes: 10, partial: 5, no: 0 };
export const TIMELY_BONUS = 2;
export const VOTE_POINTS = 3;
export const VOTE_CAP = 9;
export const MAX_PLAYERS = 30;
export const MAX_QUESTS = 6;

export interface SetupQuest {
  text: string;
  type: QuestType;
  /** Minutes after the start (of the game, or of a player's run in an any-time game). */
  after: number;
  /** Minutes the quest stays open. */
  open: number;
}
export interface Story {
  title: string;
  narrator: string;
  intro: string;
}
export interface Setup {
  mode: Mode;
  story: Story;
  quests: SetupQuest[];
}

export interface Quest extends SetupQuest {
  id: string;
  kind: "photo";
  /** Absolute window for "together" games. Any-time games compute it from each player's run. */
  opensAt: number;
  closesAt: number;
}
export interface Round {
  id: string;
  status: RoundStatus;
  mode: Mode;
  story: Story;
  startedAt: number;
  endedAt?: number;
  quests: Quest[];
}
export interface GroupMeta {
  code: string;
  createdAt: number;
  gmId: string;
  roundId: string | null;
  setup: Setup;
}
export interface Player {
  id: string;
  name: string;
  token: string;
  joinedAt: number;
  bot?: boolean;
}
export interface Answer {
  roundId: string;
  playerId: string;
  playerName: string;
  questId: string;
  verdict: Verdict;
  comment: string;
  points: number;
  at: number;
  timely: boolean;
  attempts: number;
  caption: string;
  photoKey: string | null;
  /** Face is the main subject: shown only to its owner. */
  hidden: boolean;
  judge: string;
}
export interface Run {
  roundId: string;
  playerId: string;
  startedAt: number;
}
export interface Vote {
  roundId: string;
  playerId: string;
  picks: Record<string, string>;
}

/** Everything stored for one group, as the store returns it. */
export interface GroupData {
  meta: GroupMeta;
  players: Player[];
  rounds: Round[];
  answers: Answer[];
  runs: Run[];
  votes: Vote[];
}

export class GameError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const BANK: Record<QuestType, string[]> = {
  attribute: ["Something round", "Something red", "Something older than you", "Something soft", "Something shiny", "Something with writing on it", "Something blue", "Something tiny", "Something striped", "Something that smells nice"],
  object: ["A book", "A mug or cup", "A plant", "A pair of shoes", "A clock or watch", "A key", "A spoon", "A pen", "A hat", "A remote control"],
  wild: ["Something that makes you smile", "The most useful thing within reach", "Something that makes a noise", "Your view right now", "What you would take to a desert island", "Something that looks like a face", "Something small next to something big", "The oldest thing in the room"],
};

export function defaultSetup(): Setup {
  return {
    mode: "together",
    story: { title: "", narrator: "", intro: "" },
    quests: [
      { text: "A mug or cup", type: "object", after: 0, open: 4 },
      { text: "Something red", type: "attribute", after: 2, open: 4 },
      { text: "Something that makes you smile", type: "wild", after: 4, open: 4 },
    ],
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, max) : "");
const int = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

export function cleanName(raw: unknown): string {
  const name = clean(raw, 30);
  if (!name) throw new GameError("Type a name first");
  return name;
}

/** Validates a game master's setup from the client. Out-of-range numbers are clamped. */
export function parseSetup(raw: unknown): Setup {
  if (!isRecord(raw)) throw new GameError("Setup is missing");
  const mode: Mode = raw["mode"] === "anytime" ? "anytime" : "together";
  const s = isRecord(raw["story"]) ? raw["story"] : {};
  const story = { title: clean(s["title"], 60), narrator: clean(s["narrator"], 40), intro: clean(s["intro"], 300) };
  const list = Array.isArray(raw["quests"]) ? raw["quests"] : [];
  const quests: SetupQuest[] = list.slice(0, MAX_QUESTS).flatMap((q) => {
    if (!isRecord(q)) return [];
    const text = clean(q["text"], 60);
    if (!text) return [];
    const type: QuestType = q["type"] === "attribute" || q["type"] === "wild" ? q["type"] : "object";
    return [{ text, type, after: int(q["after"], 0, 1440, 0), open: int(q["open"], 1, 720, 10) }];
  });
  if (!quests.length) throw new GameError("Add at least one quest");
  return { mode, story, quests };
}

export function newRound(id: string, setup: Setup, now: number): Round {
  return {
    id,
    status: "live",
    mode: setup.mode,
    story: setup.story,
    startedAt: now,
    quests: setup.quests.map((q, i) => ({
      ...q,
      id: `q${i}`,
      kind: "photo",
      opensAt: now + q.after * 60_000,
      closesAt: now + (q.after + q.open) * 60_000,
    })),
  };
}

export type QuestState = "upcoming" | "open" | "closed";
export const questState = (q: { opensAt: number; closesAt: number }, now: number): QuestState =>
  now < q.opensAt ? "upcoming" : now < q.closesAt ? "open" : "closed";
export const isTimely = (q: { opensAt: number; closesAt: number }, at: number) => at <= q.opensAt + (q.closesAt - q.opensAt) / 2;

export const currentRound = (g: GroupData) => g.rounds.find((r) => r.id === g.meta.roundId) ?? null;
export const runOf = (g: GroupData, roundId: string, playerId: string) => g.runs.find((r) => r.roundId === roundId && r.playerId === playerId) ?? null;

/** A player's quest windows. Empty for an any-time game the player has not started. */
export function questsFor(g: GroupData, round: Round, playerId: string): Quest[] {
  if (round.mode !== "anytime") return round.quests;
  const run = runOf(g, round.id, playerId);
  if (!run) return [];
  return round.quests.map((q) => ({ ...q, opensAt: run.startedAt + q.after * 60_000, closesAt: run.startedAt + (q.after + q.open) * 60_000 }));
}

export interface BoardRow {
  playerId: string;
  name: string;
  answered: number;
  match: number;
  bonus: number;
  votes: number;
  total: number;
}

/** Leaderboard for one round. Includes everyone who answered, even players who have since left. */
export function leaderboard(g: GroupData, round: Round): BoardRow[] {
  const answers = g.answers.filter((a) => a.roundId === round.id);
  const ids = new Set(answers.map((a) => a.playerId));
  const received: Record<string, number> = {};
  if (round.status === "revealed") {
    for (const v of g.votes) {
      if (v.roundId !== round.id) continue;
      for (const [qid, target] of Object.entries(v.picks)) {
        if (target !== v.playerId && answers.some((a) => a.questId === qid && a.playerId === target)) received[target] = (received[target] ?? 0) + 1;
      }
    }
  }
  const names = new Map(g.players.map((p) => [p.id, p.name]));
  return [...ids]
    .map((pid) => {
      const mine = answers.filter((a) => a.playerId === pid);
      const match = mine.reduce((n, a) => n + a.points, 0);
      const all = round.quests.length > 0 && round.quests.every((q) => mine.some((a) => a.questId === q.id && a.timely));
      const bonus = all ? TIMELY_BONUS : 0;
      const votes = Math.min(VOTE_CAP, (received[pid] ?? 0) * VOTE_POINTS);
      return { playerId: pid, name: names.get(pid) ?? mine[0]?.playerName ?? "Someone", answered: mine.length, match, bonus, votes, total: match + bonus + votes };
    })
    .sort((a, b) => b.total - a.total || b.answered - a.answered || a.name.localeCompare(b.name));
}

/** Applies the spec's judge rules to a raw model reply. */
export type JudgeReply = { verdict?: unknown; confidence?: unknown; comment?: unknown; flags?: Record<string, unknown> };
export type Judged =
  | { status: "judged"; verdict: Verdict; comment: string; hidden: boolean }
  | { status: "retake"; reason: string }
  | { status: "rejected"; reason: string };

export function applyJudgeRules(r: JudgeReply): Judged {
  const f = r.flags ?? {};
  if (f["unsafe"] === true) return { status: "rejected", reason: "That photo can't be used here. Try another." };
  if (f["lowQuality"] === true) return { status: "retake", reason: "Too blurry or dark to judge. Try again, this one doesn't count." };
  let verdict: Verdict = r.verdict === "yes" || r.verdict === "no" ? r.verdict : "partial";
  let comment = clean(r.comment, 140) || "Noted.";
  if (f["screenOrPrint"] === true) {
    verdict = "no";
    comment = "Real things only, please, not a screen or a print.";
  } else if (verdict === "yes" && typeof r.confidence === "number" && r.confidence < 0.5) verdict = "partial";
  return { status: "judged", verdict, comment, hidden: f["faces"] === true };
}

export const cleanCaption = (v: unknown) => clean(v, 80);

/** Deterministic 0..1 from a string, for bot timing. */
export function unit(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0xffffffff;
}

/** Longest a test player waits before answering, in seconds. BOT_MAX_DELAY_S overrides it (tests use a small value). */
const BOT_MAX_DELAY_S = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.["BOT_MAX_DELAY_S"]) || 60;

/** When a test player answers a quest: 5 to 60 seconds after it opens, and always in the first 80% of its window. */
export function botAnswerTime(botId: string, q: Quest): number {
  const delay = (5 + (BOT_MAX_DELAY_S - 5) * unit(`${botId}:${q.id}:t`)) * 1000;
  return q.opensAt + Math.floor(Math.min(delay, (q.closesAt - q.opensAt) * 0.8));
}

export function botVerdict(botId: string, q: Quest): Verdict {
  const u = unit(`${botId}:${q.id}:v`);
  return u < 0.65 ? "yes" : u < 0.9 ? "partial" : "no";
}

const BOT_NAMES = ["Pixel", "Biscuit", "Noodle", "Pip", "Mochi", "Sprout", "Ziggy", "Juniper"];
export const botName = (n: number) => `${BOT_NAMES[n % BOT_NAMES.length]} (test)`;
const BOT_LINES = ["A bold interpretation.", "The judge squints, then nods.", "Found in record time.", "Exactly what was asked, more or less.", "That counts, and it's a little bit charming."];
export const botComment = (botId: string, q: Quest) => BOT_LINES[Math.floor(unit(`${botId}:${q.id}:c`) * BOT_LINES.length)] as string;

const COLORS = ["#ffcd3c", "#ff4f6d", "#5ec3a1", "#7b6cf6", "#ff9f43", "#4fb3e8"];
/** A stand-in "photo" for a test player: a coloured card naming the quest. */
export function botPhotoSvg(botName: string, questText: string, seed: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const bg = COLORS[Math.floor(unit(seed) * COLORS.length)];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="${bg}"/><circle cx="400" cy="250" r="120" fill="#fff" opacity=".55"/><text x="400" y="270" font-family="sans-serif" font-size="52" text-anchor="middle" fill="#1f1633">${esc(questText.slice(0, 26))}</text><text x="400" y="520" font-family="sans-serif" font-size="30" text-anchor="middle" fill="#1f1633" opacity=".7">test photo by ${esc(botName)}</text></svg>`;
}
