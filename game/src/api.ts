import { randomBytes } from "node:crypto";
import {
  GameError, MAX_ATTEMPTS, MAX_PLAYERS, POINTS,
  applyJudgeRules, botAnswerTime, botComment, botName, botPhotoSvg, botVerdict, cleanCaption, cleanName, currentRound,
  defaultSetup, isTimely, leaderboard, newRound, parseSetup, questState, questsFor, runOf, unit,
} from "./core.js";
import type { Answer, GroupData, Player, Round } from "./core.js";
import type { GroupStore, Photos } from "./store.js";
import type { JudgeFn } from "./judge.js";

export interface Deps {
  store: GroupStore;
  photos: Photos;
  judge: JudgeFn;
  now?: () => number;
}

export interface Req {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  body: Record<string, unknown>;
}
export interface Res {
  status: number;
  headers?: Record<string, string>;
  json?: unknown;
  bytes?: Buffer;
}

const id = (n = 9) => randomBytes(n).toString("base64url");
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
const str = (v: unknown) => (typeof v === "string" ? v : "");

export class Api {
  private now: () => number;
  constructor(private readonly d: Deps) {
    this.now = d.now ?? Date.now;
  }

  async handle(req: Req): Promise<Res> {
    try {
      const r = await this.route(req);
      return r;
    } catch (e) {
      if (e instanceof GameError) return { status: e.status, json: { error: e.message } };
      console.error(e);
      return { status: 500, json: { error: "Something went wrong. Try again." } };
    }
  }

  private async route({ method, path, query, body }: Req): Promise<Res> {
    const p = path.replace(/^\/api/, "");
    if (method === "GET" && p === "/state") return { status: 200, json: await this.state(str(query["code"]), str(query["token"])) };
    if (method === "GET" && p === "/photo") return this.photo(str(query["code"]), str(query["token"]), str(query["key"]));
    if (method !== "POST") return { status: 404, json: { error: "Not found" } };
    const code = str(body["code"]).toUpperCase(), token = str(body["token"]);
    switch (p) {
      case "/groups": return { status: 200, json: await this.createGroup(body["name"]) };
      case "/join": return { status: 200, json: await this.join(code, body["name"]) };
      case "/start": return { status: 200, json: await this.start(code, token, body["setup"]) };
      case "/control": return { status: 200, json: await this.control(code, token, str(body["action"])) };
      case "/run": return { status: 200, json: await this.startRun(code, token) };
      case "/answer": return { status: 200, json: await this.answer(code, token, str(body["questId"]), body["image"], body["caption"]) };
      case "/vote": return { status: 200, json: await this.vote(code, token, str(body["questId"]), body["targetId"]) };
      case "/leave": return { status: 200, json: await this.leave(code, token) };
      case "/bots": return { status: 200, json: await this.addBots(code, token, body["count"]) };
      case "/remove-players": return { status: 200, json: await this.removePlayers(code, token) };
      default: return { status: 404, json: { error: "Not found" } };
    }
  }

  /* ------------------------------------------------------------ helpers */
  private async load(code: string): Promise<GroupData> {
    if (!/^[A-Z0-9]{4,8}$/.test(code)) throw new GameError("That game code doesn't look right", 404);
    const g = await this.d.store.load(code);
    if (!g) throw new GameError("No game with that code", 404);
    return g;
  }
  private me(g: GroupData, token: string): Player {
    const p = token ? g.players.find((x) => x.token === token) : undefined;
    if (!p) throw new GameError("Join the game first", 401);
    return p;
  }
  private gm(g: GroupData, token: string): Player {
    const p = this.me(g, token);
    if (p.id !== g.meta.gmId) throw new GameError("Only the game master can do that", 403);
    return p;
  }
  private live(g: GroupData): Round {
    const r = currentRound(g);
    if (!r || r.status !== "live") throw new GameError("No game is running");
    return r;
  }

