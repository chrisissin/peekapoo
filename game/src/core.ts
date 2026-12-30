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
export interface DailySettings {
  enabled: boolean;
  /** Minutes after local midnight when the daily quest opens and closes. */
  startMinute: number;
  endMinute: number;
  timezone: string;
  slackWebhook: string;
  sms: boolean;
}
export interface GroupMeta {
  code: string;
  createdAt: number;
  gmId: string;
  roundId: string | null;
  setup: Setup;
  daily?: DailySettings;
  /** The page's address, saved from the game master's browser, for links in notifications. */
  siteUrl?: string;
  /** When the game master last pressed "send a reminder now". */
  lastRemindAt?: number;
}
export interface Player {
  id: string;
  name: string;
  token: string;
  joinedAt: number;
  bot?: boolean;
  /** scrypt hash of the player's PIN, as "salt:hash". */
  pinHash?: string;
  failedLogins?: number;
  lockedUntil?: number;
  /** E.164 phone number for SMS reminders, only if the player opted in. */
  phone?: string;
  /** The account this player belongs to, so one sign-in covers every game. */
  accountId?: string;
  /** Set when the game master added this player or reset their PIN: the secret in their invite link. */
  claim?: string;
  /** When the game master last texted this player a reminder. */
  lastRemindAt?: number;
  /** The phone passed SNS sandbox verification. Only matters while the AWS account is in the sandbox. */
  phoneVerified?: boolean;
  /** When a verification code was last texted, to slow down repeats. */
  codeSentAt?: number;
}

