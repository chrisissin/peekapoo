import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import {
  CLIENT_EVENTS, DEFAULT_DAILY, GameError, MAX_ATTEMPTS, MAX_PLAYERS, POINTS,
  applyJudgeRules, botAnswerTime, botComment, botReply, botName, botPhotoSvg, botVerdict, cleanCaption, cleanName, cleanProps, currentRound,
  dailyRoundId, defaultSetup, hhmm, insights, isTimely, leaderboard, localParts, newRound, parseDaily, parseSetup, pickDailyQuest,
  questState, questsFor, runOf, unit,
} from "./core.js";
import type { Account, Answer, Comment, EventType, GameEvent, GroupData, Player, Round } from "./core.js";
import type { GroupStore, Photos } from "./store.js";
import type { JudgeFn } from "./judge.js";
import type { Notifier } from "./notify.js";

export interface Deps {
  store: GroupStore;
  photos: Photos;
  judge: JudgeFn;
  notifier: Notifier;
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

/* ------------------------------------------------------------------ PINs */
const MAX_FAILED_LOGINS = 8;
const LOCK_MS = 15 * 60_000;
function cleanPin(raw: unknown): string {
  const pin = str(raw).trim();
  if (!/^\d{4,8}$/.test(pin)) throw new GameError("Choose a PIN of 4 to 8 digits");
  return pin;
}
function hashPin(pin: string): string {
  const salt = randomBytes(12).toString("base64url");
  return `${salt}:${scryptSync(pin, salt, 32).toString("base64url")}`;
}
function pinMatches(pin: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const a = scryptSync(pin, salt, 32), b = Buffer.from(hash, "base64url");
  return a.length === b.length && timingSafeEqual(a, b);
}
function cleanPhone(raw: unknown): string | null {
  const s = str(raw).replace(/[\s().-]/g, "");
  if (!s) return null;
  // "+778…" with ten digits is a North American number missing its 1 (no country uses a 9-digit +7 number).
  const e164 = /^\+[2-9]\d{9}$/.test(s) ? "+1" + s.slice(1) : s.startsWith("+") ? s : /^\d{10}$/.test(s) ? "+1" + s : /^1\d{10}$/.test(s) ? "+" + s : s;
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) throw new GameError("Enter a phone number with its country code, like +1 604 555 0100");
  return e164;
}
const maskPhone = (p: string) => p.slice(0, 3) + "•••" + p.slice(-3);

export class Api {
  private now: () => number;
  constructor(private readonly d: Deps) {
    this.now = d.now ?? Date.now;
  }

  async handle(req: Req): Promise<Res> {
    try {
      return await this.route(req);
    } catch (e) {
      if (e instanceof GameError) return { status: e.status, json: { error: e.message } };
      console.error(e);
      return { status: 500, json: { error: "Something went wrong. Try again." } };
    }
  }