  /* ------------------------------------------------------------ groups and players */
  async createGroup(rawName: unknown) {
    const name = cleanName(rawName);
    const t = this.now();
    const gm: Player = { id: id(), name, token: id(18), joinedAt: t };
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      if (await this.d.store.createGroup({ code, createdAt: t, gmId: gm.id, roundId: null, setup: defaultSetup() })) {
        await this.d.store.putPlayer(code, gm);
        return { code, token: gm.token, playerId: gm.id };
      }
    }
    throw new GameError("Couldn't create a game. Try again.", 503);
  }

  async join(code: string, rawName: unknown) {
    const g = await this.load(code);
    const name = cleanName(rawName);
    if (g.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new GameError("Someone in this game already has that name. Try another.");
    if (g.players.length >= MAX_PLAYERS) throw new GameError("This game is full");
    const p: Player = { id: id(), name, token: id(18), joinedAt: this.now() };
    await this.d.store.putPlayer(code, p);
    return { code, token: p.token, playerId: p.id };
  }

  async leave(code: string, token: string) {
    const g = await this.load(code);
    const me = this.me(g, token);
    if (me.id === g.meta.gmId) throw new GameError("The game master can't leave. You can remove everyone else instead.");
    await this.d.store.delPlayer(code, me.id);
    return { ok: true };
  }

  async removePlayers(code: string, token: string) {
    const g = await this.load(code);
    this.gm(g, token);
    for (const p of g.players) if (p.id !== g.meta.gmId) await this.d.store.delPlayer(code, p.id);
    return { ok: true };
  }

  async addBots(code: string, token: string, rawCount: unknown) {
    const g = await this.load(code);
    this.gm(g, token);
    const n = Math.max(1, Math.min(4, Number(rawCount) || 2));
    const existing = g.players.filter((p) => p.bot).length;
    if (g.players.length + n > MAX_PLAYERS) throw new GameError("This game is full");
    for (let i = 0; i < n; i++) {
      await this.d.store.putPlayer(code, { id: "bot" + id(5), name: botName(existing + i), token: "bot:" + id(18), joinedAt: this.now() + i, bot: true });
    }
    return { ok: true };
  }

  /* ------------------------------------------------------------ the game master */
  async start(code: string, token: string, rawSetup: unknown) {
    const g = await this.load(code);
    this.gm(g, token);
    const setup = parseSetup(rawSetup);
    const t = this.now();
    const cur = currentRound(g);
    if (cur && cur.status === "live") await this.d.store.putRound(code, { ...cur, status: "ended", endedAt: t });
    const round = newRound(t.toString(36) + id(3), setup, t);
    await this.d.store.putRound(code, round);
    await this.d.store.putMeta({ ...g.meta, roundId: round.id, setup });
    return { ok: true, roundId: round.id };
  }

  async control(code: string, token: string, action: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const r = this.live(g);
    const t = this.now();
    if (action === "openNext") {
      if (r.mode === "anytime") throw new GameError("In an any-time game each player opens quests by starting their run");
      const next = r.quests.filter((q) => questState(q, t) === "upcoming").sort((a, b) => a.opensAt - b.opensAt)[0];
      if (!next) throw new GameError("Every quest is already open");
      const shift = next.opensAt - t;
      r.quests = r.quests.map((q) => (q.opensAt >= next.opensAt ? { ...q, opensAt: q.opensAt - shift, closesAt: q.closesAt - shift } : q));
    } else if (action === "closeOpen") {
      if (r.mode === "anytime") throw new GameError("Any-time quests close on each player's own timer");
      r.quests = r.quests.map((q) => (questState(q, t) === "open" ? { ...q, closesAt: t } : q));
    } else if (action === "reveal") {
      r.status = "revealed";
      r.endedAt = t;
    } else if (action === "end") {
      r.status = "ended";
      r.endedAt = t;
    } else throw new GameError("Unknown action");
    await this.d.store.putRound(code, r);
    return { ok: true };
  }

  /* ------------------------------------------------------------ playing */
  async startRun(code: string, token: string) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const r = this.live(g);
    if (r.mode !== "anytime") throw new GameError("This game runs on one clock for everyone");
    await this.d.store.putRun(code, { roundId: r.id, playerId: me.id, startedAt: this.now() });
    return { ok: true };
  }

  async answer(code: string, token: string, questId: string, rawImage: unknown, rawCaption: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const r = this.live(g);
    const q = questsFor(g, r, me.id).find((x) => x.id === questId);
    const t = this.now();
    if (!q) throw new GameError("That quest isn't open for you", 404);
    if (questState(q, t) !== "open") throw new GameError("Time's up for this quest");
    const prev = g.answers.find((a) => a.roundId === r.id && a.playerId === me.id && a.questId === questId);
    if (prev && prev.attempts >= MAX_ATTEMPTS) throw new GameError("No tries left for this quest");
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(str(rawImage));
    if (!m) throw new GameError("Send a JPEG photo");
    const jpeg = Buffer.from(m[1] as string, "base64");
    if (jpeg.length > 2_500_000) throw new GameError("That photo is too large");
    if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new GameError("That isn't a JPEG photo");
    const caption = cleanCaption(rawCaption);

    let judged;
    let judgeName = "none";
    try {
      const reply = await this.d.judge({ quest: q, caption, jpeg });
      judgeName = reply.judge;
      judged = applyJudgeRules(reply);
    } catch (e) {
      console.warn("judge failed", e);
      judged = { status: "judged" as const, verdict: "yes" as const, comment: "The judge is napping, so this one counts.", hidden: false };
    }
    if (judged.status !== "judged") return { status: judged.status, reason: judged.reason };

    const photoKey = `${code}/${r.id}/${me.id}-${questId}-${id(6)}.jpg`;
    await this.d.photos.put(photoKey, jpeg, "image/jpeg");
    const a: Answer = {
      roundId: r.id, playerId: me.id, playerName: me.name, questId, verdict: judged.verdict, comment: judged.comment,
      points: POINTS[judged.verdict], at: t, timely: isTimely(q, t), attempts: (prev?.attempts ?? 0) + 1, caption, photoKey, hidden: judged.hidden, judge: judgeName,
    };
    await this.d.store.putAnswer(code, a);
    return { status: "judged", answer: this.answerView(code, token, a), attemptsLeft: MAX_ATTEMPTS - a.attempts };
  }

  async vote(code: string, token: string, questId: string, rawTarget: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const r = currentRound(g);
    if (!r || r.status !== "revealed") throw new GameError("Voting opens at the reveal");
    const target = typeof rawTarget === "string" ? rawTarget : null;
    if (target === me.id) throw new GameError("You can't vote for yourself");
    if (target && !g.answers.some((a) => a.roundId === r.id && a.playerId === target && a.questId === questId)) throw new GameError("Nothing to vote for there");
    const prev = g.votes.find((v) => v.roundId === r.id && v.playerId === me.id);
    const picks = { ...(prev?.picks ?? {}) };
    if (target) picks[questId] = target;
    else delete picks[questId];
    await this.d.store.putVote(code, { roundId: r.id, playerId: me.id, picks });
    return { ok: true };
  }

  async photo(code: string, token: string, key: string): Promise<Res> {
    const g = await this.load(code.toUpperCase());
    const me = this.me(g, token);
    const a = g.answers.find((x) => x.photoKey === key);
    if (!a) return { status: 404, json: { error: "No photo" } };
    const round = g.rounds.find((r) => r.id === a.roundId);
    const visible = a.playerId === me.id || (round?.status === "revealed" && !a.hidden);
    if (!visible) return { status: 404, json: { error: "No photo" } };
    const got = await this.d.photos.get(key);
    if (!got) return { status: 404, json: { error: "No photo" } };
    if ("url" in got) return { status: 302, headers: { location: got.url, "cache-control": "private, max-age=600" } };
    return { status: 200, headers: { "content-type": got.contentType, "cache-control": "private, max-age=600", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }, bytes: got.bytes };
  }

  /* ------------------------------------------------------------ test players */
  /** Moves bots along: they start any-time runs, answer quests and vote. Runs on every state read. */
  private async tickBots(g: GroupData) {
    const r = currentRound(g);
    const bots = g.players.filter((p) => p.bot);
    if (!r || !bots.length) return;
    const t = this.now();
    const code = g.meta.code;
    for (const b of bots) {
      if (r.status === "live") {
        if (r.mode === "anytime" && !runOf(g, r.id, b.id)) {
          const startAt = Math.max(r.startedAt, b.joinedAt) + Math.floor(5_000 + 40_000 * unit(b.id + r.id));
          if (t >= startAt) {
            const run = { roundId: r.id, playerId: b.id, startedAt: startAt };
            await this.d.store.putRun(code, run);
            g.runs.push(run);
          }
        }
        for (const q of questsFor(g, r, b.id)) {
          if (g.answers.some((a) => a.roundId === r.id && a.playerId === b.id && a.questId === q.id)) continue;
          const at = botAnswerTime(b.id, q);
          if (t < at || at < b.joinedAt) continue;
          const photoKey = `${code}/${r.id}/${b.id}-${q.id}.svg`;
          await this.d.photos.put(photoKey, Buffer.from(botPhotoSvg(b.name, q.text, b.id + q.id)), "image/svg+xml");
          const verdict = botVerdict(b.id, q);
          const a: Answer = { roundId: r.id, playerId: b.id, playerName: b.name, questId: q.id, verdict, comment: botComment(b.id, q), points: POINTS[verdict], at, timely: isTimely(q, at), attempts: 1, caption: "", photoKey, hidden: false, judge: "bot" };
          await this.d.store.putAnswer(code, a);
          g.answers.push(a);
        }
      } else if (r.status === "revealed" && !g.votes.some((v) => v.roundId === r.id && v.playerId === b.id) && t >= (r.endedAt ?? 0) + 4_000) {
        const picks: Record<string, string> = {};
        for (const q of r.quests) {
          const others = g.answers.filter((a) => a.roundId === r.id && a.questId === q.id && a.playerId !== b.id && !a.hidden);
          const pick = others[Math.floor(unit(b.id + q.id + "vote") * others.length)];
          if (pick) picks[q.id] = pick.playerId;
        }
        const v = { roundId: r.id, playerId: b.id, picks };
        await this.d.store.putVote(code, v);
        g.votes.push(v);
      }
    }
  }

  /* ------------------------------------------------------------ the view */
  private photoUrl(code: string, token: string, key: string | null) {
    return key ? `/api/photo?code=${encodeURIComponent(code)}&token=${encodeURIComponent(token)}&key=${encodeURIComponent(key)}` : null;
  }
  private answerView(code: string, token: string, a: Answer) {
    return { verdict: a.verdict, comment: a.comment, points: a.points, timely: a.timely, attempts: a.attempts, caption: a.caption, photo: this.photoUrl(code, token, a.photoKey), judge: a.judge };
  }

  /** Everything one player may see. Other players' photos and verdicts stay on the server until the reveal. */
  async state(rawCode: string, token: string) {
    const code = rawCode.toUpperCase();
    const g = await this.load(code);
    const me = this.me(g, token);
    await this.tickBots(g);
    const t = this.now();
    const isGm = me.id === g.meta.gmId;
    const r = currentRound(g);
    const roundView = r && {
      id: r.id, status: r.status, mode: r.mode, story: r.story, startedAt: r.startedAt,
      myRunStartedAt: runOf(g, r.id, me.id)?.startedAt ?? null,
      questCount: r.quests.length,
      quests: questsFor(g, r, me.id).map((q) => ({ id: q.id, text: q.text, type: q.type, kind: q.kind, after: q.after, open: q.open, opensAt: q.opensAt, closesAt: q.closesAt })),
    };
    const mine = r ? Object.fromEntries(g.answers.filter((a) => a.roundId === r.id && a.playerId === me.id).map((a) => [a.questId, this.answerView(code, token, a)])) : {};
    const myVote = r ? g.votes.find((v) => v.roundId === r.id && v.playerId === me.id)?.picks ?? {} : {};
    const reveal = r && r.status === "revealed"
      ? r.quests.map((q) => ({
          questId: q.id, text: q.text,
          entries: g.answers.filter((a) => a.roundId === r.id && a.questId === q.id).map((a) => ({
            playerId: a.playerId, name: g.players.find((p) => p.id === a.playerId)?.name ?? a.playerName, verdict: a.verdict, comment: a.comment, points: a.points, caption: a.caption,
            photo: !a.hidden || a.playerId === me.id ? this.photoUrl(code, token, a.photoKey) : null, hidden: a.hidden,
            votes: g.votes.filter((v) => v.roundId === r.id && v.picks[q.id] === a.playerId && v.playerId !== a.playerId).length,
          })),
        }))
      : null;
    const history = g.rounds.filter((x) => x.id !== r?.id || r.status !== "live").sort((a, b) => b.startedAt - a.startedAt).slice(0, 30).map((x) => ({
      id: x.id, title: x.story.title, startedAt: x.startedAt, mode: x.mode, status: x.status, questCount: x.quests.length, leaderboard: leaderboard(g, x),
    }));
    return {
      now: t,
      code,
      me: { id: me.id, name: me.name, isGm },
      players: g.players.map((p) => ({ id: p.id, name: p.name, bot: !!p.bot, isGm: p.id === g.meta.gmId })),
      round: roundView,
      myAnswers: mine,
      myVotes: myVote,
      leaderboard: r ? leaderboard(g, r) : [],
      progress: r ? Object.fromEntries(g.players.map((p) => [p.id, g.answers.filter((a) => a.roundId === r.id && a.playerId === p.id).length])) : {},
      started: r && r.mode === "anytime" ? g.runs.filter((x) => x.roundId === r.id).map((x) => x.playerId) : null,
      reveal,
      history,
      setup: isGm ? g.meta.setup : undefined,
      maxAttempts: MAX_ATTEMPTS,
    };
  }
}