/** One person across games. A device keeps the account token, so any game link opens with one tap. */
export interface Account {
  id: string;
  /** Kept in the account record, like player tokens: the token is "<id>.<secret>". */
  secret: string;
  name: string;
  pinHash?: string;
  /** Codes of the games this account has joined, newest last. */
  games: string[];
  createdAt: number;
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
/** A comment on one player's answer to one quest. */
export interface Comment {
  id: string;
  roundId: string;
  questId: string;
  /** Whose answer it's on. */
  targetId: string;
  authorId: string;
  authorName: string;
  text: string;
  at: number;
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
  comments: Comment[];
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

/**
 * The daily game asks one light, slightly funny question of the day that a photo answers naturally,
 * like "What's the most interesting thing within arm's reach of you right now?".
 * They're judged as wild cards: any honest attempt counts.
 */
export const DAILY_QUESTIONS: string[] = [
  "What's the most interesting thing within arm's reach of you right now? 📸",
  "Show us your view right now, good or terrible. 🪟",
  "What did you eat or drink last? Proof, please. 🥪",
  "What's the oldest thing you can find without leaving the room? 🕰️",
  "Your desk or table right now, no tidying allowed. 🧹",
  "Find something that looks like it has a face. 👀",
  "What's the most useless thing you own that you'd never throw out? 🗿",
  "Something blue near you, the bluer the better. 🔵",
  "What's in your pocket or bag right now? Pick the best one. 👜",
  "Show us the comfiest spot you can find. 🛋️",
  "What's your snack of choice today? 🍪",
  "Would you rather take a photo of the sky or the floor right now? Pick one and show us. ☁️",
  "Something that makes you smile every time you see it. 😊",
  "Find the tiniest thing you can, next to something for scale. 🐜",
  "What's on your fridge or wall right now? 🧲",
  "The weirdest mug or cup in reach. ☕",
  "Something that's older than you. 👴",
  "Show us a plant, real or fake, we won't judge. 🌱",
  "What would you grab first if you had to leave in 30 seconds? 🏃",
  "Find something with your favourite colour in it. 🎨",
  "Your shoes today, all the way down. 👟",
  "What's the last thing you bought? 🛍️",
  "Something that makes a satisfying sound. 🔔",
  "The most chaotic drawer or shelf you can find. 🗃️",
  "What's keeping you company today? Pets and plants count. 🐾",
  "Something round that isn't a ball. ⭕",
  "Show us something you made, fixed or built. 🔧",
  "What's your current \"one more episode\" or \"one more chapter\"? 📚",
  "Find a pattern: stripes, dots or zigzags. 🦓",
  "What's the first thing you see when you look up? ⬆️",
  "Something that would confuse a time traveller from 1900. 🚀",
  "The best-looking thing in your kitchen. 🍳",
  "Show us something soft. Very soft. ☁️",
  "What's out the nearest window right now? 🌤️",
  "Something you've had for more than ten years. 🎁",
  "Find something shiny. ✨",
  "What's your mood as an object? Show us and let the judge guess. 🎭",
  "Something red hiding in plain sight. 🔴",
  "The most dramatic button or switch near you. 🔴",
  "Show us your favourite thing to hold while you think. 🖊️",
];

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
    const text = clean(q["text"], 120);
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
  // Votes count as soon as they're cast: players can vote once they've posted their own answer.
  for (const v of g.votes) {
    if (v.roundId !== round.id) continue;
    for (const [qid, target] of Object.entries(v.picks)) {
      if (target !== v.playerId && answers.some((a) => a.questId === qid && a.playerId === target)) received[target] = (received[target] ?? 0) + 1;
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
const BOT_REPLIES = ["Ha, love it!", "How did you find that so fast?", "Okay, that's a good one.", "The lighting! 10/10", "I was going to use that too."];
export const botReply = (botId: string, seed: string) => BOT_REPLIES[Math.floor(unit(`${botId}:${seed}:reply`) * BOT_REPLIES.length)] as string;
export const botComment = (botId: string, q: Quest) => BOT_LINES[Math.floor(unit(`${botId}:${q.id}:c`) * BOT_LINES.length)] as string;

const COLORS = ["#ffcd3c", "#ff4f6d", "#5ec3a1", "#7b6cf6", "#ff9f43", "#4fb3e8"];
/** A stand-in "photo" for a test player: a coloured card naming the quest. */
export function botPhotoSvg(botName: string, questText: string, seed: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const bg = COLORS[Math.floor(unit(seed) * COLORS.length)];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="${bg}"/><circle cx="400" cy="250" r="120" fill="#fff" opacity=".55"/><text x="400" y="270" font-family="sans-serif" font-size="52" text-anchor="middle" fill="#1f1633">${esc(questText.slice(0, 26))}</text><text x="400" y="520" font-family="sans-serif" font-size="30" text-anchor="middle" fill="#1f1633" opacity=".7">test photo by ${esc(botName)}</text></svg>`;
}

/* ------------------------------------------------------------------ daily games */

export const DEFAULT_DAILY: DailySettings = { enabled: false, startMinute: 8 * 60, endMinute: 21 * 60, timezone: "America/Vancouver", slackWebhook: "", sms: false };

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseDaily(raw: unknown, prev: DailySettings = DEFAULT_DAILY): DailySettings {
  if (!isRecord(raw)) throw new GameError("Daily settings are missing");
  const startMinute = int(raw["startMinute"], 0, 1439, prev.startMinute);
  const endMinute = int(raw["endMinute"], 1, 1440, prev.endMinute);
  if (endMinute - startMinute < 30) throw new GameError("The daily quest must stay open for at least 30 minutes, and close on the same day");
  const timezone = typeof raw["timezone"] === "string" && validTimezone(raw["timezone"]) ? raw["timezone"] : prev.timezone;
  let slackWebhook = typeof raw["slackWebhook"] === "string" ? raw["slackWebhook"].trim() : prev.slackWebhook;
  if (slackWebhook === "keep") slackWebhook = prev.slackWebhook;
  if (slackWebhook && !/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/.test(slackWebhook)) throw new GameError("That doesn't look like a Slack incoming webhook URL (https://hooks.slack.com/services/…)");
  return { enabled: raw["enabled"] === true, startMinute, endMinute, timezone, slackWebhook, sms: raw["sms"] === true };
}

/** Local calendar date (YYYY-MM-DD) and minute of the day in a time zone. */
export function localParts(t: number, timezone: string): { date: string; minute: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { date: `${p["year"]}-${p["month"]}-${p["day"]}`, minute: Number(p["hour"]) * 60 + Number(p["minute"]) };
}

export const dailyRoundId = (date: string) => "d" + date.replace(/-/g, "");

/** Today's single quest: a random kind, and a prompt not used in the group's recent games. */
export function pickDailyQuest(code: string, date: string, recentTexts: Set<string>): { text: string; type: QuestType } {
  const fresh = DAILY_QUESTIONS.filter((t) => !recentTexts.has(t));
  const pool = fresh.length ? fresh : DAILY_QUESTIONS;
  return { type: "wild", text: pool[Math.floor(unit(`${code}:${date}:text`) * pool.length)] as string };
}

export function hhmm(minute: number): string {
  const h = Math.floor(minute / 60) % 24, m = minute % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/* ------------------------------------------------------------------ analytics */

/** Event names the page may report. Everything else comes from the server itself. */
export const CLIENT_EVENTS = ["open", "view_quest", "photo_picked", "view_feed", "view_scores", "share", "feedback"] as const;
export type EventType = (typeof CLIENT_EVENTS)[number] | "join" | "login" | "answer" | "retake" | "vote" | "run_start" | "round_start" | "round_end" | "notify" | "welcome" | "comment";

export interface GameEvent {
  t: number;
  /** Local date in the group's time zone, for daily charts. */
  day: string;
  type: EventType;
  playerId: string | null;
  roundId: string | null;
  props: Record<string, string | number | boolean>;
}

export function cleanProps(raw: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!isRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw).slice(0, 8)) {
    if (!/^[a-z][a-zA-Z0-9_]{0,23}$/.test(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = clean(v, 40);
  }
  return out;
}

export interface DayStats {
  day: string;
  opened: number;
  answered: number;
  joinedSoFar: number;
  answerRate: number;
  medianMinutesToAnswer: number | null;
  retakes: number;
  votes: number;
  comments: number;
  viewedFeed: number;
  fun: number;
  meh: number;
  cameBackNextDay: number | null;
  fromNotification: number;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** Daily engagement numbers from the event log, newest day first. */
export function insights(events: GameEvent[], players: Player[], days = 14) {
  const byDay = new Map<string, GameEvent[]>();
  for (const e of events) (byDay.get(e.day) ?? byDay.set(e.day, []).get(e.day)!).push(e);
  const sortedDays = [...byDay.keys()].sort().reverse().slice(0, days);
  const uniq = (es: GameEvent[], type: string, f: (e: GameEvent) => boolean = () => true) => new Set(es.filter((e) => e.type === type && e.playerId && f(e)).map((e) => e.playerId as string));
  const humans = new Set(players.filter((p) => !p.bot).map((p) => p.id));
  const human = (e: GameEvent) => !e.playerId || humans.has(e.playerId) || !players.some((p) => p.id === e.playerId);
  const stats: DayStats[] = sortedDays.map((day) => {
    const es = (byDay.get(day) ?? []).filter(human);
    const answered = uniq(es, "answer");
    const firstAnswers = es.filter((e) => e.type === "answer" && e.props["attempt"] === 1 && typeof e.props["minutesFromOpen"] === "number");
    const next = byDay.get(nextDay(day));
    const nextAnswered = next ? uniq(next.filter(human), "answer") : null;
    const joinedSoFar = players.filter((p) => !p.bot && localDayOf(p.joinedAt, events) <= day).length;
    return {
      day,
      opened: uniq(es, "open").size,
      answered: answered.size,
      joinedSoFar,
      answerRate: joinedSoFar ? answered.size / joinedSoFar : 0,
      medianMinutesToAnswer: median(firstAnswers.map((e) => e.props["minutesFromOpen"] as number)),
      retakes: es.filter((e) => e.type === "retake" || (e.type === "answer" && (e.props["attempt"] as number) > 1)).length,
      votes: es.filter((e) => e.type === "vote").length,
      comments: es.filter((e) => e.type === "comment").length,
      viewedFeed: uniq(es, "view_feed").size,
      fun: es.filter((e) => e.type === "feedback" && e.props["fun"] === true).length,
      meh: es.filter((e) => e.type === "feedback" && e.props["fun"] === false).length,
      cameBackNextDay: nextAnswered && answered.size ? [...answered].filter((p) => nextAnswered.has(p)).length / answered.size : null,
      fromNotification: uniq(es, "open", (e) => e.props["src"] === "sms" || e.props["src"] === "slack").size,
    };
  });
  const all = events.filter(human);
  const funnel = {
    sawWelcome: all.filter((e) => e.type === "welcome").length,
    joined: all.filter((e) => e.type === "join").length,
    opened: uniq(all, "open").size,
    viewedQuest: uniq(all, "view_quest").size,
    pickedPhoto: uniq(all, "photo_picked").size,
    answered: uniq(all, "answer").size,
    viewedFeed: uniq(all, "view_feed").size,
    voted: uniq(all, "vote").size,
    commented: uniq(all, "comment").size,
  };
  return { days: stats, funnel, totalEvents: events.length };
}

function nextDay(day: string): string {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
/** A player's join day, from their join event if logged, else their join time in UTC. */
function localDayOf(t: number, events: GameEvent[]): string {
  const e = events.find((x) => x.type === "join" && Math.abs(x.t - t) < 5_000);
  return e ? e.day : new Date(t).toISOString().slice(0, 10);
}