  private async route({ method, path, query, body }: Req): Promise<Res> {
    const p = path.replace(/^\/api/, "");
    if (method === "GET") {
      const code = str(query["code"]).toUpperCase(), token = str(query["token"]);
      if (p === "/state") return { status: 200, json: await this.state(code, token) };
      if (p === "/photo") return this.photo(code, token, str(query["key"]));
      if (p === "/insights") return { status: 200, json: await this.insights(code, token) };
      if (p === "/insights.csv") return this.eventsCsv(code, token);
      if (p === "/account") return { status: 200, json: await this.accountView(str(query["account"])) };
      if (p === "/invite") return { status: 200, json: await this.inviteInfo(code, str(query["claim"])) };
      if (p === "/preview") return { status: 200, json: await this.preview(code, str(query["claim"])) };
      return { status: 404, json: { error: "Not found" } };
    }
    if (method !== "POST") return { status: 404, json: { error: "Not found" } };
    const code = str(body["code"]).toUpperCase(), token = str(body["token"]);
    switch (p) {
      case "/groups": return { status: 200, json: await this.createGroup(body["name"], body["pin"], str(body["timezone"]), str(body["account"])) };
      case "/join": return { status: 200, json: await this.join(code, body["name"], body["pin"], str(body["account"])) };
      case "/account/link": return { status: 200, json: await this.linkSession(code, token) };
      case "/claim": return { status: 200, json: await this.claim(code, str(body["claim"]), body["pin"], str(body["account"])) };
      case "/players/add": return { status: 200, json: await this.addPlayer(code, token, body["name"], body["phone"], str(body["siteUrl"])) };
      case "/players/update": return { status: 200, json: await this.updatePlayer(code, token, str(body["playerId"]), body) };
      case "/players/remove": return { status: 200, json: await this.removePlayer(code, token, str(body["playerId"])) };
      case "/players/invite": return { status: 200, json: await this.reinvite(code, token, str(body["playerId"]), str(body["siteUrl"])) };
      case "/players/link": return { status: 200, json: await this.playerLink(code, token, str(body["playerId"]), str(body["siteUrl"])) };
      case "/login": return { status: 200, json: await this.login(code, body["name"], body["pin"]) };
      case "/pin": return { status: 200, json: await this.setPin(code, token, body["pin"]) };
      case "/me": return { status: 200, json: await this.setMe(code, token, body["phone"]) };
      case "/phone/code": return { status: 200, json: await this.phoneCode(code, token, str(body["playerId"])) };
      case "/phone/verify": return { status: 200, json: await this.phoneVerify(code, token, str(body["playerId"]), str(body["otp"])) };
      case "/start": return { status: 200, json: await this.start(code, token, body["setup"]) };
      case "/control": return { status: 200, json: await this.control(code, token, str(body["action"])) };
      case "/daily": return { status: 200, json: await this.setDaily(code, token, body["daily"], str(body["siteUrl"])) };
      case "/notify-test": return { status: 200, json: await this.notifyTest(code, token) };
      case "/notify-now": return { status: 200, json: await this.notifyNow(code, token) };
      case "/notify-player": return { status: 200, json: await this.notifyPlayer(code, token, str(body["playerId"])) };
      case "/run": return { status: 200, json: await this.startRun(code, token) };
      case "/answer": return { status: 200, json: await this.answer(code, token, str(body["questId"]), body["image"], body["caption"]) };
      case "/vote": return { status: 200, json: await this.vote(code, token, str(body["questId"]), body["targetId"]) };
      case "/comment": return { status: 200, json: await this.comment(code, token, str(body["questId"]), str(body["targetId"]), body["text"]) };
      case "/comment/delete": return { status: 200, json: await this.deleteComment(code, token, str(body["id"])) };
      case "/track": return { status: 200, json: await this.track(code, token, str(body["type"]), body["props"]) };
      case "/leave": return { status: 200, json: await this.leave(code, token) };
      case "/bots": return { status: 200, json: await this.addBots(code, token, body["count"]) };
      case "/remove-players": return { status: 200, json: await this.removePlayers(code, token) };
      case "/bots/remove": return { status: 200, json: await this.removeBots(code, token) };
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
    if (!p) throw new GameError("Log in first", 401);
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
  private tz(g: GroupData) {
    return g.meta.daily?.timezone ?? DEFAULT_DAILY.timezone;
  }
  /** Records an analytics event. Never fails the request it belongs to. */
  private async ev(g: GroupData, type: EventType, playerId: string | null, roundId: string | null, props: GameEvent["props"] = {}) {
    const t = this.now();
    try {
      await this.d.store.addEvent(g.meta.code, { t, day: localParts(t, this.tz(g)).date, type, playerId, roundId, props });
    } catch (e) {
      console.warn("event not saved", type, e);
    }
  }
  private session(code: string, p: Player, acct?: Account | null) {
    return { code, token: p.token, playerId: p.id, name: p.name, ...(acct ? { account: `${acct.id}.${acct.secret}`, accountName: acct.name } : {}) };
  }

  /* ------------------------------------------------------------ accounts: one sign-in for every game */
  private async accountFrom(raw: string): Promise<Account | null> {
    const [aid, secret] = raw.split(".");
    if (!aid || !secret || !/^[A-Za-z0-9_-]{6,40}$/.test(aid)) return null;
    const a = await this.d.store.account(aid);
    if (!a) return null;
    const x = Buffer.from(secret), y = Buffer.from(a.secret);
    return x.length === y.length && timingSafeEqual(x, y) ? a : null;
  }
  private async newAccount(name: string, pinHash: string | undefined, code: string): Promise<Account> {
    const a: Account = { id: id(9), secret: id(18), name, games: [code], createdAt: this.now(), ...(pinHash ? { pinHash } : {}) };
    await this.d.store.putAccount(a);
    return a;
  }
  private async addGame(a: Account, code: string) {
    if (a.games.includes(code)) return;
    a.games = [...a.games.filter((c) => c !== code), code].slice(-50);
    await this.d.store.putAccount(a);
  }
  /** Gives a player who joined before accounts existed an account, so their device can open other games without signing in. */
  private async ensureAccount(code: string, p: Player): Promise<Account> {
    if (p.accountId) {
      const a = await this.d.store.account(p.accountId);
      if (a) {
        await this.addGame(a, code);
        return a;
      }
    }
    const a = await this.newAccount(p.name, p.pinHash, code);
    await this.d.store.putPlayer(code, { ...p, accountId: a.id });
    return a;
  }

  async linkSession(code: string, token: string) {
    const g = await this.load(code);
    const me = this.me(g, token);
    return this.session(code, me, await this.ensureAccount(code, me));
  }

  /** The games a signed-in device can open, with each game's player token. */
  async accountView(raw: string) {
    const a = await this.accountFrom(raw);
    if (!a) throw new GameError("Sign in again", 401);
    const games = [];
    const keep: string[] = [];
    for (const code of [...a.games].reverse()) {
      const g = await this.d.store.load(code);
      const p = g?.players.find((x) => x.accountId === a.id);
      if (!g || !p) continue;
      keep.unshift(code);
      const r = currentRound(g);
      const answered = r ? g.answers.some((x) => x.roundId === r.id && x.playerId === p.id) : false;
      games.push({ code, token: p.token, name: p.name, isGm: p.id === g.meta.gmId, players: g.players.filter((x) => !x.bot).length,
        title: r?.story.title || (r?.id.startsWith("d") ? "Daily quest" : "") || "Peekapoo game", live: r?.status === "live", answered, daily: !!g.meta.daily?.enabled });
    }
    if (keep.length !== a.games.length) await this.d.store.putAccount({ ...a, games: keep });
    return { name: a.name, hasPin: !!a.pinHash, games };
  }

  /* ------------------------------------------------------------ groups, players and login */
  async createGroup(rawName: unknown, rawPin: unknown, timezone: string, accountToken = "") {
    const acct = accountToken ? await this.accountFrom(accountToken) : null;
    const name = cleanName(rawName || acct?.name);
    const pinHash = acct?.pinHash ?? hashPin(cleanPin(rawPin));
    const t = this.now();
    const gm: Player = { id: id(), name, token: id(18), joinedAt: t, pinHash };
    const daily = { ...DEFAULT_DAILY, ...(timezone && parseDailyTz(timezone) ? { timezone } : {}) };
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      if (await this.d.store.createGroup({ code, createdAt: t, gmId: gm.id, roundId: null, setup: defaultSetup(), daily })) {
        const a = acct ?? (await this.newAccount(name, pinHash, code));
        if (acct) await this.addGame(acct, code);
        gm.accountId = a.id;
        await this.d.store.putPlayer(code, gm);
        const g = (await this.d.store.load(code)) as GroupData;
        await this.ev(g, "join", gm.id, null, { role: "gm", account: !!acct });
        return this.session(code, gm, a);
      }
    }
    throw new GameError("Couldn't create a game. Try again.", 503);
  }

  async join(code: string, rawName: unknown, rawPin: unknown, accountToken = "") {
    const g = await this.load(code);
    const acct = accountToken ? await this.accountFrom(accountToken) : null;
    if (acct) {
      const already = g.players.find((p) => p.accountId === acct.id);
      if (already) {
        await this.addGame(acct, code);
        return this.session(code, already, acct);
      }
    }
    const name = cleanName(rawName || acct?.name);
    if (g.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new GameError(acct ? `Someone in this game is already called ${name}. Pick another name for this game.` : "Someone in this game already has that name. If it's you, log in instead.", 409);
    }
    if (g.players.length >= MAX_PLAYERS) throw new GameError("This game is full");
    // A PIN is optional at first, so a new player can try the game before signing up. They pick one after playing.
    const pinHash = acct?.pinHash ?? (str(rawPin).trim() ? hashPin(cleanPin(rawPin)) : undefined);
    const p: Player = { id: id(), name, token: id(18), joinedAt: this.now(), ...(pinHash ? { pinHash } : {}) };
    const a = acct ?? (await this.newAccount(name, pinHash, code));
    if (acct) await this.addGame(acct, code);
    p.accountId = a.id;
    await this.d.store.putPlayer(code, p);
    await this.ev(g, "join", p.id, null, { account: !!acct, pin: !!pinHash });
    return this.session(code, p, a);
  }

  async login(code: string, rawName: unknown, rawPin: unknown) {
    const g = await this.load(code);
    const name = cleanName(rawName);
    const pin = str(rawPin).trim();
    const p = g.players.find((x) => x.name.toLowerCase() === name.toLowerCase() && !x.bot);
    const wrong = new GameError("That name and PIN don't match", 401);
    if (!p) throw wrong;
    const t = this.now();
    if (p.lockedUntil && p.lockedUntil > t) throw new GameError("Too many tries. Wait 15 minutes, or ask the game master.", 429);
    if (!p.pinHash) throw new GameError(p.claim ? "You haven't picked a PIN yet. Open the invite link from your game master." : "This player has no PIN yet. Open the game on the device you joined with and set one under Me.", 401);
    if (!pinMatches(pin, p.pinHash)) {
      const failed = (p.failedLogins ?? 0) + 1;
      await this.d.store.putPlayer(code, { ...p, failedLogins: failed >= MAX_FAILED_LOGINS ? 0 : failed, lockedUntil: failed >= MAX_FAILED_LOGINS ? t + LOCK_MS : p.lockedUntil });
      throw wrong;
    }
    const clean = { ...p, failedLogins: 0, lockedUntil: 0 };
    if (p.failedLogins || p.lockedUntil) await this.d.store.putPlayer(code, clean);
    await this.ev(g, "login", p.id, null, {});
    return this.session(code, clean, await this.ensureAccount(code, clean));
  }

  async setPin(code: string, token: string, rawPin: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const pinHash = hashPin(cleanPin(rawPin));
    await this.d.store.putPlayer(code, { ...me, pinHash });
    // One PIN for the person: update every game this account plays.
    const a = me.accountId ? await this.d.store.account(me.accountId) : null;
    if (a) {
      await this.d.store.putAccount({ ...a, pinHash }); // one PIN for the person, across games
      for (const c of a.games) {
        if (c === code) continue;
        const other = await this.d.store.load(c);
        const p = other?.players.find((x) => x.accountId === a.id);
        if (p) await this.d.store.putPlayer(c, { ...p, pinHash });
      }
    }
    return { ok: true };
  }

  async setMe(code: string, token: string, rawPhone: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const phone = cleanPhone(rawPhone);
    const next: Player = { ...me };
    if (phone) {
      if (phone !== me.phone) next.phoneVerified = false;
      next.phone = phone;
    } else {
      delete next.phone;
      delete next.phoneVerified;
    }
    await this.d.store.putPlayer(code, next);
    return { ok: true, ...(phone ? await this.startVerification(code, next) : {}) };
  }

  async leave(code: string, token: string) {
    const g = await this.load(code);
    const me = this.me(g, token);
    if (me.id === g.meta.gmId) throw new GameError("The game master can't leave. You can log out instead.");
    await this.d.store.delPlayer(code, me.id);
    const a = me.accountId ? await this.d.store.account(me.accountId) : null;
    if (a) await this.d.store.putAccount({ ...a, games: a.games.filter((c) => c !== code) });
    return { ok: true };
  }

  async removePlayers(code: string, token: string) {
    const g = await this.load(code);
    this.gm(g, token);
    for (const p of g.players) if (p.id !== g.meta.gmId) await this.d.store.delPlayer(code, p.id);
    return { ok: true };
  }

  /** Test players and everything they did go away, so leaderboards and scores show only real people. */
  async removeBots(code: string, token: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const bots = g.players.filter((p) => p.bot);
    for (const b of bots) await this.d.store.purgePlayer(code, g, b.id);
    // Votes real players cast for test players no longer count either.
    const botIds = new Set(bots.map((b) => b.id));
    for (const v of g.votes) {
      if (botIds.has(v.playerId)) continue;
      const picks = Object.fromEntries(Object.entries(v.picks).filter(([, target]) => !botIds.has(target)));
      if (Object.keys(picks).length !== Object.keys(v.picks).length) await this.d.store.putVote(code, { ...v, picks });
    }
    return { ok: true, removed: bots.length };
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

  /* ------------------------------------------------------------ the game master's player list */
  private inviteLink(g: GroupData, p: Player, siteUrl = "", src = "invite") {
    return `${siteUrl || g.meta.siteUrl || ""}/?g=${g.meta.code}&claim=${p.claim}&src=${src}`;
  }
  private player(g: GroupData, playerId: string): Player {
    const p = g.players.find((x) => x.id === playerId && !x.bot);
    if (!p) throw new GameError("No such player", 404);
    return p;
  }
  private nameFree(g: GroupData, name: string, exceptId = "") {
    if (g.players.some((x) => x.id !== exceptId && x.name.toLowerCase() === name.toLowerCase())) throw new GameError(`Someone in this game is already called ${name}`, 409);
  }

  /* ------------------------------------------------------------ phone verification (the AWS SMS sandbox) */
  private async sandboxOn(): Promise<boolean> {
    const sb = this.d.notifier.sandbox;
    if (!sb) return false;
    try {
      return await sb.inSandbox();
    } catch (e) {
      console.warn("sandbox status unknown", e);
      return false;
    }
  }
  private phoneStatus(p: Player, sandbox: boolean): "none" | "verified" | "needs_code" {
    return !p.phone ? "none" : !sandbox || p.phoneVerified ? "verified" : "needs_code";
  }
  /** After a number is added or changed: in the sandbox, text it a code (unless SNS already knows it). */
  private async startVerification(code: string, p: Player): Promise<{ verify: "sent" | "not_needed" | "failed"; reason?: string }> {
    if (!p.phone || p.phoneVerified) return { verify: "not_needed" };
    const sb = this.d.notifier.sandbox;
    if (!sb || !(await this.sandboxOn())) return { verify: "not_needed" };
    try {
      if ((await sb.verified()).has(p.phone)) {
        await this.d.store.putPlayer(code, { ...p, phoneVerified: true });
        return { verify: "not_needed" };
      }
      await sb.sendCode(p.phone);
      await this.d.store.putPlayer(code, { ...p, codeSentAt: this.now() });
      return { verify: "sent" };
    } catch (e) {
      console.warn("sandbox code failed", e);
      return { verify: "failed", reason: (e as Error).message.slice(0, 120) };
    }
  }
  /** The player themselves, or the game master acting for a player. */
  private target(g: GroupData, token: string, playerId: string): Player {
    const me = this.me(g, token);
    if (!playerId || playerId === me.id) return me;
    if (me.id !== g.meta.gmId) throw new GameError("Only the game master can do that", 403);
    return this.player(g, playerId);
  }

  async phoneCode(code: string, token: string, playerId: string) {
    const g = await this.load(code);
    const p = this.target(g, token, playerId);
    if (!p.phone) throw new GameError("Add a mobile number first");
    if (p.codeSentAt && this.now() - p.codeSentAt < 60_000) throw new GameError("A code was just sent. Wait a minute before asking for another.", 429);
    const r = await this.startVerification(code, { ...p, phoneVerified: false });
    if (r.verify === "failed") throw new GameError(`AWS couldn't send a code: ${r.reason}`, 502);
    return { ok: true, ...r };
  }

  async phoneVerify(code: string, token: string, playerId: string, otp: string) {
    const g = await this.load(code);
    const p = this.target(g, token, playerId);
    if (!p.phone) throw new GameError("Add a mobile number first");
    if (!/^\d{4,8}$/.test(otp.trim())) throw new GameError("Type the code from the text message");
    const sb = this.d.notifier.sandbox;
    if (sb && (await this.sandboxOn())) {
      try {
        await sb.verify(p.phone, otp);
      } catch (e) {
        const m = (e as Error).message;
        throw new GameError(/match|invalid|incorrect|expired|verification/i.test(m) ? "That code doesn't match, or it expired. Check the text, or send a new code." : `AWS couldn't check the code: ${m.slice(0, 100)}`);
      }
    }
    await this.d.store.putPlayer(code, { ...p, phoneVerified: true });
    return { ok: true };
  }

  /** The game master adds someone who hasn't joined yet. They get an invite link and choose their own PIN. */
  async addPlayer(code: string, token: string, rawName: unknown, rawPhone: unknown, siteUrl: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const name = cleanName(rawName);
    this.nameFree(g, name);
    if (g.players.length >= MAX_PLAYERS) throw new GameError("This game is full");
    const phone = cleanPhone(rawPhone);
    const p: Player = { id: id(), name, token: id(18), joinedAt: this.now(), claim: id(12), ...(phone ? { phone } : {}) };
    await this.d.store.putPlayer(code, p);
    await this.ev(g, "join", p.id, null, { addedBy: "gm" });
    const cur = currentRound(g);
    return { ok: true, playerId: p.id, link: this.inviteLink(g, p, siteUrl), buzz: cur && cur.status === "live" ? this.buzz(g, cur, null) : [], ...(phone ? await this.startVerification(code, p) : {}) };
  }

  async updatePlayer(code: string, token: string, playerId: string, body: Record<string, unknown>) {
    const g = await this.load(code);
    this.gm(g, token);
    const p = this.player(g, playerId);
    const next: Player = { ...p };
    if (body["name"] !== undefined) {
      next.name = cleanName(body["name"]);
      this.nameFree(g, next.name, p.id);
    }
    let phoneChanged = false;
    if (body["phone"] !== undefined && body["phone"] !== "keep") {
      const phone = cleanPhone(body["phone"]);
      if (phone) {
        phoneChanged = phone !== p.phone;
        if (phoneChanged) next.phoneVerified = false;
        next.phone = phone;
      } else {
        delete next.phone;
        delete next.phoneVerified;
      }
    }
    await this.d.store.putPlayer(code, next);
    return { ok: true, ...(phoneChanged ? await this.startVerification(code, next) : {}) };
  }

  async removePlayer(code: string, token: string, playerId: string) {
    const g = await this.load(code);
    const gm = this.gm(g, token);
    const p = this.player(g, playerId);
    if (p.id === gm.id) throw new GameError("You can't remove yourself as game master");
    await this.d.store.delPlayer(code, p.id);
    const a = p.accountId ? await this.d.store.account(p.accountId) : null;
    if (a) await this.d.store.putAccount({ ...a, games: a.games.filter((c) => c !== code) });
    return { ok: true };
  }

  /**
   * The link to send a player. Someone invited keeps the same personal link (so one already sent still works);
   * someone who joined without a PIN gets a personal link back in; everyone else gets the game's link.
   */
  async playerLink(code: string, token: string, playerId: string, siteUrl: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const p = this.player(g, playerId);
    const r = currentRound(g);
    const buzz = r && r.status === "live" ? this.buzz(g, r, p.id) : [];
    const phone = p.phone ?? null; // game master only: the full number, so their own Messages app can text it
    if (p.claim) return { link: this.inviteLink(g, p, siteUrl), kind: "invite", buzz, phone };
    if (!p.pinHash) {
      const next = { ...p, claim: id(12) };
      await this.d.store.putPlayer(code, next);
      return { link: this.inviteLink(g, next, siteUrl), kind: "invite", buzz, phone };
    }
    return { link: `${siteUrl || g.meta.siteUrl || ""}/?g=${code}&src=invite`, kind: "game", buzz, phone };
  }

  /** A fresh invite link, which also lets a player who forgot their PIN choose a new one. */
  async reinvite(code: string, token: string, playerId: string, siteUrl: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const p = { ...this.player(g, playerId), claim: id(12) };
    await this.d.store.putPlayer(code, p);
    return { ok: true, link: this.inviteLink(g, p, siteUrl) };
  }

  /** What a new visitor sees before joining: who's playing, today's quest, who has already found it. No photos. */
  async preview(code: string, claim: string) {
    const g = await this.load(code);
    const t = this.now();
    const r = currentRound(g);
    const people = g.players.filter((p) => !p.bot);
    const gm = people.find((p) => p.id === g.meta.gmId);
    const invited = claim ? g.players.find((p) => p.claim && p.claim === claim) : undefined;
    const live = r && r.status === "live";
    const open = live && r.mode === "together" ? r.quests.filter((q) => questState(q, t) === "open") : [];
    const posted = live ? [...new Set(g.answers.filter((a) => a.roundId === r.id).map((a) => a.playerId))].map((pid) => g.players.find((p) => p.id === pid)).filter((p): p is Player => !!p && !p.bot).map((p) => p.name) : [];
    const daily = g.meta.daily ?? DEFAULT_DAILY;
    await this.ev(g, "welcome", invited?.id ?? null, r?.id ?? null, { invite: !!invited });
    return {
      gm: gm?.name ?? null,
      title: (r?.story.title || g.meta.setup.story.title) || "",
      players: people.map((p) => p.name).slice(0, 8),
      playerCount: people.length,
      invitedName: invited?.name ?? null,
      inviteJoined: !!invited?.pinHash,
      quest: open[0] ? { text: open[0].text, type: open[0].type, closesAt: open[0].closesAt } : null,
      anytime: !!(live && r.mode === "anytime"),
      questCount: r?.quests.length ?? 0,
      posted,
      next: daily.enabled ? { opens: hhmm(daily.startMinute), closes: hhmm(daily.endMinute) } : null,
      now: t,
    };
  }

  async inviteInfo(code: string, claim: string) {
    const g = await this.load(code);
    const p = claim ? g.players.find((x) => x.claim && x.claim === claim) : undefined;
    if (!p) throw new GameError("This invite link has already been used or replaced. Ask the game master for a new one.", 404);
    return { name: p.name, joined: !!p.pinHash };
  }

  /** Opens an invite link: the player picks a PIN (or uses their account's) and is logged in. */
  async claim(code: string, claim: string, rawPin: unknown, accountToken: string) {
    const g = await this.load(code);
    const p = claim ? g.players.find((x) => x.claim && x.claim === claim) : undefined;
    if (!p) throw new GameError("This invite link has already been used or replaced. Ask the game master for a new one.", 404);
    let acct = accountToken ? await this.accountFrom(accountToken) : null;
    if (acct && g.players.some((x) => x.accountId === acct!.id && x.id !== p.id)) acct = null; // that device is someone else in this game
    const pinHash = rawPin !== undefined && str(rawPin) !== "" ? hashPin(cleanPin(rawPin)) : acct?.pinHash ?? p.pinHash;
    const next: Player = { ...p, failedLogins: 0, lockedUntil: 0, ...(pinHash ? { pinHash } : {}) };
    delete next.claim;
    const a = acct ?? (p.accountId ? await this.d.store.account(p.accountId) : null) ?? (await this.newAccount(p.name, pinHash, code));
    next.accountId = a.id;
    await this.d.store.putPlayer(code, next);
    await this.addGame(a, code);
    if (pinHash && (!a.pinHash || rawPin !== undefined)) await this.d.store.putAccount({ ...a, pinHash });
    await this.ev(g, "login", p.id, null, { via: "invite", pin: !!pinHash });
    return this.session(code, next, { ...a, ...(pinHash ? { pinHash } : {}) });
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
    await this.ev(g, "round_start", null, round.id, { auto: false, quests: round.quests.length });
    const notified = await this.notifyRound({ ...g, meta: { ...g.meta, roundId: round.id } }, round, "start");
    return { ok: true, roundId: round.id, notified: notified.results };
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
    } else if (action === "reveal" || action === "end") {
      r.status = action === "reveal" ? "revealed" : "ended";
      r.endedAt = t;
      await this.ev(g, "round_end", null, r.id, { auto: false, how: action });
    } else throw new GameError("Unknown action");
    await this.d.store.putRound(code, r);
    return { ok: true };
  }

  async setDaily(code: string, token: string, raw: unknown, siteUrl: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const daily = parseDaily(raw, g.meta.daily ?? DEFAULT_DAILY);
    const meta = { ...g.meta, daily };
    if (/^https?:\/\/[a-z0-9.:-]+$/i.test(siteUrl)) meta.siteUrl = siteUrl;
    await this.d.store.putMeta(meta);
    await this.d.store.setDaily(code, daily.enabled);
    if (daily.enabled) await this.tickGroup(code);
    return { ok: true };
  }

  async notifyTest(code: string, token: string) {
    const g = await this.load(code);
    const me = this.gm(g, token);
    const daily = g.meta.daily ?? DEFAULT_DAILY;
    const results: string[] = [];
    const text = `Peekapoo test: daily reminders work. ${this.link(g, "test")}`;
    if (daily.slackWebhook) results.push(await this.d.notifier.slack(daily.slackWebhook, text).then(() => "Slack: sent", (e: Error) => `Slack: failed (${e.message})`));
    if (daily.sms) {
      if (!me.phone) results.push("SMS: add your own number under Me to test it");
      else results.push(await this.d.notifier.sms(me.phone, text).then(() => `SMS: AWS accepted a text to ${maskPhone(me.phone as string)}. If it doesn't arrive in a minute, check the SNS sandbox and spend limit`, (e: Error) => `SMS: failed (${e.message})`));
    }
    if (!results.length) throw new GameError("No reminders are set up yet: paste a Slack webhook URL or tick Text players, then press Save");
    return { results };
  }

  private link(g: GroupData, src: string) {
    return `${g.meta.siteUrl ?? ""}/?g=${g.meta.code}&src=${src}`;
  }

  /* ------------------------------------------------------------ the daily scheduler */
  /** Runs every few minutes from EventBridge (and on page loads): opens and closes daily games. */
  async tickAll() {
    const codes = await this.d.store.dailyCodes();
    for (const code of codes) {
      try {
        await this.tickGroup(code);
      } catch (e) {
        console.error("daily tick failed", code, e);
      }
    }
    return { groups: codes.length };
  }

  async tickGroup(code: string) {
    const g = await this.d.store.load(code);
    if (!g) return;
    const daily = g.meta.daily;
    const t = this.now();
    const cur = currentRound(g);
    // Close today's (or an earlier) daily game once its time is up.
    if (cur && cur.id.startsWith("d") && cur.status === "live" && cur.quests.every((q) => t >= q.closesAt)) {
      await this.d.store.putRound(code, { ...cur, status: "revealed", endedAt: t });
      await this.ev(g, "round_end", null, cur.id, { auto: true, how: "reveal" });
      cur.status = "revealed";
    }
    if (!daily?.enabled) return;
    const { date, minute } = localParts(t, daily.timezone);
    const rid = dailyRoundId(date);
    if (minute < daily.startMinute || minute >= daily.endMinute || g.rounds.some((r) => r.id === rid)) return;

    const recent = new Set(g.rounds.slice(-14).flatMap((r) => r.quests.map((q) => q.text)));
    const pick = pickDailyQuest(code, date, recent);
    const opensAt = t - (minute - daily.startMinute) * 60_000;
    const open = daily.endMinute - daily.startMinute;
    const round: Round = {
      id: rid, status: "live", mode: "together", story: g.meta.setup.story, startedAt: t,
      quests: [{ id: "q0", text: pick.text, type: pick.type, kind: "photo", after: 0, open, opensAt, closesAt: opensAt + open * 60_000 }],
    };
    if (!(await this.d.store.createRound(code, round))) return; // another tick made it first
    if (cur && cur.status === "live") await this.d.store.putRound(code, { ...cur, status: cur.id.startsWith("d") ? "revealed" : "ended", endedAt: t });
    await this.d.store.putMeta({ ...g.meta, roundId: rid });
    await this.ev(g, "round_start", null, rid, { auto: true, type: pick.type });
    await this.notifyRound(g, round, "auto");
  }

  /** Texts and posts that a game is open. Used when any game starts, and by the game master's "remind now" button. */
  private async notifyRound(g: GroupData, r: Round, how: "auto" | "start" | "manual") {
    const daily = g.meta.daily ?? DEFAULT_DAILY;
    const tz = this.tz(g);
    const first = r.quests[0];
    if (!first) return { sent: 0, failed: 0, results: [] as string[] };
    const closes = hhmm(localParts(Math.max(...r.quests.map((q) => q.closesAt)), tz).minute);
    const what = r.quests.length === 1 ? `today's quest is "${first.text}"` : `a new game is on: ${r.story.title ? `"${r.story.title}", ` : ""}${r.quests.length} quests`;
    const lead = how === "manual" ? "Reminder: " : "";
    const hook = how === "manual" ? this.buzz(g, r, null).join(" ") : "";
    const msg = (src: string) => `Peekapoo: ${lead}${what}.${hook ? " " + hook : ""} Play before ${closes}: ${this.link(g, src)}`;
    let sent = 0, failed = 0;
    const results: string[] = [];
    if (daily.slackWebhook) {
      try {
        await this.d.notifier.slack(daily.slackWebhook, msg("slack"));
        sent++;
        results.push("Slack: posted");
      } catch (e) {
        failed++;
        results.push(`Slack: failed (${(e as Error).message})`);
      }
    }
    if (daily.sms) {
      let texted = 0, finished = 0, unverified = 0;
      const errors: string[] = [];
      const withPhone = g.players.filter((p) => p.phone && !p.bot);
      const sandbox = withPhone.length ? await this.sandboxOn() : false;
      const ok = sandbox ? await this.d.notifier.sandbox!.verified().catch(() => new Set<string>()) : null;
      for (const p of withPhone) {
        // On a reminder, skip people who already answered everything.
        if (how === "manual" && this.finished(g, r, p.id)) { finished++; continue; }
        // In the AWS SMS sandbox, only verified numbers can get texts.
        if (ok && !ok.has(p.phone as string)) { unverified++; continue; }
        if (ok && !p.phoneVerified) await this.d.store.putPlayer(g.meta.code, { ...p, phoneVerified: true });
        const err = await this.textPlayer(g, r, p, how === "manual");
        if (err) errors.push(`${p.name}: ${err}`);
        else texted++;
      }
      sent += texted;
      failed += errors.length;
      if (!withPhone.length) results.push("Texts: nobody has a mobile number yet");
      else results.push([`Texts: ${texted} sent`, finished ? `${finished} skipped (already finished)` : "", unverified ? `${unverified} skipped (number not verified yet)` : "", errors.length ? `${errors.length} failed: ${errors.join("; ")}` : ""].filter(Boolean).join(", "));
    }
    if (sent || failed) await this.ev(g, "notify", null, r.id, { sent, failed, how });
    return { sent, failed, results };
  }

  /**
   * One or two short lines about what's already happening in the game, picked for this person,
   * so a message gives them a reason to open it. Never more than names, the judge's words and scores.
   */
  buzz(g: GroupData, r: Round, forId: string | null): string[] {
    const humans = g.players.filter((p) => !p.bot || true); // test players count as activity in a test game
    const answers = g.answers.filter((a) => a.roundId === r.id);
    const posters = [...new Set(answers.map((a) => a.playerId))];
    const nameOf = (id: string) => g.players.find((p) => p.id === id)?.name ?? answers.find((a) => a.playerId === id)?.playerName ?? "Someone";
    const list = (names: string[]) => names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
    const me = forId ? g.players.find((p) => p.id === forId) : undefined;
    const iPosted = !!forId && posters.includes(forId);
    const lines: string[] = [];
    if (me && iPosted) {
      const on = g.comments.filter((c) => c.roundId === r.id && c.targetId === forId && c.authorId !== forId);
      const votes = g.votes.filter((v) => v.roundId === r.id && v.playerId !== forId && Object.values(v.picks).includes(forId as string));
      if (on.length) lines.push(`${list([...new Set(on.map((c) => nameOf(c.authorId)))])} commented on your photo.`);
      if (votes.length) lines.push(`${list(votes.map((v) => nameOf(v.playerId)))} picked yours as a favourite.`);
    } else {
      const others = posters.filter((id) => id !== forId).map(nameOf);
      const notYet = humans.filter((p) => !posters.includes(p.id)).length;
      if (others.length) lines.push(`${list(others)} already found theirs${me && notYet === 1 ? ", you're the last one!" : "."}`);
      const funny = [...answers].sort((a, b) => b.at - a.at).find((a) => a.playerId !== forId && a.comment && a.judge !== "none");
      if (funny) lines.push(`The judge called ${nameOf(funny.playerId)}'s "${funny.comment.replace(/[.!]+$/, "").slice(0, 60)}".`);
      const chat = g.comments.filter((c) => c.roundId === r.id).length;
      if (chat >= 2 && lines.length < 2) lines.push(`${chat} comments flying already.`);
    }
    const board = leaderboard(g, r);
    if (lines.length < 2 && board.length >= 2 && board[0]!.total > board[1]!.total) {
      const lead = board[0]!;
      lines.push(lead.playerId === forId ? `You're in the lead by ${lead.total - board[1]!.total} points.` : `${lead.name} leads by ${lead.total - board[1]!.total} points.`);
    }
    return lines.slice(0, 2);
  }

  private finished(g: GroupData, r: Round, playerId: string) {
    return r.quests.every((q) => g.answers.some((a) => a.roundId === r.id && a.playerId === playerId && a.questId === q.id));
  }
  /** Sends one player the game's text. Returns an error message, or null when SNS accepted it. */
  private async textPlayer(g: GroupData, r: Round, p: Player, reminder: boolean): Promise<string | null> {
    if (!p.phone) return "no mobile number";
    const first = r.quests[0];
    if (!first) return "this game has no quests";
    const closes = hhmm(localParts(Math.max(...r.quests.map((q) => q.closesAt)), this.tz(g)).minute);
    const what = r.quests.length === 1 ? `today's quest is "${first.text}"` : `a new game is on: ${r.story.title ? `"${r.story.title}", ` : ""}${r.quests.length} quests`;
    const lead = reminder ? `Hi ${p.name}, reminder: ` : "";
    const hook = reminder ? this.buzz(g, r, p.id).join(" ") : "";
    const text = p.claim
      ? `Peekapoo: ${lead}${what}.${hook ? " " + hook : ""} Join with one tap: ${this.inviteLink(g, p, "", "sms")} Reply STOP to opt out.`
      : `Peekapoo: ${lead}${what}.${hook ? " " + hook : ""} Play before ${closes}: ${this.link(g, "sms")} Reply STOP to opt out.`;
    try {
      await this.d.notifier.sms(p.phone, text);
      return null;
    } catch (e) {
      console.warn("sms failed", p.phone, e);
      const m = (e as Error).message || String(e);
      return /sandbox|verified|not authorized|AuthorizationError/i.test(m) ? `not verified in the SNS SMS sandbox (${m.slice(0, 80)})` : m.slice(0, 120);
    }
  }

  /** The game master texts one player. */
  async notifyPlayer(code: string, token: string, playerId: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const r = this.live(g);
    const p = this.player(g, playerId);
    if (!p.phone) throw new GameError(`${p.name} has no mobile number. Add one with Edit.`);
    if ((await this.sandboxOn()) && !p.phoneVerified && !(await this.d.notifier.sandbox!.verified()).has(p.phone)) {
      throw new GameError(`${p.name}'s number isn't verified yet. Press Verify on their row, then ask them for the code.`);
    }
    const t = this.now();
    if (p.lastRemindAt && t - p.lastRemindAt < Api.REMIND_COOLDOWN_MS) throw new GameError(`${p.name} was just texted. Wait a couple of minutes.`, 429);
    await this.d.store.putPlayer(code, { ...p, lastRemindAt: t });
    const err = await this.textPlayer(g, r, p, true);
    await this.ev(g, "notify", null, r.id, { sent: err ? 0 : 1, failed: err ? 1 : 0, how: "player" });
    if (err) throw new GameError(`Text to ${p.name} failed: ${err}`, 502);
    return { ok: true, result: `Text sent to ${p.name}${this.finished(g, r, p.id) ? " (they've already finished)" : ""}` };
  }

  private static REMIND_COOLDOWN_MS = 2 * 60_000;
  /** The game master's "send a reminder now" button. */
  async notifyNow(code: string, token: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const r = this.live(g);
    const daily = g.meta.daily ?? DEFAULT_DAILY;
    if (!daily.slackWebhook && !daily.sms) throw new GameError("No reminders are set up yet: paste a Slack webhook URL or tick Text players in the Daily game card, then press Save");
    const t = this.now();
    if (g.meta.lastRemindAt && t - g.meta.lastRemindAt < Api.REMIND_COOLDOWN_MS) throw new GameError("A reminder just went out. Wait a couple of minutes before sending another.", 429);
    await this.d.store.putMeta({ ...g.meta, lastRemindAt: t });
    const out = await this.notifyRound(g, r, "manual");
    if (!out.results.length) throw new GameError("Nobody to remind: no one has a mobile number yet, and Slack isn't set up");
    return out;
  }

  /* ------------------------------------------------------------ playing */
  async startRun(code: string, token: string) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const r = this.live(g);
    if (r.mode !== "anytime") throw new GameError("This game runs on one clock for everyone");
    if (await this.d.store.putRun(code, { roundId: r.id, playerId: me.id, startedAt: this.now() })) await this.ev(g, "run_start", me.id, r.id);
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
    if (judged.status !== "judged") {
      await this.ev(g, "retake", me.id, r.id, { questId, why: judged.status });
      return { status: judged.status, reason: judged.reason };
    }

    const photoKey = `${code}/${r.id}/${me.id}-${questId}-${id(6)}.jpg`;
    await this.d.photos.put(photoKey, jpeg, "image/jpeg");
    const a: Answer = {
      roundId: r.id, playerId: me.id, playerName: me.name, questId, verdict: judged.verdict, comment: judged.comment,
      points: POINTS[judged.verdict], at: t, timely: isTimely(q, t), attempts: (prev?.attempts ?? 0) + 1, caption, photoKey, hidden: judged.hidden, judge: judgeName,
    };
    await this.d.store.putAnswer(code, a);
    await this.ev(g, "answer", me.id, r.id, { questId, verdict: a.verdict, attempt: a.attempts, timely: a.timely, minutesFromOpen: Math.round((t - q.opensAt) / 6000) / 10, judge: judgeName, caption: caption.length > 0 });
    return { status: "judged", answer: this.answerView(code, token, a), attemptsLeft: MAX_ATTEMPTS - a.attempts };
  }

  /** A player can see and vote on a quest's answers once they've answered it themselves, or after the reveal. */
  private canSee(g: GroupData, r: Round, viewerId: string, questId: string) {
    return r.status === "revealed" || g.answers.some((a) => a.roundId === r.id && a.playerId === viewerId && a.questId === questId);
  }

  async vote(code: string, token: string, questId: string, rawTarget: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const r = currentRound(g);
    if (!r || r.status === "ended") throw new GameError("This game is over");
    if (!this.canSee(g, r, me.id, questId)) throw new GameError("Post your own answer first");
    const target = typeof rawTarget === "string" ? rawTarget : null;
    if (target === me.id) throw new GameError("You can't vote for yourself");
    if (target && !g.answers.some((a) => a.roundId === r.id && a.playerId === target && a.questId === questId)) throw new GameError("Nothing to vote for there");
    const prev = g.votes.find((v) => v.roundId === r.id && v.playerId === me.id);
    const picks = { ...(prev?.picks ?? {}) };
    if (target) picks[questId] = target;
    else delete picks[questId];
    await this.d.store.putVote(code, { roundId: r.id, playerId: me.id, picks });
    if (target) await this.ev(g, "vote", me.id, r.id, { questId });
    return { ok: true };
  }

  static MAX_COMMENTS_PER_ANSWER = 50;
  /** Comment on someone's answer. Same rule as seeing it: post your own answer to that quest first, or wait for the reveal. */
  async comment(code: string, token: string, questId: string, targetId: string, rawText: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const r = currentRound(g);
    if (!r || r.status === "ended") throw new GameError("This game is over");
    if (!this.canSee(g, r, me.id, questId)) throw new GameError("Post your own answer first, then you can comment");
    if (!g.answers.some((a) => a.roundId === r.id && a.questId === questId && a.playerId === targetId)) throw new GameError("Nothing to comment on there");
    const text = typeof rawText === "string" ? rawText.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, 200) : "";
    if (!text) throw new GameError("Type a comment first");
    const on = g.comments.filter((c) => c.roundId === r.id && c.questId === questId && c.targetId === targetId);
    if (on.length >= Api.MAX_COMMENTS_PER_ANSWER) throw new GameError("That photo has lots of comments already");
    const last = g.comments.filter((c) => c.authorId === me.id).at(-1);
    if (last && this.now() - last.at < 2_000) throw new GameError("Slow down a little");
    const c: Comment = { id: this.now().toString(36) + id(3), roundId: r.id, questId, targetId, authorId: me.id, authorName: me.name, text, at: this.now() };
    await this.d.store.putComment(code, c);
    await this.ev(g, "comment", me.id, r.id, { questId, own: targetId === me.id, length: text.length });
    return { ok: true, id: c.id };
  }

  /** The author or the game master can delete a comment. */
  async deleteComment(code: string, token: string, commentId: string) {
    const g = await this.load(code);
    const me = this.me(g, token);
    const c = g.comments.find((x) => x.id === commentId);
    if (!c) throw new GameError("That comment is already gone", 404);
    if (c.authorId !== me.id && me.id !== g.meta.gmId) throw new GameError("You can only delete your own comments", 403);
    await this.d.store.delComment(code, c);
    return { ok: true };
  }

  async track(code: string, token: string, type: string, rawProps: unknown) {
    const g = await this.load(code);
    const me = this.me(g, token);
    if (!(CLIENT_EVENTS as readonly string[]).includes(type)) throw new GameError("Unknown event");
    await this.ev(g, type as EventType, me.id, g.meta.roundId, cleanProps(rawProps));
    return { ok: true };
  }

  async photo(code: string, token: string, key: string): Promise<Res> {
    const g = await this.load(code);
    const me = this.me(g, token);
    const a = g.answers.find((x) => x.photoKey === key);
    if (!a) return { status: 404, json: { error: "No photo" } };
    const round = g.rounds.find((r) => r.id === a.roundId);
    const visible = a.playerId === me.id || (!!round && !a.hidden && this.canSee(g, round, me.id, a.questId));
    if (!visible) return { status: 404, json: { error: "No photo" } };
    const got = await this.d.photos.get(key);
    if (!got) return { status: 404, json: { error: "No photo" } };
    if ("url" in got) return { status: 302, headers: { location: got.url, "cache-control": "private, max-age=600" } };
    return { status: 200, headers: { "content-type": got.contentType, "cache-control": "private, max-age=600", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }, bytes: got.bytes };
  }

  /* ------------------------------------------------------------ analytics for the game master */
  async insights(code: string, token: string) {
    const g = await this.load(code);
    this.gm(g, token);
    const events = await this.d.store.events(code);
    const perPlayer = g.players.filter((p) => !p.bot).map((p) => {
      const mine = events.filter((e) => e.playerId === p.id);
      const days = new Set(mine.filter((e) => e.type === "answer").map((e) => e.day));
      const last = mine.length ? mine[mine.length - 1]!.t : p.joinedAt;
      return { name: p.name, daysPlayed: days.size, answers: mine.filter((e) => e.type === "answer").length, votes: mine.filter((e) => e.type === "vote").length, lastSeen: last, hasPhone: !!p.phone };
    }).sort((a, b) => b.daysPlayed - a.daysPlayed || b.lastSeen - a.lastSeen);
    const questFun = g.rounds.slice(-20).reverse().map((r) => {
      const es = events.filter((e) => e.roundId === r.id);
      return { title: r.quests.map((q) => q.text).join(" · "), startedAt: r.startedAt, auto: r.id.startsWith("d"), answered: new Set(es.filter((e) => e.type === "answer").map((e) => e.playerId)).size, fun: es.filter((e) => e.type === "feedback" && e.props["fun"] === true).length, meh: es.filter((e) => e.type === "feedback" && e.props["fun"] === false).length, votes: es.filter((e) => e.type === "vote").length };
    });
    return { ...insights(events, g.players), perPlayer, rounds: questFun, players: g.players.filter((p) => !p.bot).length };
  }

  async eventsCsv(code: string, token: string): Promise<Res> {
    const g = await this.load(code);
    this.gm(g, token);
    const events = await this.d.store.events(code);
    const names = new Map(g.players.map((p) => [p.id, p.name]));
    const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = [["time", "day", "event", "player", "round", "details"].join(",")].concat(
      events.map((e) => [new Date(e.t).toISOString(), e.day, e.type, names.get(e.playerId ?? "") ?? (e.playerId ? "(left)" : ""), e.roundId ?? "", JSON.stringify(e.props)].map(esc).join(",")),
    );
    return { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="peekapoo-${code}-events.csv"` }, bytes: Buffer.from(rows.join("\n")) };
  }

  /* ------------------------------------------------------------ test players */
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
          // Answer a little after the quest opens, or after the test player joined if that was later.
          const at = Math.max(q.opensAt, b.joinedAt) + (botAnswerTime(b.id, q) - q.opensAt);
          if (t < at || at >= q.closesAt) continue;
          const photoKey = `${code}/${r.id}/${b.id}-${q.id}.svg`;
          await this.d.photos.put(photoKey, Buffer.from(botPhotoSvg(b.name, q.text, b.id + q.id)), "image/svg+xml");
          const verdict = botVerdict(b.id, q);
          const a: Answer = { roundId: r.id, playerId: b.id, playerName: b.name, questId: q.id, verdict, comment: botComment(b.id, q), points: POINTS[verdict], at, timely: isTimely(q, at), attempts: 1, caption: "", photoKey, hidden: false, judge: "bot" };
          await this.d.store.putAnswer(code, a);
          g.answers.push(a);
        }
      }
      // Test players leave one friendly comment on someone else's photo, a little after answering.
      if (r.status === "live" && !g.comments.some((c) => c.roundId === r.id && c.authorId === b.id)) {
        const mine = g.answers.find((a) => a.roundId === r.id && a.playerId === b.id);
        const other = mine && g.answers.find((a) => a.roundId === r.id && a.questId === mine.questId && a.playerId !== b.id);
        if (mine && other && t >= mine.at + 25_000) {
          const c: Comment = { id: t.toString(36) + id(3), roundId: r.id, questId: other.questId, targetId: other.playerId, authorId: b.id, authorName: b.name, text: botReply(b.id, other.playerId), at: t };
          await this.d.store.putComment(code, c);
          g.comments.push(c);
        }
      }
      // Test players vote on what they can see, a little after answering.
      if (r.status !== "ended" && !g.votes.some((v) => v.roundId === r.id && v.playerId === b.id)) {
        const picks: Record<string, string> = {};
        for (const q of r.quests) {
          const mine = g.answers.find((a) => a.roundId === r.id && a.questId === q.id && a.playerId === b.id);
          if (!mine && r.status !== "revealed") continue;
          if (mine && t < mine.at + 20_000) continue;
          const others = g.answers.filter((a) => a.roundId === r.id && a.questId === q.id && a.playerId !== b.id && !a.hidden);
          if (others.length < 1) continue;
          picks[q.id] = others[Math.floor(unit(b.id + q.id + "vote") * others.length)]!.playerId;
        }
        if (Object.keys(picks).length) {
          const v = { roundId: r.id, playerId: b.id, picks };
          await this.d.store.putVote(code, v);
          g.votes.push(v);
        }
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

  /** Everything one player may see. Other players' photos stay on the server until you've answered that quest yourself. */
  async state(code: string, token: string) {
    let g = await this.load(code);
    const me = this.me(g, token);
    // Repair numbers saved as "+778…" (a North American number missing its 1) by earlier versions.
    let repaired = false;
    for (const p of g.players) {
      if (p.phone && /^\+[2-9]\d{9}$/.test(p.phone)) {
        await this.d.store.putPlayer(code, { ...p, phone: "+1" + p.phone.slice(1), phoneVerified: false });
        repaired = true;
      }
    }
    if (repaired) g = await this.load(code);
    if (g.meta.daily?.enabled || currentRound(g)?.id.startsWith("d")) {
      await this.tickGroup(code); // keeps daily games moving even if the scheduler is late
      g = await this.load(code);
    }
    await this.tickBots(g);
    const t = this.now();
    const isGm = me.id === g.meta.gmId;
    const r = currentRound(g);
    const sandbox = g.players.some((p) => p.phone && !p.phoneVerified) ? await this.sandboxOn() : false;
    const roundView = r && {
      id: r.id, status: r.status, mode: r.mode, story: r.story, startedAt: r.startedAt, auto: r.id.startsWith("d"),
      myRunStartedAt: runOf(g, r.id, me.id)?.startedAt ?? null,
      questCount: r.quests.length,
      quests: questsFor(g, r, me.id).map((q) => ({ id: q.id, text: q.text, type: q.type, kind: q.kind, after: q.after, open: q.open, opensAt: q.opensAt, closesAt: q.closesAt })),
    };
    const mine = r ? Object.fromEntries(g.answers.filter((a) => a.roundId === r.id && a.playerId === me.id).map((a) => [a.questId, this.answerView(code, token, a)])) : {};
    const myVote = r ? g.votes.find((v) => v.roundId === r.id && v.playerId === me.id)?.picks ?? {} : {};
    const feed = r && r.status !== "ended"
      ? r.quests.filter((q) => this.canSee(g, r, me.id, q.id)).map((q) => ({
          questId: q.id, text: q.text,
          entries: g.answers.filter((a) => a.roundId === r.id && a.questId === q.id).sort((a, b) => a.at - b.at).map((a) => ({
            playerId: a.playerId, name: g.players.find((p) => p.id === a.playerId)?.name ?? a.playerName, verdict: a.verdict, comment: a.comment, points: a.points, caption: a.caption, at: a.at,
            photo: !a.hidden || a.playerId === me.id ? this.photoUrl(code, token, a.photoKey) : null, hidden: a.hidden,
            votes: g.votes.filter((v) => v.roundId === r.id && v.picks[q.id] === a.playerId && v.playerId !== a.playerId).length,
            comments: g.comments.filter((c) => c.roundId === r.id && c.questId === q.id && c.targetId === a.playerId).map((c) => ({
              id: c.id, name: g.players.find((p) => p.id === c.authorId)?.name ?? c.authorName, text: c.text, at: c.at, mine: c.authorId === me.id, canDelete: c.authorId === me.id || isGm,
            })),
          })),
        }))
      : [];
    const history = g.rounds.filter((x) => x.id !== r?.id || r.status !== "live").sort((a, b) => b.startedAt - a.startedAt).slice(0, 30).map((x) => ({
      id: x.id, title: x.story.title || (x.id.startsWith("d") ? `Daily: ${x.quests[0]?.text ?? ""}` : ""), startedAt: x.startedAt, mode: x.mode, status: x.status, questCount: x.quests.length, leaderboard: leaderboard(g, x),
    }));
    const daily = g.meta.daily ?? DEFAULT_DAILY;
    return {
      now: t,
      code,
      me: { id: me.id, name: me.name, isGm, hasPin: !!me.pinHash, phone: me.phone ? maskPhone(me.phone) : null, phoneStatus: this.phoneStatus(me, sandbox) },
      players: g.players.map((p) => ({ id: p.id, name: p.name, bot: !!p.bot, isGm: p.id === g.meta.gmId })),
      round: roundView,
      myAnswers: mine,
      myVotes: myVote,
      leaderboard: r ? leaderboard(g, r) : [],
      started: r && r.mode === "anytime" ? g.runs.filter((x) => x.roundId === r.id).map((x) => x.playerId) : null,
      feed,
      history,
      daily: { enabled: daily.enabled, startMinute: daily.startMinute, endMinute: daily.endMinute, timezone: daily.timezone },
      setup: isGm ? g.meta.setup : undefined,
      gmPlayers: isGm ? g.players.filter((p) => !p.bot).map((p) => ({ id: p.id, name: p.name, isGm: p.id === g.meta.gmId, phone: p.phone ? maskPhone(p.phone) : null, phoneStatus: this.phoneStatus(p, sandbox), joined: !!p.pinHash, invited: !!p.claim, hasPin: !!p.pinHash, phoneLooksWrong: !!p.phone && !p.phone.startsWith("+1"), finished: r && r.status === "live" ? this.finished(g, r, p.id) : false })) : undefined,
      gmDaily: isGm ? { ...daily, slackWebhook: daily.slackWebhook ? "set" : "", smsPlayers: g.players.filter((p) => p.phone && !p.bot).length, lastRemindAt: g.meta.lastRemindAt ?? null, smsSandbox: sandbox } : undefined,
      maxAttempts: MAX_ATTEMPTS,
      buzz: r && r.status === "live" ? this.buzz(g, r, null) : [],
    };
  }
}

function parseDailyTz(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
